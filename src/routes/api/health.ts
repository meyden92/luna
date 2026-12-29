import { createFileRoute } from '@tanstack/react-router';
import { databaseResponds } from '@/db/queries/health';
import { env } from '@/libs/env';

/** Must stay below the timeout of the container health check in docker-compose.yml. */
const DATABASE_TIMEOUT_MS = 3000;

export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: async () => {
        const database = await databaseResponds(DATABASE_TIMEOUT_MS);
        return Response.json(
          {
            status: database ? 'ok' : 'error',
            database: database ? 'ok' : 'unreachable',
            build: {
              commit: env.BUILD_COMMIT ?? 'unknown',
              time: env.BUILD_TIME ?? 'unknown',
            },
            timestamp: new Date().toISOString(),
          },
          { status: database ? 200 : 503 },
        );
      },
    },
  },
});
