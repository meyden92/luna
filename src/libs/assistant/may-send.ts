/**
 * Whether an image may leave the server for the Assistant: never when the
 * User switched analysis off, the upload's Token excludes it, or it was private
 * at upload, unless the User asked for this file explicitly. Pure.
 */
export function assistantMaySend(image: {
  userSwitch: boolean;
  /** True for uploads that came without a Token. */
  tokenAllows: boolean;
  privateAtUpload: boolean;
  /** The User's own request for this file. */
  explicit: boolean;
}): boolean {
  if (image.explicit) return true;
  return image.userSwitch && image.tokenAllows && !image.privateAtUpload;
}

/** Whether the Assistant can look at a file of this type at all. */
export function isAssistantImage(contentType: string | null | undefined): boolean {
  return Boolean(contentType?.startsWith('image/'));
}
