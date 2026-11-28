import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

/**
 * The ask call behind an Automation's Question: an image and the User's
 * yes-or-no question in, the answer and a one-sentence reason out, as
 * structured output. Only the image and the question go to the vendor, never
 * the file's name or its Analysis, so the answer is the same under every
 * trigger. The request builder and the reply reader are pure; the caller runs
 * the request under the Spending cap.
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
  return {
    model,
    max_tokens: 16000,
    output_config: { effort: 'low', format: ANSWER_FORMAT },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: input.jpeg.toString('base64') } },
          { type: 'text', text: askInstructions(input.question) },
        ],
      },
    ],
  };
}

/** The reply's answer. Throws unless the reply ended normally. */
export function answerFromReply(message: Anthropic.Message): AnswerReply {
  if (message.stop_reason !== 'end_turn') throw new Error(`Question stopped with ${message.stop_reason}`);
  const text = message.content.find((block) => block.type === 'text');
  if (!text) throw new Error('Question reply has no text');
  const reply = ANSWER_FORMAT.parse(text.text);
  return { answer: reply.answer, reason: reply.reason.trim() };
}
