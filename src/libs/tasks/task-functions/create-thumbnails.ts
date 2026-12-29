import { listImagesWithoutThumbnail } from '@/db/queries/tasks';
import { throwIfAborted } from '@/libs/abort';
import { createLogger } from '@/libs/logger';
import { storeThumbnail } from '@/libs/thumbnails';
import type { TaskFunction } from '@/types/tasks';

const log = createLogger('tasks');

/** Each original is held in memory while it is resized. */
const CONCURRENCY = 4;

/** Makes the Thumbnail of every image without one. A run cut short by the timeout loses nothing: the next one continues. */
export const createThumbnailsExecutor: TaskFunction = async (...args) => {
  const { signal } = args[args.length - 1];
  const files = await listImagesWithoutThumbnail();
  const results = { missing: files.length, created: 0, failed: 0 };

  for (let i = 0; i < files.length; i += CONCURRENCY) {
    throwIfAborted(signal);
    await Promise.all(
      files.slice(i, i + CONCURRENCY).map(async (file) => {
        try {
          if (await storeThumbnail(file)) results.created++;
        } catch (error) {
          results.failed++;
          log.error('Creating a Thumbnail failed', { fileId: file.id, error });
        }
      }),
    );
  }

  return results;
};
