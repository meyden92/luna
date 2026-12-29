import Anthropic from '@anthropic-ai/sdk';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  createOwnedFlow,
  deactivateOwnedFlow,
  getOwnedFlow,
  listOwnedFlows,
  listFlowRuns as queryFlowRuns,
  updateOwnedFlow,
} from '@/db/queries/flows';
import { listOwnedFolders } from '@/db/queries/folders';
import type { JsonValue } from '@/db/schema/json';
import { withAssistantSpend } from '@/libs/assistant/config';
import { checkDraft, type DraftReply, draftFromReply, draftRequest } from '@/libs/assistant/draft';
import type { FlowLog } from '@/libs/flows/run-flow';
import { createLogger } from '@/libs/logger';
import { UserFacingError } from '@/libs/user-facing-error';
import { createFlowFromSentenceSchema, createFlowSchema, type FlowGraph, updateFlowSchema } from '@/schemas/flow-schema';
import { userIdFromCtx } from '@/server/middleware/context-helpers';
import { appMiddleware } from '@/server/server-fn';

const log = createLogger('assistant');

const flowIdSchema = z.object({ id: z.string().min(1) });

// The validated graph is JSON by construction, but its zod type carries optional
// properties, which `JsonValue` (a jsonb column's type) cannot express. Same cast
// the Prisma version made to `Prisma.InputJsonValue`, kept to this one place.
const asJson = (graph: FlowGraph): JsonValue => graph as unknown as JsonValue;

export const listFlows = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .handler(async ({ context }) => {
    return listOwnedFlows(userIdFromCtx(context));
  });

export const createFlow = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(createFlowSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    return createOwnedFlow(
      { name: data.name, ownerId: userId, enabled: data.enabled, triggerType: data.triggerType, graph: asJson(data.graph) },
      userId,
    );
  });

// Production closes a response that stays silent for 10 seconds, and the User's request waits for this reply.
const DRAFT_TIMEOUT_MS = 8_000;

/**
 * Lets the Assistant write an Automation from one sentence and stores it
 * switched off. Returns the problems instead, creating nothing, when the
 * sentence does not fit the steps there are or the reply does not hold up.
 */
export const createFlowFromSentence = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(createFlowFromSentenceSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    const folders = (await listOwnedFolders(userId)).map(({ id, name }) => ({ id, name }));

    let reply: DraftReply;
    try {
      const message = await withAssistantSpend('sentence', userId, (model) => draftRequest(model, { sentence: data.sentence, folders }), {
        timeout: DRAFT_TIMEOUT_MS,
        maxRetries: 0,
      });
      reply = draftFromReply(message);
    } catch (error) {
      // The Assistant being off and its Spending cap carry their own message.
      if (error instanceof UserFacingError) throw error;
      if (error instanceof Anthropic.APIConnectionTimeoutError)
        throw new UserFacingError('The Assistant took too long to answer. Try again.');
      log.error('Drafting an Automation from a sentence failed', { error });
      throw new UserFacingError('The Assistant could not write this Automation. Try again.');
    }

    const checked = checkDraft(
      reply,
      folders.map((folder) => folder.id),
    );
    if ('problems' in checked) return { problems: checked.problems };
    const flow = await createOwnedFlow(
      { name: checked.name, ownerId: userId, enabled: false, triggerType: checked.triggerType, graph: asJson(checked.graph) },
      userId,
    );
    return { flow };
  });

export const updateFlow = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(updateFlowSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    const updated = await updateOwnedFlow(
      {
        id: data.id,
        ownerId: userId,
        name: data.name,
        enabled: data.enabled,
        triggerType: data.triggerType,
        graph: asJson(data.graph),
      },
      userId,
    );
    if (!updated) throw new Error('Flow not found');
    return updated;
  });

export const deleteFlow = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(flowIdSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    const retired = await deactivateOwnedFlow({ id: data.id, ownerId: userId }, userId);
    if (!retired) throw new Error('Flow not found');
    return { success: true };
  });

export const listFlowRuns = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(flowIdSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    if (!(await getOwnedFlow(data.id, userId))) throw new Error('Flow not found');
    const runs = await queryFlowRuns(userId, data.id);
    // `logs` is jsonb; the executor is the only writer and writes `FlowLog[]`.
    return runs.map((run) => ({ ...run, logs: (run.logs ?? []) as unknown as FlowLog[] }));
  });
