import { GetObjectCommand } from '@aws-sdk/client-s3';
import { listUntypedGlbFiles, markFileAsModel3d } from '@/db/queries/tasks';
import { isAbortError, throwIfAborted } from '@/libs/abort';
import { createLogger } from '@/libs/logger';
import { isGlb } from '@/libs/model-3d';
import { fileLocation, getS3 } from '@/libs/S3Helper';
import type { TaskFunction } from '@/types/tasks';

const log = createLogger('tasks');

const CONCURRENCY = 4;

/** Marks the files stored as `application/octet-stream` that are GLBs as 3D models. */
export const detect3dModelsExecutor: TaskFunction = async (...args) => {
  const { signal } = args[args.length - 1];
  const files = await listUntypedGlbFiles();
  const results = { checked: files.length, recognised: 0, failed: 0 };

  for (let i = 0; i < files.length; i += CONCURRENCY) {
    throwIfAborted(signal);
    await Promise.all(
      files.slice(i, i + CONCURRENCY).map(async (file) => {
        try {
          const object = await getS3().client.send(new GetObjectCommand({ ...fileLocation(file), Range: 'bytes=0-7' }), {
            abortSignal: signal,
          });
          const header = await object.Body?.transformToByteArray();
          if (header && isGlb(header) && (await markFileAsModel3d(file.id))) results.recognised++;
        } catch (error) {
          if (signal.aborted || isAbortError(error)) throw error;
          results.failed++;
          log.error('Checking a file for a 3D model failed', { fileId: file.id, error });
        }
      }),
    );
  }

  return results;
};
