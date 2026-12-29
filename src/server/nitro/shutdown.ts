import { definePlugin } from 'nitro';
import { createLogger } from '@/libs/logger';
import { beginShutdown, drainWork } from '@/libs/shutdown';

const log = createLogger('shutdown');

/** Time for open requests, after which the server cuts their connections. */
const REQUEST_GRACE_SECONDS = 20;
/** Bound for the whole shutdown. Must stay below the container's stop grace period (docker-compose.yml). */
const SHUTDOWN_LIMIT_MS = 25_000;

// The server itself stops accepting connections on SIGTERM and SIGINT, waits for
// open requests, and then calls the `close` hook. The dev server never goes
// through that, and has its own signal handling.
export default definePlugin((nitroApp) => {
  if (import.meta.dev) return;

  // Read by srvx, which starts serving after the plugins have run.
  process.env.SERVER_SHUTDOWN_TIMEOUT ??= String(REQUEST_GRACE_SECONDS);

  let deadline = 0;
  const begin = (signal: NodeJS.Signals) => {
    if (deadline) return;
    deadline = Date.now() + SHUTDOWN_LIMIT_MS;
    log.info('Shutting down', { signal });
    beginShutdown();
  };
  process.on('SIGTERM', begin);
  process.on('SIGINT', begin);

  nitroApp.hooks.hook('close', async () => {
    const unfinished = await drainWork(Math.max(deadline - Date.now(), 0));
    if (unfinished > 0) log.warn('Stopping with background work still running', { unfinished });
    else log.info('Shut down');
    process.exit(0);
  });
});
