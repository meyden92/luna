import { getCDNImage } from './utils';

type LinkedFile = { id: string; ownerId: string; url: string; private: boolean };

/** Where its owner's or an admin's browser loads a file by id, in whatever state the file is. */
export function ownFileUrl(id: string): string {
  return `/api/file/${encodeURIComponent(id)}`;
}

/** Where the owner's browser loads a file: the CDN, or for a private one the app, which redirects to a signed link. */
export function fileUrl(file: LinkedFile): string {
  return file.private ? ownFileUrl(file.id) : getCDNImage(`/${file.ownerId}/${file.url}`);
}

/** The Thumbnail of an image, or the original while it has none. */
export function thumbnailUrl(file: LinkedFile & { thumbnailKey: string | null }): string {
  if (!file.thumbnailKey) return fileUrl(file);
  return file.private ? `${ownFileUrl(file.id)}?thumbnail` : getCDNImage(`/${file.thumbnailKey}`);
}
