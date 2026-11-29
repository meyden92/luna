import { describe, expect, test } from 'bun:test';
import type Anthropic from '@anthropic-ai/sdk';
import { analysisFromReply, analysisRequest } from './analyse';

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

const reply = { title: 'A cat', source: [], subject: ['cat'], description: 'A cat on a sofa.', text: 'MEOW' };
const analysis = { title: 'A cat', keywords: ['cat'], description: 'A cat on a sofa.', text: 'MEOW' };

describe('analysisFromReply', () => {
  test('reads the structured reply of a normal end', () => {
    expect(analysisFromReply(message('end_turn', JSON.stringify(reply)))).toEqual(analysis);
  });

  test('any other stop is a failure', () => {
    for (const stop of ['max_tokens', 'refusal', 'pause_turn', 'stop_sequence', 'tool_use'] as const) {
      expect(() => analysisFromReply(message(stop, JSON.stringify(reply)))).toThrow(stop);
    }
  });

  test('a reply that is not the schema is a failure', () => {
    expect(() => analysisFromReply(message('end_turn', '{"title":"x"}'))).toThrow();
  });

  test('source and subject merge into the keywords, source first, a repeat across both counted once', () => {
    const merged = analysisFromReply(
      message('end_turn', JSON.stringify({ ...reply, source: ['Steam', 'Elder Scrolls'], subject: ['elder scrolls', 'quest log'] })),
    );
    expect(merged.keywords).toEqual(['steam', 'elder scrolls', 'quest log']);
  });

  test('holds title and keywords to the limits the prompt asks for', () => {
    const long = analysisFromReply(
      message(
        'end_turn',
        JSON.stringify({
          title: ` ${'x'.repeat(100)} `,
          source: ['Cat', 'red, blue', ' ', 'a', 'b'],
          subject: ['cat', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
          description: ' d ',
          text: ' Ünïcode TEXT ',
        }),
      ),
    );
    expect(long.title).toHaveLength(80);
    expect(long.keywords).toEqual(['cat', 'red blue', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(long.description).toBe('d');
    expect(long.text).toBe('Ünïcode TEXT');
  });

  test('a title over the limit is cut at the last whole word', () => {
    const words = `${'word '.repeat(15)}expression`;
    const { title } = analysisFromReply(message('end_turn', JSON.stringify({ ...reply, title: words })));
    expect(title).toBe('word '.repeat(15).trim());
  });
});

describe('analysisRequest', () => {
  const sent = (uploadedName: string) =>
    JSON.stringify(analysisRequest('claude-haiku-5-5', { jpeg: Buffer.from('jpeg'), language: 'de', uploadedName }));

  test('carries an uploaded name that says something', () => {
    expect(sent('eso64_2026-11-29_00-46-34.png')).toContain('eso64_2026-11-29_00-46-34.png');
  });

  test('leaves out a meaningless uploaded name', () => {
    expect(sent('Screenshot 2026-11-29 at 00.46.34.png')).not.toContain('Screenshot 2026-11-29');
  });
});
