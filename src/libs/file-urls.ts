import { isModel3d } from './model-3d';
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

/** Whether a file can be shown as a picture: an image always, a 3D model once it has a Thumbnail. */
export function hasPicture(contentType: string | null, thumbnailKey: string | null): boolean {
  return Boolean(contentType?.startsWith('image/')) || (isModel3d(contentType) && thumbnailKey !== null);
}

/** The Thumbnail of a file, or the original while it has none, so ask `hasPicture` first unless the file is an image. */
export function thumbnailUrl(file: LinkedFile & { thumbnailKey: string | null }): string {
  if (!file.thumbnailKey) return fileUrl(file);
  return file.private ? `${ownFileUrl(file.id)}?thumbnail` : getCDNImage(`/${file.thumbnailKey}`);
}

/** The picture a link preview shows for a public 3D model's Thumbnail; null for every other file, a private one above all. */
export function linkThumbnailUrl(file: LinkedFile & { contentType: string; thumbnailKey: string | null }): string | null {
  return !file.private && isModel3d(file.contentType) && file.thumbnailKey ? thumbnailUrl(file) : null;
}
