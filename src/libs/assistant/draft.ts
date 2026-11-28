import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { incompleteReason, type StepNode, type TriggerType, toFlowGraph } from '@/libs/flows/linear-flow';
import {
  conditionNodeSchema,
  createFlowSchema,
  type FlowGraph,
  flowNodeSchema,
  privacyNodeSchema,
  QUESTION_MAX_LENGTH,
  questionNodeSchema,
  routeNodeSchema,
  tagNodeSchema,
} from '@/schemas/flow-schema';

/**
 * The draft call: one sentence of the User's in, an Automation or the problems
 * that stop one out, as structured output. Only the sentence and the names and
 * ids of the User's folders go to the vendor. The request builder, the reply
 * reader and the check of the reply are pure; the caller runs the request
 * under the Spending cap.
 */

/** The triggers that fire for an Automation, so the only ones a written one may use. */
const DRAFT_TRIGGERS = ['upload', 'analysed'] as const satisfies readonly TriggerType[];

const WITHOUT_PLACE = { id: true, position: true } as const;

const draftReplySchema = z.object({
  problems: z.array(z.string()),
  automation: z
    .object({
      name: z.string(),
      triggerType: z.enum(DRAFT_TRIGGERS),
      steps: z.array(
        z.discriminatedUnion('type', [
          conditionNodeSchema.omit(WITHOUT_PLACE),
          questionNodeSchema.omit(WITHOUT_PLACE),
          tagNodeSchema.omit(WITHOUT_PLACE),
          privacyNodeSchema.omit(WITHOUT_PLACE),
          routeNodeSchema.omit(WITHOUT_PLACE),
        ]),
      ),
    })
    .nullable(),
});

const DRAFT_FORMAT = zodOutputFormat(draftReplySchema);

// The reply as read, before `checkDraft`: structured output keeps the model to the vocabulary, but the server does not
// rely on it.
const readReplySchema = z.object({
  problems: z.array(z.string()),
  automation: z
    .object({
      name: z.string(),
      triggerType: z.string(),
      steps: z.array(z.record(z.string(), z.unknown())),
    })
    .nullable(),
});

export type DraftReply = z.infer<typeof readReplySchema>;

export interface DraftFolder {
  id: string;
  name: string;
}

function draftInstructions(sentence: string, folders: DraftFolder[]): string {
  return [
    "Turn the User's sentence into an Automation for their file library. An Automation has one trigger and an ordered list of steps, which run on each file the trigger fires for.",
    '',
    'Triggers:',
    '- upload: a file is uploaded.',
    '- analysed: the Assistant has analysed an uploaded image and set its title and tags. Use it when a condition looks at a title or tags the Assistant sets.',
    '',
    'Steps:',
    '- condition: continue only with files whose field contains the text, ignoring case. title is the file name, contentType the media type (such as image/png), tags the tags.',
    `- question: continue only with images the Assistant answers yes to this yes-or-no question about the image, at most ${QUESTION_MAX_LENGTH} characters, in the language of the sentence.`,
    '- tag: add these tags to the file, at most 20 short tags.',
    '- privacy: make the file private (true) or public (false).',
    "- route-folder: move the file into one of the User's folders, given by its id from the list below.",
    '',
    'Rules:',
    '- Use only these triggers and steps. When the sentence asks for something none of them can do, or names a folder that is not in the list, do not guess or substitute: set automation to null and write each problem as one short sentence in problems, in the language of the sentence.',
    '- Otherwise set automation and leave problems empty. name is a short name for the Automation, at most 60 characters, in the language of the sentence.',
    '',
    folders.length > 0 ? `The User's folders as JSON: ${JSON.stringify(folders)}` : 'The User has no folders.',
    '',
    `Sentence: ${sentence}`,
  ].join('\n');
}

export function draftRequest(
  model: string,
  input: { sentence: string; folders: DraftFolder[] },
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 16000,
    output_config: { effort: 'low', format: DRAFT_FORMAT },
    messages: [{ role: 'user', content: draftInstructions(input.sentence, input.folders) }],
  };
}

/** The reply as written. Throws unless the reply ended normally and has the reply's shape. */
export function draftFromReply(message: Anthropic.Message): DraftReply {
  if (message.stop_reason !== 'end_turn') throw new Error(`Draft stopped with ${message.stop_reason}`);
  const text = message.content.find((block) => block.type === 'text');
  if (!text) throw new Error('Draft reply has no text');
  return readReplySchema.parse(JSON.parse(text.text));
}

export type CheckedDraft = { name: string; triggerType: TriggerType; graph: FlowGraph } | { problems: string[] };

function isDraftTrigger(value: string): value is (typeof DRAFT_TRIGGERS)[number] {
  return (DRAFT_TRIGGERS as readonly string[]).includes(value);
}

/**
 * Holds the reply to what the builder itself would store: a trigger that fires,
 * known steps, only `folderIds` (the User's own) as folders, and nothing left
 * blank. Every violation becomes a problem for the User.
 */
export function checkDraft(reply: DraftReply, folderIds: readonly string[]): CheckedDraft {
  const stated = reply.problems.map((problem) => problem.trim()).filter(Boolean);
  if (stated.length > 0) return { problems: stated };
  const automation = reply.automation;
  if (!automation) return { problems: ['The Assistant wrote no Automation for this sentence.'] };

  const problems: string[] = [];
  const triggerType = isDraftTrigger(automation.triggerType) ? automation.triggerType : null;
  if (!triggerType) problems.push('An Automation from a sentence can only start when a file is uploaded or analysed.');

  const steps: StepNode[] = [];
  automation.steps.forEach((candidate, index) => {
    const parsed = flowNodeSchema.safeParse({ ...candidate, id: `step-${index + 1}`, position: { x: 0, y: 0 } });
    if (!parsed.success || parsed.data.type === 'trigger') {
      problems.push(`Step ${index + 1} is not a step an Automation can have.`);
      return;
    }
    if (parsed.data.type === 'route-folder' && !folderIds.includes(parsed.data.config.folderId)) {
      problems.push(`Step ${index + 1} moves files to a folder that is not one of yours.`);
      return;
    }
    steps.push(parsed.data);
  });
  if (problems.length > 0 || !triggerType) return { problems };

  const name = automation.name.trim();
  const unfinished = incompleteReason({ name, steps });
  if (unfinished) return { problems: [unfinished] };

  const stored = createFlowSchema.safeParse({ name, triggerType, graph: toFlowGraph({ trigger: triggerType, steps }), enabled: false });
  if (!stored.success) return { problems: ['The Assistant wrote an Automation that cannot be stored.'] };
  return { name, triggerType, graph: stored.data.graph };
}
