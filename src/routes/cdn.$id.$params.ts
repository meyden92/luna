import { GetObjectCommand } from '@aws-sdk/client-s3';
import { createFileRoute } from '@tanstack/react-router';
import { getRequestIP } from '@tanstack/react-start/server';
import { getDeliverableImage } from '@/db/queries/delivery';
import { checkScopedRateLimit, retryAfterSeconds } from '@/libs/api/rate-limit';
import { clientIp } from '@/libs/client-ip';
import { meteredBody } from '@/libs/egress/metered-stream';
import { recordEgress } from '@/libs/egress/record';
import { canonicalRenditionParams, parseRenditionParamSegment } from '@/libs/rendition-params';
import { findRendition, makeRendition, verifyRenditionSignature } from '@/libs/renditions';
import { bucketName, getS3 } from '@/libs/S3Helper';
import { getConfig } from '@/libs/vault/vault';

async function handle(request: Request, id: string, segment: string): Promise<Response> {
  const { params, negotiated } = parseRenditionParamSegment(decodeURIComponent(segment), request.headers.get('accept'));
  const url = new URL(request.url);
  const file = await getDeliverableImage(id);

  if (!file || file.moderationStatus === 'quarantined') return new Response('Not found', { status: 404 });
  if (
    file.private &&
    !verifyRenditionSignature(file.id, canonicalRenditionParams(params), url.searchParams.get('sig'), url.searchParams.get('exp'))
  ) {
    return new Response('Forbidden', { status: 403 });
  }

  let rendition = await findRendition(file, params);
  if (!rendition) {
    const ip = clientIp(request.headers, getConfig('TRUSTED_PROXY_HOPS'), getRequestIP());
    const limit = checkScopedRateLimit('renditionCreate', ip ?? 'unknown');
    if (!limit.allowed) {
      return new Response('Too many requests', { status: 429, headers: { 'Retry-After': retryAfterSeconds(limit.retryAfterMs) } });
    }
    rendition = await makeRendition(file, params);
  }

  const object = await getS3().client.send(new GetObjectCommand({ Bucket: bucketName(rendition.inPrivateBucket), Key: rendition.s3Key }));
  const headers = new Headers({
    'Content-Type': rendition.contentType,
    'Content-Length': String(object.ContentLength),
    'Cache-Control': file.private ? 'private, max-age=60' : 'public, immutable, max-age=31536000',
  });
  if (negotiated) headers.set('Vary', 'Accept');
  return new Response(await meteredBody(object, (bytes) => recordEgress({ ownerId: file.ownerId, bytes })), { headers });
}

export const Route = createFileRoute('/cdn/$id/$params')({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params.id, params.params),
    },
  },
});
