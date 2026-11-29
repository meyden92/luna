import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Locale } from '@/libs/locales';
import { isMeaninglessFileName } from './apply-analysis';
import { jpegBlock, replyText, structuredRequest } from './request';

/**
 * The analyse call: an image in, a title, keywords, a description and the text
 * found in it out. Only the image, the language and the uploaded name, when it
 * says something, go to the vendor (ADR 0014).
 */

export const ANALYSIS_TITLE_MAX = 80;
export const ANALYSIS_KEYWORDS_MAX = 10;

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

function analysisInstructions(language: Locale, uploadedName: string): string {
  const name = LANGUAGE_NAMES[language];
  return [
    `Describe this image for its owner's file library, in ${name}. Keep names (of apps, websites, games, companies, products, people) as they are written.`,
    ...(isMeaninglessFileName(uploadedName)
      ? []
      : [`The file was uploaded as ${JSON.stringify(uploadedName)}; that name may tell the program, game or source it comes from.`]),
    '- title: a short file name of 2 to 5 words naming only the main subject, without a file extension; details belong in the keywords.',
    `- keywords: the words the owner would type to find exactly this image again months later. First name what it is and where it comes from as specifically as possible; a specific name makes generic category words unnecessary. Describe what is visible only when it is the point of the image, as in a photo, not when it is incidental content of a game, app or website; in a photo describe the subject, not the photography. Usually 3 to 6, never more than ${ANALYSIS_KEYWORDS_MAX}, lowercase. Words that are merely written in the image are already found through its text.`,
    '- description: two or three sentences on what the image shows.',
    '- text: all text visible in the image, transcribed exactly as written and never translated; empty when there is none.',
  ].join('\n');
}

export function analysisRequest(
  model: string,
  input: { jpeg: Buffer; language: Locale; uploadedName: string },
): Anthropic.MessageCreateParamsNonStreaming {
  return structuredRequest(model, ANALYSIS_FORMAT, [
    jpegBlock(input.jpeg),
    { type: 'text', text: analysisInstructions(input.language, input.uploadedName) },
  ]);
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
