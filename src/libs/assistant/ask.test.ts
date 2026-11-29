import { describe, expect, test } from 'bun:test';
import type Anthropic from '@anthropic-ai/sdk';
import { answerFromReply } from './ask';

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

describe('answerFromReply', () => {
  test('reads the answer and reason of a normal end', () => {
    expect(answerFromReply(message('end_turn', '{"answer":false,"reason":" It shows a cat. "}'))).toEqual({
      answer: false,
      reason: 'It shows a cat.',
    });
  });

  test('any other stop is a failure, never a yes or a no', () => {
    for (const stop of ['max_tokens', 'refusal', 'pause_turn', 'stop_sequence', 'tool_use'] as const) {
      expect(() => answerFromReply(message(stop, '{"answer":true,"reason":"r"}'))).toThrow(stop);
    }
  });

  test('a reply that is not the schema is a failure', () => {
    expect(() => answerFromReply(message('end_turn', '{"answer":"yes","reason":"r"}'))).toThrow();
  });
});
