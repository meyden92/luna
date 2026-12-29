import { listFilesToMakePrivate, listPublicBucketRenditions } from '@/db/queries/tasks';
import { throwIfAborted } from '@/libs/abort';
import { deleteRenditions, setFileAccess } from '@/libs/file-storage';
import { createLogger } from '@/libs/logger';
import { getS3 } from '@/libs/S3Helper';
import type { TaskFunction } from '@/types/tasks';

const log = createLogger('tasks');

const CONCURRENCY = 10;

/**
 * Moves private and deleted files out of the public bucket and drops the
 * renditions cached there. A run cut short by the timeout loses nothing: the
 * next one continues.
 */
export const moveFilesToPrivateBucketExecutor: TaskFunction = async (...args) => {
  const { signal } = args[args.length - 1];
  if (!getS3().privateBucket) return { skipped: 'The Vault names no private bucket' };

  const files = await listFilesToMakePrivate();
  const results = { moved: 0, missingInStorage: 0, failed: 0, renditionsDeleted: 0 };
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    throwIfAborted(signal);
    await Promise.all(
      files.slice(i, i + CONCURRENCY).map(async ({ id }) => {
        try {
          await setFileAccess(id, true);
          results.moved++;
        } catch (error) {
          if (error instanceof Error && error.name === 'NoSuchKey') {
            results.missingInStorage++;
            return;
          }
          results.failed++;
          log.error('Moving a file to the private bucket failed', { fileId: id, error });
        }
      }),
    );
  }

  const renditions = await listPublicBucketRenditions();
  for (let i = 0; i < renditions.length; i += CONCURRENCY) {
    throwIfAborted(signal);
    const batch = renditions.slice(i, i + CONCURRENCY);
    const deleted = await deleteRenditions(batch);
    results.renditionsDeleted += deleted;
    results.failed += batch.length - deleted;
  }
  if (results.failed > 0)
    throw new Error(`${results.failed} object(s) are still in the public bucket; the server log says why. Run the task again.`);
  return results;
};
