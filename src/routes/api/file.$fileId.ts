import { createFileRoute } from '@tanstack/react-router';
import { getFileForViewing } from '@/db/queries/delivery';
import { getOptionalAuthenticatedUser } from '@/libs/rbac/guards';
import { isUserAdmin } from '@/libs/rbac/service';
import { bucketName, fileLocation, getPrivateSignedUrl } from '@/libs/S3Helper';

const SIGNED_URL_SECONDS = 900;
/** Well below the signed link's lifetime, so a cached redirect never leads to an expired one. */
const REDIRECT_CACHE_SECONDS = 300;

/**
 * Redirects a file's owner, or an admin, to a short-lived link to its original or
 * Thumbnail in storage. The bytes bypass the app and are not counted as egress.
 */
async function handle(request: Request, fileId: string): Promise<Response> {
  const viewerId = (await getOptionalAuthenticatedUser(request.headers))?.id;
  if (!viewerId) return new Response('Unauthorized', { status: 401 });

  const file = await getFileForViewing(fileId);
  const visibleToOwner = file?.ownerId === viewerId && !file.isDeleted && file.moderationStatus !== 'quarantined';
  if (!file || !(visibleToOwner || (await isUserAdmin(viewerId)))) return new Response('Not found', { status: 404 });

  const wantsThumbnail = new URL(request.url).searchParams.has('thumbnail');
  const object =
    wantsThumbnail && file.thumbnailKey ? { Bucket: bucketName(file.inPrivateBucket), Key: file.thumbnailKey } : fileLocation(file);
  return new Response(null, {
    status: 302,
    headers: {
      Location: await getPrivateSignedUrl(object, SIGNED_URL_SECONDS),
      'Cache-Control': `private, max-age=${REDIRECT_CACHE_SECONDS}`,
    },
  });
}

export const Route = createFileRoute('/api/file/$fileId')({
  server: { handlers: { GET: ({ request, params }) => handle(request, params.fileId) } },
});
