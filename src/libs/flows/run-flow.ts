import { addOwnedFileTags, getOwnedFile, listOwnedActiveFiles, moveFilesToFolder, updateOwnedFile } from '@/db/queries/files';
import { completeFlowRun, createFlowRun, getFlow, listTriggerableFlows } from '@/db/queries/flows';
import { getOwnedFolder } from '@/db/queries/folders';
import type { JsonValue } from '@/db/schema/json';
import { analysisImage } from '@/libs/assistant/analysis-image';
import { answerFromReply, askRequest } from '@/libs/assistant/ask';
import { AssistantCapReachedError, withAssistantSpend } from '@/libs/assistant/config';
import { isAssistantImage } from '@/libs/assistant/may-send';
import { createLogger } from '@/libs/logger';
import { fileS3Key, setObjectPrivacy } from '@/libs/S3Helper';
import { type FlowGraph, type FlowNode, flowGraphSchema } from '@/schemas/flow-schema';

const log = createLogger('automations');

export type FlowItem = {
  fileId?: string;
  title?: string | null;
  contentType?: string | null;
  tags?: string | null;
  /** Whether the file may be sent to the Assistant (ADR 0013), decided when the trigger fires. */
  assistantAllowed: boolean;
};

/** One step's entry in a Run's log. `answers` is what a Question step recorded per file. */
export type FlowLog = {
  nodeId: string;
  nodeType: string;
  status: 'success' | 'skipped' | 'failed';
  message: string;
  answers?: { fileId: string; title: string; answer: string; reason: string }[];
};

/** A Question step that stopped partway, with the answers it had recorded by then. */
class QuestionStepError extends Error {
  readonly answers: NonNullable<FlowLog['answers']>;

  constructor(message: string, answers: NonNullable<FlowLog['answers']>) {
    super(message);
    this.answers = answers;
  }
}

export async function dispatchFlowTrigger(triggerType: string, ownerId: string, items: FlowItem[], tokenFlowId?: string | null) {
  const flows = await listTriggerableFlows({ ownerId, triggerType, flowId: tokenFlowId });

  // One after another: the runs share `items`, and a step's read-merge-write of a file's tags must not interleave with another flow's.
  for (const flow of flows) {
    await runFlow(flow.id, items, triggerType).catch(() => undefined);
  }
}

export async function runFlow(flowId: string, items: FlowItem[], triggeredBy = 'manual') {
  const flow = await getFlow(flowId);
  if (!flow) throw new Error('Flow not found');

  const graph = flowGraphSchema.parse(flow.graph) as FlowGraph;
  // The Assistant can look at images only, so an Automation with a Question applies to nothing else.
  const applies = graph.nodes.some((node) => node.type === 'question') ? items.filter((item) => isAssistantImage(item.contentType)) : items;
  if (applies.length === 0) return;
  const run = await createFlowRun({ flowId, ownerId: flow.ownerId, triggeredBy, items: asJson(applies) });

  const startedAt = Date.now();
  const logs: FlowLog[] = [];
  try {
    await executeGraph(graph, applies, flow.ownerId, logs);
    await completeFlowRun({ id: run.id, status: 'success', duration: Date.now() - startedAt, logs: asJson(logs) });
  } catch (error) {
    await completeFlowRun({
      id: run.id,
      status: 'failed',
      duration: Date.now() - startedAt,
      logs: asJson(logs),
      error: error instanceof Error ? error.message : 'Flow failed',
    });
  }
}

// Items and logs are JSON by construction, but their optional properties are not
// expressible as `JsonValue` (a jsonb column's type). Same cast the Prisma
// version made to `Prisma.InputJsonValue`, kept to this one place.
function asJson(value: FlowItem[] | FlowLog[]): JsonValue {
  return value as unknown as JsonValue;
}

async function executeGraph(graph: FlowGraph, items: FlowItem[], ownerId: string, logs: FlowLog[]): Promise<void> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const trigger = graph.nodes.find((node) => node.type === 'trigger') ?? graph.nodes[0];
  if (!trigger) return;

  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const node of graph.nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    outgoing.get(edge.from)?.push(edge.to);
    incoming.get(edge.to)?.push(edge.from);
  }

  // Only nodes reachable from the trigger participate in the run.
  const reachable = new Set<string>();
  const stack = [trigger.id];
  while (stack.length) {
    const id = stack.pop() as string;
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const next of outgoing.get(id) ?? []) stack.push(next);
  }

  // Kahn topological execution: every branch runs, and a fan-in node receives the
  // merged (deduped) output of all its predecessors.
  const indegree = new Map<string, number>();
  for (const id of reachable) {
    indegree.set(id, (incoming.get(id) ?? []).filter((from) => reachable.has(from)).length);
  }
  const outputs = new Map<string, FlowItem[]>();
  const queue = [...reachable].filter((id) => (indegree.get(id) ?? 0) === 0);

  while (queue.length) {
    const id = queue.shift() as string;
    const node = byId.get(id);
    if (!node) continue;

    const preds = (incoming.get(id) ?? []).filter((from) => reachable.has(from));
    const input = preds.length === 0 ? items : dedupeItems(preds.flatMap((from) => outputs.get(from) ?? []));

    if (node.type === 'trigger') {
      outputs.set(id, input);
    } else if (input.length === 0) {
      outputs.set(id, input);
      logs.push({ nodeId: node.id, nodeType: node.type, status: 'skipped', message: 'No file reached this step.' });
    } else {
      try {
        const result = await executeNode(node, input, ownerId);
        outputs.set(id, result.items);
        logs.push(result.log);
      } catch (error) {
        // The step's own entry is what tells the User where the Run stopped and why.
        logs.push({
          nodeId: node.id,
          nodeType: node.type,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Step failed',
          ...(error instanceof QuestionStepError ? { answers: error.answers } : {}),
        });
        throw error;
      }
    }

    for (const next of outgoing.get(id) ?? []) {
      if (!reachable.has(next)) continue;
      indegree.set(next, (indegree.get(next) ?? 1) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }

  // Nodes left unprocessed are stuck in a cycle — surface them instead of dropping silently.
  for (const id of reachable) {
    if (outputs.has(id)) continue;
    const node = byId.get(id);
    if (!node || node.type === 'trigger') continue;
    logs.push({ nodeId: id, nodeType: node.type, status: 'skipped', message: 'Skipped: node is part of a cycle.' });
  }
}

function dedupeItems(items: FlowItem[]): FlowItem[] {
  const seen = new Set<string>();
  const result: FlowItem[] = [];
  for (const item of items) {
    if (item.fileId) {
      if (seen.has(item.fileId)) continue;
      seen.add(item.fileId);
    }
    result.push(item);
  }
  return result;
}

function itemFileIds(items: FlowItem[]): string[] {
  return items.map((item) => item.fileId).filter((id): id is string => Boolean(id));
}

/**
 * A flow acts only on files its owner owns, so the owner is the actor recorded on
 * every audited file write below. A run is fire-and-forget and outlives the
 * request that triggered it, so there is no request context left to resolve.
 */
async function executeNode(node: FlowNode, items: FlowItem[], ownerId: string): Promise<{ items: FlowItem[]; log: FlowLog }> {
  if (node.type === 'tag') {
    for (const item of items) {
      if (!item.fileId) continue;
      const merged = await addOwnedFileTags({ id: item.fileId, ownerId, tags: node.config.tags }, ownerId);
      if (merged !== undefined) item.tags = merged;
    }
    return {
      items,
      log: { nodeId: node.id, nodeType: node.type, status: 'success', message: `Applied ${node.config.tags.length} tag(s).` },
    };
  }

  if (node.type === 'privacy') {
    // Soft-deleted files are skipped: flipping the privacy of a file the owner
    // has already deleted would republish it.
    const files = await listOwnedActiveFiles(itemFileIds(items), ownerId);
    for (const file of files) {
      await updateOwnedFile({ id: file.id, ownerId, values: { private: node.config.private } }, ownerId);
      await setObjectPrivacy(fileS3Key(file.ownerId, file.url), node.config.private);
    }
    return {
      items,
      log: { nodeId: node.id, nodeType: node.type, status: 'success', message: `Updated privacy for ${files.length} file(s).` },
    };
  }

  if (node.type === 'route-folder') {
    const folder = await getOwnedFolder(node.config.folderId, ownerId);
    if (!folder) throw new Error('Target folder not found for this account.');
    await moveFilesToFolder({ ids: itemFileIds(items), ownerId, folderId: folder.id }, ownerId);
    return { items, log: { nodeId: node.id, nodeType: node.type, status: 'success', message: 'Moved matching files.' } };
  }

  if (node.type === 'condition') {
    const filtered = items.filter((item) =>
      String(item[node.config.field] ?? '')
        .toLowerCase()
        .includes(node.config.contains.toLowerCase()),
    );
    return {
      items: filtered,
      log: { nodeId: node.id, nodeType: node.type, status: 'success', message: `${filtered.length}/${items.length} item(s) matched.` },
    };
  }

  if (node.type === 'question') {
    const kept: FlowItem[] = [];
    const answers: NonNullable<FlowLog['answers']> = [];
    try {
      for (const item of items) {
        if (!item.fileId) continue;
        const file = await getOwnedFile(item.fileId, ownerId);
        if (!file || file.isDeleted) continue;
        if (!item.assistantAllowed) {
          throw new Error(
            `“${file.title}” may not be sent to the Assistant: analysis is switched off, its Token excludes it, or it was private at upload.`,
          );
        }
        const answer = await askAbout(file, node.config.question, ownerId);
        answers.push({ fileId: file.id, title: file.title, answer: answer.answer ? 'yes' : 'no', reason: answer.reason });
        if (answer.answer) kept.push(item);
      }
    } catch (error) {
      throw new QuestionStepError(error instanceof Error ? error.message : 'Step failed', answers);
    }
    return {
      items: kept,
      log: {
        nodeId: node.id,
        nodeType: node.type,
        status: 'success',
        message: `${kept.length}/${answers.length} file(s) got a yes.`,
        answers,
      },
    };
  }

  return { items, log: { nodeId: node.id, nodeType: node.type, status: 'skipped', message: 'No action for node.' } };
}

/** Puts a Question to one image. Throws with the Spending cap's or moderation's own message, or saying the Assistant gave no answer. */
async function askAbout(file: { id: string; ownerId: string; url: string; title: string }, question: string, ownerId: string) {
  const jpeg = await analysisImage(file);
  try {
    const message = await withAssistantSpend('question', ownerId, (model) => askRequest(model, { jpeg, question }));
    return answerFromReply(message);
  } catch (error) {
    if (error instanceof AssistantCapReachedError) throw error;
    log.error('A Question failed', { fileId: file.id, error });
    throw new Error(`The Assistant gave no answer for “${file.title}”.`);
  }
}
