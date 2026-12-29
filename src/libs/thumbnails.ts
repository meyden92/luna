import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { acceptsThumbnail, setThumbnailKey } from '@/db/queries/files';
import { getPlatformSettings } from '@/db/queries/platform-settings';
import { createLogger } from '@/libs/logger';
import { withFileLock } from './file-lock';
import { renderThumbnail } from './render-thumbnail';
import { bucketName, fileLocation, getS3 } from './S3Helper';
import { renderStoragePath } from './storage-paths';

const log = createLogger('thumbnails');

type ThumbnailSource = { id: string; ownerId: string; url: string; private: boolean; inPrivateBucket: boolean };

/**
 * Stores the Thumbnail of a file beside its original and records it. It is made
 * from `original`: the image itself, which is read from storage unless the
 * caller still holds it, or the picture taken of a 3D model. Returns the key, or
 * null when the file was deleted or its privacy changed meanwhile.
 */
export async function storeThumbnail(file: ThumbnailSource, original?: Uint8Array): Promise<string | null> {
  const { client } = getS3();
  const source = original ?? (await readOriginal(file));
  const { renditionPath } = await getPlatformSettings();
  const body = await renderThumbnail(source);
  const object = {
    Bucket: bucketName(file.inPrivateBucket),
    Key: renderStoragePath<'renditionPath'>(renditionPath, { userId: file.ownerId, fileId: file.id, hash: 'thumbnail', ext: 'webp' }),
  };
  return withFileLock(file.id, async () => {
    if (!(await acceptsThumbnail(file))) return null;
    await client.send(
      new PutObjectCommand({
        ...object,
        Body: body,
        ContentType: 'image/webp',
        ACL: file.private ? 'private' : 'public-read',
        CacheControl: 'max-age=31536000',
      }),
    );
    // Last, because whoever reads the key loads the object at once.
    if (await setThumbnailKey({ ...file, thumbnailKey: object.Key })) return object.Key;
    await client.send(new DeleteObjectCommand(object));
    return null;
  });
}

/** `storeThumbnail` for a file just created: one that is no image, or cannot be decoded, is kept without a Thumbnail. */
export async function addThumbnail(file: ThumbnailSource & { contentType: string }, original?: Uint8Array): Promise<string | null> {
  if (!file.contentType.toLowerCase().startsWith('image/')) return null;
  try {
    return await storeThumbnail(file, original);
  } catch (error) {
    log.error('A file stays without a Thumbnail', { fileId: file.id, error });
    return null;
  }
}

async function readOriginal(file: ThumbnailSource): Promise<Uint8Array> {
  const object = await getS3().client.send(new GetObjectCommand(fileLocation(file)));
  if (!object.Body) throw new Error('Empty S3 response body');
  return object.Body.transformToByteArray();
}
