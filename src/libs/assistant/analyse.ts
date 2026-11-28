import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Locale } from '@/libs/locales';

/**
 * The analyse call: an image in, a title, keywords, a description and the text
 * found in it out, as structured output. The request builder and the reply
 * reader are pure; the caller runs the request under the Spending cap.
 */

export const ANALYSIS_TITLE_MAX = 80;
export const ANALYSIS_KEYWORDS_MAX = 6;

// Lengths and counts are asked for in the prompt and enforced in `analysisFromReply`,
// because structured output cannot constrain them.
const analysisReplySchema = z.object({
  title: z.string(),
  keywords: z.array(z.string()),
  description: z.string(),
  text: z.string(),
});

export type AnalysisReply = z.infer<typeof analysisReplySchema>;

const ANALYSIS_FORMAT = zodOutputFormat(analysisReplySchema);

const LANGUAGE_NAMES: Record<Locale, string> = { en: 'English', de: 'German' };

function analysisInstructions(language: Locale, currentName: string): string {
  const name = LANGUAGE_NAMES[language];
  return [
    `This image was uploaded as "${currentName}". Describe it for its owner's file library.`,
    `- title: a short descriptive file name in ${name}, at most ${ANALYSIS_TITLE_MAX} characters, without a file extension.`,
    `- keywords: up to ${ANALYSIS_KEYWORDS_MAX} lowercase keywords in ${name} that someone would search for, without commas.`,
    `- description: two or three sentences in ${name} on what the image shows.`,
    '- text: all text visible in the image, transcribed exactly as written and never translated; empty when there is none.',
  ].join('\n');
}

export function analysisRequest(
  model: string,
  input: { jpeg: Buffer; language: Locale; currentName: string },
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 16000,
    output_config: { effort: 'low', format: ANALYSIS_FORMAT },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: input.jpeg.toString('base64') } },
          { type: 'text', text: analysisInstructions(input.language, input.currentName) },
        ],
      },
    ],
  };
}

/** The reply's Analysis, held to the limits the prompt asks for. Throws unless the reply ended normally. */
export function analysisFromReply(message: Anthropic.Message): AnalysisReply {
  if (message.stop_reason !== 'end_turn') throw new Error(`Analysis stopped with ${message.stop_reason}`);
  const text = message.content.find((block) => block.type === 'text');
  if (!text) throw new Error('Analysis reply has no text');
  const reply = ANALYSIS_FORMAT.parse(text.text);
  const keywords = reply.keywords
    .map((keyword) =>
      keyword
        .replace(/[,\s]+/g, ' ')
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  return {
    title: reply.title.trim().slice(0, ANALYSIS_TITLE_MAX).trim(),
    keywords: [...new Set(keywords)].slice(0, ANALYSIS_KEYWORDS_MAX),
    description: reply.description.trim(),
    text: reply.text.trim(),
  };
}
