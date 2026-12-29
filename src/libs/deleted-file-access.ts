import { createLogger } from './logger';

const log = createLogger('storage');

type SetAccess = (fileId: string, isPrivate: boolean) => Promise<void>;
type DeletableFile = { id: string; private: boolean };

const CONCURRENCY = 20;

/** Imported lazily, since `./file-storage` needs a database at module load. */
const setFileAccess: SetAccess = async (fileId, isPrivate) => (await import('./file-storage')).setFileAccess(fileId, isPrivate);

/** Applies the access to every file before throwing the first failure. A file without an object has nothing to protect. */
async function setFilesAccess(files: DeletableFile[], isPrivate: (file: DeletableFile) => boolean, setAccess: SetAccess): Promise<void> {
  const failures: unknown[] = [];
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    await Promise.all(
      files.slice(i, i + CONCURRENCY).map((file) =>
        setAccess(file.id, isPrivate(file)).catch((error: unknown) => {
          if (!(error instanceof Error && error.name === 'NoSuchKey')) failures.push(error);
        }),
      ),
    );
  }
  if (failures.length > 0) throw failures[0];
}

function logRollbackFailure(error: unknown): void {
  log.error('Could not put the access of files back', { error });
}

/** Takes the direct storage links of files offline. Call before marking them deleted: when it throws, none may be. */
export async function withdrawObjects(files: DeletableFile[], setAccess: SetAccess = setFileAccess): Promise<void> {
  try {
    await setFilesAccess(files, () => true, setAccess);
  } catch (error) {
    await setFilesAccess(files, (file) => file.private, setAccess).catch(logRollbackFailure);
    throw error;
  }
}

/** Gives files leaving the recycle bin the access their owner chose. Call before restoring them: when it throws, none may be. */
export async function republishObjects(files: DeletableFile[], setAccess: SetAccess = setFileAccess): Promise<void> {
  try {
    await setFilesAccess(files, (file) => file.private, setAccess);
  } catch (error) {
    await setFilesAccess(files, () => true, setAccess).catch(logRollbackFailure);
    throw error;
  }
}
