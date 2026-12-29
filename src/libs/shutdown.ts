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

/** Registers work that a shutdown lets finish even when no connection waits for it. Returns the same promise. */
export function trackWork<T>(work: Promise<T>): Promise<T> {
  const forget = () => state.work.delete(work);
  state.work.add(work);
  work.then(forget, forget);
  return work;
}

/** Resolves once no tracked work is left, including work it starts meanwhile. */
export async function drainWork(): Promise<void> {
  while (state.work.size > 0) await Promise.allSettled(state.work);
}

export function trackedWorkCount(): number {
  return state.work.size;
}
