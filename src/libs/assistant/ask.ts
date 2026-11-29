import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { jpegBlock, replyText, structuredRequest } from './request';

/**
 * The ask call behind an Automation's Question: an image and the User's yes-or-no question in, the answer and a reason
 * out. Only the image and the question go to the vendor, never the Analysis, so the answer is the same under every trigger.
 */

const answerReplySchema = z.object({ answer: z.boolean(), reason: z.string() });

export type AnswerReply = z.infer<typeof answerReplySchema>;

const ANSWER_FORMAT = zodOutputFormat(answerReplySchema);

function askInstructions(question: string): string {
  return [
    'Answer this yes-or-no question about the image with true for yes and false for no.',
    '- reason: one sentence on what in the image decides the answer, in the language of the question.',
    '',
    `Question: ${question}`,
  ].join('\n');
}

export function askRequest(model: string, input: { jpeg: Buffer; question: string }): Anthropic.MessageCreateParamsNonStreaming {
  return structuredRequest(model, ANSWER_FORMAT, [jpegBlock(input.jpeg), { type: 'text', text: askInstructions(input.question) }]);
}

/** The reply's answer. Throws unless the reply ended normally. */
export function answerFromReply(message: Anthropic.Message): AnswerReply {
  const reply = ANSWER_FORMAT.parse(replyText(message, 'Question'));
  return { answer: reply.answer, reason: reply.reason.trim() };
}
