import { MEDIA_KINDS, type MediaKind } from '@/libs/studio/types';

/** What the Files screen filters by; `file` is every file of no media kind. */
export type FileKind = MediaKind | 'file';
export const FILE_KINDS: readonly FileKind[] = [...MEDIA_KINDS, 'file'];

/** What the Storage panel sums up; `other` is every file of no media kind. */
export type StorageKind = MediaKind | 'other';
export const STORAGE_KINDS: readonly StorageKind[] = [...MEDIA_KINDS, 'other'];

export function isMediaKind(kind: string | undefined): kind is MediaKind {
  return MEDIA_KINDS.some((media) => media === kind);
}
