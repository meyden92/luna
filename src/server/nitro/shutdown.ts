import { definePlugin } from 'nitro';
import { createLogger } from '@/libs/logger';
import { beginShutdown, drainWork, shutdownSignal, trackedWorkCount } from '@/libs/shutdown';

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

  const begin = (signal: NodeJS.Signals) => {
    if (shutdownSignal.aborted) return;
    log.info('Shutting down', { signal });
    beginShutdown();
    setTimeout(() => {
      log.warn('Stopping before everything finished', { backgroundWork: trackedWorkCount() });
      process.exit(0);
    }, SHUTDOWN_LIMIT_MS);
  };
  process.on('SIGTERM', begin);
  process.on('SIGINT', begin);

  nitroApp.hooks.hook('close', async () => {
    await drainWork();
    log.info('Shut down');
    process.exit(0);
  });
});
