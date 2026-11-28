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

/**
 * How an Analysis reply changes a file's title and tags. The title is replaced
 * only while it is the one the previous Analysis set (or there was none), and
 * keywords the User removed since are not added again. Pure.
 */
export function applyAnalysis(input: {
  currentTitle: string;
  currentTags: string | null;
  currentOriginalName: string | null;
  previous: PreviousAnalysis | null;
  reply: { title: string; keywords: string[] };
}): AppliedAnalysis {
  const { currentTitle, currentOriginalName, previous, reply } = input;

  const titleIsReplaceable = !previous || (previous.setTitle !== null && currentTitle === previous.setTitle);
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
