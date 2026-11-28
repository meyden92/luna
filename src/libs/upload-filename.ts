/** A filename safe to store as a title and in a storage key: no path separators, never empty. */
export function sanitizeUploadFilename(filename: string): string {
  return filename.trim().replace(/[\\/]/g, '_') || 'upload';
}
