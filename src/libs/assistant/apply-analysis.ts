import { mergeTags, parseTags } from '@/libs/file-tags';
import { sanitizeUploadFilename } from '@/libs/upload-filename';

/** What the previous Analysis of the file wrote into it. */
export interface PreviousAnalysis {
  setTitle: string | null;
  setTags: string[];
}

export interface AppliedAnalysis {
  title: string;
  tags: string;
  /** The title this Analysis set, or null when the file keeps its title. */
  setTitle: string | null;
  /** The keywords this Analysis added to the tags. */
  setTags: string[];
  originalName: string | null;
}

/** ".png" of "photo.png"; empty for a title without a plain extension. */
function extensionOf(title: string): string {
  const dot = title.lastIndexOf('.');
  if (dot <= 0) return '';
  const extension = title.slice(dot);
  return /^\.[A-Za-z0-9]{1,10}$/.test(extension) ? extension : '';
}

// A screenshot or "image" name followed by nothing but dates, numbers and separators, a bare date or number, or a hash or UUID.
const MEANINGLESS_NAME =
  /^((screenshot|screen ?shot|bildschirmfoto|bildschirmaufnahme|capture|clipboard|image|bild|photo|foto|untitled|unbenannt|unnamed)([ _.:()\-0-9]|um|at|von|from)*|[0-9 _.:-]+|[0-9a-f-]{16,})$/i;

/** Whether a file name says nothing about the file, judged without its extension. */
export function isMeaninglessFileName(name: string): boolean {
  const stem = name.slice(0, name.length - extensionOf(name).length).trim();
  return MEANINGLESS_NAME.test(stem);
}

/**
 * How an Analysis reply changes a file's title and tags. With `replaceTitles`
 * off the title is never replaced. Otherwise a first Analysis replaces it only
 * when it is meaningless, a later one only while it is the title the previous
 * Analysis set. Keywords the User removed since are not added again. Pure.
 */
export function applyAnalysis(input: {
  currentTitle: string;
  currentTags: string | null;
  currentOriginalName: string | null;
  previous: PreviousAnalysis | null;
  reply: { title: string; keywords: string[] };
  /** The admin's choice whether the Assistant may replace titles at all. */
  replaceTitles: boolean;
}): AppliedAnalysis {
  const { currentTitle, currentOriginalName, previous, reply } = input;

  const titleIsReplaceable =
    input.replaceTitles &&
    (previous ? previous.setTitle !== null && currentTitle === previous.setTitle : isMeaninglessFileName(currentTitle));
  const replyTitle = reply.title.trim();
  const replacesTitle = titleIsReplaceable && replyTitle !== '';
  const title = replacesTitle ? sanitizeUploadFilename(replyTitle + extensionOf(currentTitle)) : currentTitle;

  const current = parseTags(input.currentTags);
  const previousSet = previous?.setTags ?? [];
  const removedByUser = previousSet.filter((tag) => !current.includes(tag));
  const kept = current.filter((tag) => !previousSet.includes(tag));
  const setTags = reply.keywords.filter((keyword) => !removedByUser.includes(keyword) && !kept.includes(keyword));

  return {
    title,
    tags: mergeTags(kept.join(','), setTags),
    setTitle: replacesTitle ? title : null,
    setTags,
    originalName: replacesTitle ? (currentOriginalName ?? currentTitle) : currentOriginalName,
  };
}
