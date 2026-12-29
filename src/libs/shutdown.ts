interface ShutdownState {
  controller: AbortController;
  work: Set<Promise<unknown>>;
}

// On globalThis because Nitro plugins and routes can load separate instances of this module.
const registry = globalThis as typeof globalThis & { __lunashareShutdown?: ShutdownState };
registry.__lunashareShutdown ??= { controller: new AbortController(), work: new Set() };
const state = registry.__lunashareShutdown;

/** Aborts when the process has been told to stop. */
export const shutdownSignal = state.controller.signal;

export function beginShutdown(): void {
  state.controller.abort();
}

/** Registers work that no open request waits for, so a shutdown lets it finish. Returns the same promise. */
export function trackWork<T>(work: Promise<T>): Promise<T> {
  const forget = () => state.work.delete(work);
  state.work.add(work);
  work.then(forget, forget);
  return work;
}

/** Waits for tracked work, including work it starts meanwhile. Resolves to how much was still running after `timeoutMs`. */
export async function drainWork(timeoutMs: number): Promise<number> {
  let expired = false;
  const timeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      expired = true;
      resolve();
    }, timeoutMs).unref();
  });
  while (state.work.size > 0 && !expired) await Promise.race([Promise.allSettled(state.work), timeout]);
  return state.work.size;
}
