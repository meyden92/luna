import { getOwnedFile, updateOwnedFile } from '@/db/queries/files';
import { withFileLock } from './file-lock';
import { applyFileAccess } from './file-storage';
import { UserFacingError } from './user-facing-error';

/** Makes an owner's live file private or public, in storage and in the database. Refuses to publish a file moderation holds. */
export function changeFilePrivacy({ id, ownerId }: { id: string; ownerId: string }, isPrivate: boolean, actorId: string): Promise<void> {
  return withFileLock(id, async () => {
    const file = await getOwnedFile(id, ownerId);
    if (!file || file.isDeleted) throw new UserFacingError('This file no longer exists.');
    if (file.private === isPrivate) return;
    if (!isPrivate && file.moderationStatus === 'quarantined') {
      throw new UserFacingError(`“${file.title}” cannot be made public: moderation holds it.`);
    }
    // Storage first, so a failure there cannot leave the database claiming a privacy the objects do not have.
    await applyFileAccess(id, isPrivate);
    try {
      await updateOwnedFile({ id, ownerId, values: { private: isPrivate } }, actorId);
    } catch (error) {
      await applyFileAccess(id, file.private);
      throw error;
    }
  });
}
