import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Locale } from '@/libs/locales';
import { jpegBlock, replyText, structuredRequest } from './request';

/** The analyse call: an image in, a title, keywords, a description and the text found in it out. Only the image and the language go to the vendor. */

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

function analysisInstructions(language: Locale): string {
  const name = LANGUAGE_NAMES[language];
  return [
    "Describe this image for its owner's file library.",
    `- title: a short descriptive file name in ${name}, at most ${ANALYSIS_TITLE_MAX} characters, without a file extension.`,
    `- keywords: up to ${ANALYSIS_KEYWORDS_MAX} lowercase keywords in ${name} that someone would search for, without commas.`,
    `- description: two or three sentences in ${name} on what the image shows.`,
    '- text: all text visible in the image, transcribed exactly as written and never translated; empty when there is none.',
  ].join('\n');
}

export function analysisRequest(model: string, input: { jpeg: Buffer; language: Locale }): Anthropic.MessageCreateParamsNonStreaming {
  return structuredRequest(model, ANALYSIS_FORMAT, [jpegBlock(input.jpeg), { type: 'text', text: analysisInstructions(input.language) }]);
}

/** Models overshoot the length they are asked for; the cut falls after the last whole word, or mid-word when there is none. */
function limitTitle(title: string): string {
  if (title.length <= ANALYSIS_TITLE_MAX) return title;
  const cut = title.slice(0, ANALYSIS_TITLE_MAX + 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut.slice(0, ANALYSIS_TITLE_MAX)).trim();
}

/** The reply's Analysis, held to the limits the prompt asks for. Throws unless the reply ended normally. */
export function analysisFromReply(message: Anthropic.Message): AnalysisReply {
  const reply = ANALYSIS_FORMAT.parse(replyText(message, 'Analysis'));
  const keywords = reply.keywords
    .map((keyword) =>
      keyword
        .replace(/[,\s]+/g, ' ')
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  return {
    title: limitTitle(reply.title.trim()),
    keywords: [...new Set(keywords)].slice(0, ANALYSIS_KEYWORDS_MAX),
    description: reply.description.trim(),
    text: reply.text.trim(),
  };
}
