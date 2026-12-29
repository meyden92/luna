import { createFileRoute } from '@tanstack/react-router';
import { getPlatformSettings } from '@/db/queries/platform-settings';
import { checkScopedRateLimit, retryAfterSeconds } from '@/libs/api/rate-limit';
import { validateTokenKey } from '@/libs/auth/token-auth';
import { peekMultipartToken } from '@/libs/multipart-token';
import { storeSharexUpload } from '@/libs/sharex-upload';
import { trackWork } from '@/libs/shutdown';

const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;
let inFlightSharexUploads = 0;

function tryAcquireUploadSlot(concurrency: number): boolean {
  if (inFlightSharexUploads >= concurrency) {
    return false;
  }
  inFlightSharexUploads += 1;
  return true;
}

function releaseUploadSlot(): void {
  inFlightSharexUploads = Math.max(0, inFlightSharexUploads - 1);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function handle(request: Request): Promise<Response> {
  const { sharexMaxUploadMib, sharexUploadConcurrency } = await getPlatformSettings();
  const maxUploadBytes = sharexMaxUploadMib * 1024 * 1024;
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > maxUploadBytes + MULTIPART_OVERHEAD_BYTES) {
    return json({ error: 'File too large', code: 'PAYLOAD_TOO_LARGE' }, 413);
  }

  // A request must not take an upload slot or have its file read before its Token is known to be valid.
  const authHeader = request.headers.get('authorization');
  const { token: key, body } = authHeader?.startsWith('Bearer ')
    ? { token: authHeader.slice(7), body: request.body }
    : await peekMultipartToken(request);
  if (!key) return json({ error: 'Missing authentication token', code: 'UNAUTHORIZED' }, 401);
  const tokenRecord = await validateTokenKey(key);
  if (!tokenRecord) return json({ error: 'Invalid token', code: 'UNAUTHORIZED' }, 401);

  const rl = checkScopedRateLimit('uploadSharex', tokenRecord.user.id);
  if (!rl.allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests', code: 'RATE_LIMITED' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': retryAfterSeconds(rl.retryAfterMs) },
    });
  }

  if (!tryAcquireUploadSlot(sharexUploadConcurrency)) {
    return new Response(JSON.stringify({ error: 'Server busy', code: 'SERVER_BUSY' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '5' },
    });
  }

  try {
    let formData: FormData;
    try {
      formData = await new Response(body, { headers: { 'Content-Type': request.headers.get('content-type') ?? '' } }).formData();
    } catch {
      return json({ error: 'Invalid form data', code: 'VALIDATION_FAILED' }, 400);
    }

    const file = formData.get('file') as File | null;
    if (!file) {
      return json({ error: 'Missing required fields', code: 'VALIDATION_FAILED' }, 400);
    }
    if (file.size > maxUploadBytes) {
      return json({ error: 'File too large', code: 'PAYLOAD_TOO_LARGE' }, 413);
    }

    return await storeSharexUpload(tokenRecord.user.id, tokenRecord, file);
  } finally {
    releaseUploadSlot();
  }
}

export const Route = createFileRoute('/api/upload/sharex')({
  server: { handlers: { POST: ({ request }) => trackWork(handle(request)) } },
});
