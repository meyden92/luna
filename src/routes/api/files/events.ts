import { createFileRoute } from '@tanstack/react-router';
import { subscribeFileEvents } from '@/libs/file-events';
import { requireAuthenticatedUser } from '@/libs/rbac/guards';
import { createSseWriter, eventStreamResponse, SSE_HEARTBEAT_MS } from '@/libs/sse-stream';

/**
 * The signed-in User's file events as server-sent events: one `file.updated`
 * per change the server makes to one of their files on its own, such as an
 * Analysis landing. Held open by the Files screen.
 */
async function handle(request: Request): Promise<Response> {
  let userId: string;
  try {
    userId = (await requireAuthenticatedUser(request.headers)).id;
  } catch {
    return Response.json({ error: 'Authentication required', code: 'UNAUTHORIZED' }, { status: 401 });
  }

  let unsubscribe = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const { send, close } = createSseWriter(controller, { signal: request.signal, heartbeatMs: SSE_HEARTBEAT_MS });
      unsubscribe = subscribeFileEvents(userId, send);
      request.signal.addEventListener(
        'abort',
        () => {
          unsubscribe();
          close();
        },
        { once: true },
      );
    },
    cancel() {
      unsubscribe();
    },
  });
  return eventStreamResponse(stream);
}

export const Route = createFileRoute('/api/files/events')({
  server: { handlers: { GET: ({ request }) => handle(request) } },
});
