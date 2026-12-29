import { format, isToday, isYesterday } from 'date-fns';
import { fileUrl, thumbnailUrl } from '@/libs/file-urls';
import { buildViewUrl } from '@/libs/view-link';

/**
 * The file on the Preview stage.
 *
 * This is the seam between the Files gallery, which owns `previewId`, and the
 * Preview. It carries what the stage needs to read from storage rather than
 * through the app server.
 */
export type PreviewFile = {
  id: string;
  name: string;
  size: number | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  createdAt: Date | string;
  isPrivate: boolean;
  folderId: string | null;
  tags: string[];
  /** The storage key, which with the owner id gives the CDN address. */
  url: string;
  ownerId: string;
  /** The storage key of its Thumbnail; null while it has none. */
  thumbnailKey: string | null;
  /** The title the file arrived with, while an Analysis has replaced it; null otherwise. */
  originalName: string | null;
  /** What the Assistant found in the image; null while it has no Analysis. */
  analysis: { description: string; text: string } | null;
};

/**
 * The file's own address, the same one a middle-click on its card opens.
 *
 * `/api/d/:id` would also answer, but it would put every full-size view on a
 * connection with a 10s idle timeout in production and record egress against a
 * view the owner is taking of their own file.
 */
export function previewFileUrl(file: PreviewFile): string {
  return fileUrl({ ...file, private: file.isPrivate });
}

/** The address of the small copy the filmstrip shows. */
export function previewThumbnailUrl(file: PreviewFile): string {
  return thumbnailUrl({ ...file, private: file.isPrivate });
}

/** The public share page a "Copy link" hands out. */
export function previewShareUrl(file: PreviewFile): string {
  return buildViewUrl(window.location.origin, { id: file.id, contentType: file.mimeType ?? '' });
}

/** Only an image can be preloaded, or go onto the clipboard as an image. */
export function isPreviewImage(mimeType: string | null): boolean {
  return Boolean(mimeType?.startsWith('image/'));
}

/**
 * The short type label the panel shows twice — in the metadata line and in the
 * details list. The file name is the better source ("shot.png" → "PNG") because
 * a mime subtype can be a mouthful (`image/svg+xml`); the subtype is the
 * fallback for a name with no extension.
 */
export function previewTypeLabel(file: PreviewFile): string {
  const extension = file.name.includes('.') ? file.name.split('.').pop() : undefined;
  if (extension) return extension.toUpperCase().slice(0, 5);
  const subtype = file.mimeType?.split('/')[1];
  return subtype ? subtype.toUpperCase().slice(0, 5) : 'FILE';
}

/** The extension as it reads on the stage placeholder for a non-image: ".pdf". */
export function previewExtensionLabel(file: PreviewFile): string {
  return `.${previewTypeLabel(file).toLowerCase()}`;
}

/** "Today, 14:02" · "Yesterday, 09:31" · "12 Mar 2026, 14:02". */
export function formatUploadedAt(createdAt: Date | string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const time = format(date, 'HH:mm');
  if (isToday(date)) return `Today, ${time}`;
  if (isYesterday(date)) return `Yesterday, ${time}`;
  return `${format(date, 'd MMM yyyy')}, ${time}`;
}
