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
  source: z.array(z.string()),
  subject: z.array(z.string()),
  description: z.string(),
  text: z.string(),
});

type ReplyFields = z.infer<typeof analysisReplySchema>;

/** The reply as the rest of the Assistant uses it: source and subject merged into one list of keywords. */
export type AnalysisReply = Omit<ReplyFields, 'source' | 'subject'> & { keywords: string[] };

const ANALYSIS_FORMAT = zodOutputFormat(analysisReplySchema);

const LANGUAGE_NAMES: Record<Locale, string> = { en: 'English', de: 'German' };

function analysisInstructions(language: Locale, uploadedName: string): string {
  const name = LANGUAGE_NAMES[language];
  return [
    `Describe this image for its owner's file library, in ${name}. Every descriptive word is in ${name}, also when the image itself is in another language; only names (of apps, websites, games, companies, products, people) stay as they are written.`,
    ...(isMeaninglessFileName(uploadedName)
      ? []
      : [`The file was uploaded as ${JSON.stringify(uploadedName)}; that name may tell the program, game or source it comes from.`]),
    '- title: a short file name of 2 to 5 words naming only the main subject, without a file extension; details belong in source and subject.',
    '- source: where the image comes from or what it is a capture of, by its name: the app, website, platform, game, brand or company. Only names; a generic word such as website, app or game is not a source. One short term each, most specific first; empty when no name can be told, as for most photos.',
    '- subject: what the image is about, as the owner would search for it: for a photo the person or thing shown and what is distinctive about them (not lighting, mood or how it was photographed); for a capture of a screen, game, document or website, what that screen or document is about, not what happens to be on it. One short term each, no two for the same thing, 2 to 5.',
    'Words that are merely written in the image are already searchable through its text; do not repeat them in source or subject unless they name the source.',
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
  const keywords = [...reply.source, ...reply.subject]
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
