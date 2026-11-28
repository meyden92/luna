/**
 * Per-User fan-out of server events to the open SSE streams of one event family.
 *
 * In memory, like the rate limiter: one instance serves every tab. The
 * listeners live on `globalThis`, keyed by channel name, because a Nitro plugin
 * (the poller) and the routes can load this module as separate instances in dev.
 * Channel names must be unique per event family; two channels with the same name
 * share one registry.
 */

export type UserEventChannel<E> = {
  /** Registers a listener for the User's events; returns its unsubscribe. */
  subscribe: (userId: string, listener: (event: E) => void) => () => void;
  /** Lets callers skip building an event nobody would receive. */
  hasListeners: (userId: string) => boolean;
  publish: (userId: string, event: E) => void;
};

type Registry = Map<string, Map<string, Set<(event: never) => void>>>;

const global = globalThis as typeof globalThis & { __lunashareUserEventChannels?: Registry };

export function createUserEventChannel<E>(name: string): UserEventChannel<E> {
  global.__lunashareUserEventChannels ??= new Map();
  let family = global.__lunashareUserEventChannels.get(name);
  if (!family) {
    family = new Map();
    global.__lunashareUserEventChannels.set(name, family);
  }
  const listeners = family as Map<string, Set<(event: E) => void>>;

  return {
    subscribe(userId, listener) {
      let set = listeners.get(userId);
      if (!set) {
        set = new Set();
        listeners.set(userId, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(userId);
      };
    },
    hasListeners: (userId) => listeners.has(userId),
    publish(userId, event) {
      for (const listener of listeners.get(userId) ?? []) listener(event);
    },
  };
}
