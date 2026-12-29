const STATE_KEY = Symbol.for('lunashare.file-locks');
const globalState = globalThis as { [STATE_KEY]?: Map<string, Promise<unknown>> };
globalState[STATE_KEY] ??= new Map();
const locks = globalState[STATE_KEY];

/** Runs `change` once every earlier change to the same file has settled, within this process. Not reentrant. */
export async function withFileLock<T>(fileId: string, change: () => Promise<T>): Promise<T> {
  const previous = locks.get(fileId) ?? Promise.resolve();
  const run = previous.then(change, change);
  locks.set(fileId, run);
  try {
    return await run;
  } finally {
    if (locks.get(fileId) === run) locks.delete(fileId);
  }
}
