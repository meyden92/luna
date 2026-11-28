import { describe, expect, test } from 'bun:test';
import type Anthropic from '@anthropic-ai/sdk';
import { flowGraphSchema } from '@/schemas/flow-schema';
import { checkDraft, type DraftReply, draftFromReply } from './draft';

const FOLDERS = ['f-invoices', 'f-holiday'];

function reply(automation: DraftReply['automation'], problems: string[] = []): DraftReply {
  return { problems, automation };
}

const fitting = reply({
  name: 'Invoices',
  triggerType: 'analysed',
  steps: [
    { type: 'route-folder', config: { folderId: 'f-invoices' } },
    { type: 'question', config: { question: 'Is this an invoice?' } },
    { type: 'tag', config: { tags: ['invoice'] } },
  ],
});

describe('checkDraft', () => {
  test('a fitting reply becomes a valid graph with the Question ahead of the actions', () => {
    const result = checkDraft(fitting, FOLDERS);
    if ('problems' in result) throw new Error(result.problems.join(' '));

    expect(result.name).toBe('Invoices');
    expect(result.triggerType).toBe('analysed');
    expect(flowGraphSchema.safeParse(result.graph).success).toBe(true);
    expect(result.graph.nodes.map((node) => node.type)).toEqual(['trigger', 'question', 'route-folder', 'tag']);
    expect(result.graph.nodes[0]?.config).toEqual({ triggerType: 'analysed' });
  });

  test("the Assistant's own problems are returned and nothing else is checked", () => {
    expect(checkDraft(reply(null, ['There is no folder “Taxes”.', ' ']), FOLDERS)).toEqual({ problems: ['There is no folder “Taxes”.'] });
  });

  test('a reply with neither an Automation nor a problem is a problem', () => {
    expect(checkDraft(reply(null), FOLDERS)).toEqual({ problems: [expect.any(String)] });
  });

  test('a trigger that never fires for a written Automation is a problem', () => {
    for (const triggerType of ['view', 'schedule', 'manual', 'form-submit', 'nonsense']) {
      const result = checkDraft(reply({ ...fitting.automation!, triggerType }), FOLDERS);
      expect(result).toEqual({ problems: [expect.stringContaining('uploaded or analysed')] });
    }
  });

  test("a folder id that is not one of the User's is a problem", () => {
    const result = checkDraft(
      reply({ ...fitting.automation!, steps: [{ type: 'route-folder', config: { folderId: 'f-someone-else' } }] }),
      FOLDERS,
    );
    expect(result).toEqual({ problems: [expect.stringContaining('not one of yours')] });
  });

  test('a step the schema does not know, or a second trigger, is a problem', () => {
    for (const step of [
      { type: 'delete', config: {} },
      { type: 'trigger', config: { triggerType: 'upload' } },
      { type: 'tag', config: { tags: 'invoice' } },
    ]) {
      expect(checkDraft(reply({ ...fitting.automation!, steps: [step] }), FOLDERS)).toEqual({
        problems: [expect.stringContaining('Step 1')],
      });
    }
  });

  test('an unfinished step or a blank name is a problem', () => {
    expect(checkDraft(reply({ ...fitting.automation!, name: ' ' }), FOLDERS)).toEqual({ problems: [expect.stringContaining('name')] });
    const blankCondition = { type: 'condition', config: { field: 'title', contains: ' ' } };
    expect(checkDraft(reply({ ...fitting.automation!, steps: [blankCondition] }), FOLDERS)).toEqual({
      problems: [expect.stringContaining('Only if')],
    });
  });

  test('every problem is listed, not only the first', () => {
    const result = checkDraft(
      reply({ name: 'x', triggerType: 'view', steps: [{ type: 'route-folder', config: { folderId: 'elsewhere' } }] }),
      FOLDERS,
    );
    expect('problems' in result && result.problems).toHaveLength(2);
  });

  test('a name longer than an Automation may have is a problem', () => {
    expect(checkDraft(reply({ ...fitting.automation!, name: 'n'.repeat(121) }), FOLDERS)).toEqual({ problems: [expect.any(String)] });
  });
});

function message(stopReason: Anthropic.StopReason, text: string): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  } as unknown as Anthropic.Message;
}

describe('draftFromReply', () => {
  test('reads a reply even when it breaks the vocabulary, which checkDraft then rejects', () => {
    const text = JSON.stringify({ problems: [], automation: { name: 'n', triggerType: 'view', steps: [{ type: 'delete', config: {} }] } });
    expect(draftFromReply(message('end_turn', text)).automation?.triggerType).toBe('view');
  });

  test('any other stop, or a reply that is not the shape, is a failure', () => {
    expect(() => draftFromReply(message('max_tokens', '{}'))).toThrow('max_tokens');
    expect(() => draftFromReply(message('end_turn', '{"problems":"none"}'))).toThrow();
  });
});
