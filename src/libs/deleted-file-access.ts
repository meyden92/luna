import { createLogger } from './logger';
import { fileS3Key, setObjectPrivacy } from './S3Helper';

const log = createLogger('storage');

type SetPrivacy = typeof setObjectPrivacy;
type StoredFile = { ownerId: string; url: string; private: boolean };

const CONCURRENCY = 20;

/** Applies the privacy to every object before throwing the first failure. A file without an object has nothing to protect. */
async function setObjectsPrivacy(files: StoredFile[], isPrivate: (file: StoredFile) => boolean, setPrivacy: SetPrivacy): Promise<void> {
  const failures: unknown[] = [];
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    await Promise.all(
      files.slice(i, i + CONCURRENCY).map((file) =>
        setPrivacy(fileS3Key(file.ownerId, file.url), isPrivate(file)).catch((error: unknown) => {
          if (!(error instanceof Error && error.name === 'NoSuchKey')) failures.push(error);
        }),
      ),
    );
  }
  if (failures.length > 0) throw failures[0];
}

function logRollbackFailure(error: unknown): void {
  log.error('Could not put the privacy of storage objects back', { error });
}

/** Takes the direct storage links of files offline. Call before marking them deleted: when it throws, none may be. */
export async function withdrawObjects(files: StoredFile[], setPrivacy: SetPrivacy = setObjectPrivacy): Promise<void> {
  try {
    await setObjectsPrivacy(files, () => true, setPrivacy);
  } catch (error) {
    await setObjectsPrivacy(files, (file) => file.private, setPrivacy).catch(logRollbackFailure);
    throw error;
  }
}

/** Gives files leaving the recycle bin the access their owner chose. Call before restoring them: when it throws, none may be. */
export async function republishObjects(files: StoredFile[], setPrivacy: SetPrivacy = setObjectPrivacy): Promise<void> {
  try {
    await setObjectsPrivacy(files, (file) => file.private, setPrivacy);
  } catch (error) {
    await setObjectsPrivacy(files, () => true, setPrivacy).catch(logRollbackFailure);
    throw error;
  }
}
