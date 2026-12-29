import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createServerFn } from '@tanstack/react-start';
import { createGeneratedFile, getOwnedImageFile } from '@/db/queries/files';
import { fileUrl } from '@/libs/file-urls';
import { createLogger } from '@/libs/logger';
import { fileLocation, getPrivateSignedUrl, getS3, type ObjectLocation, objectPlacement } from '@/libs/S3Helper';
import { addThumbnail } from '@/libs/thumbnails';
import { type BeautifierSourceFile, beautifierSourceFileQuerySchema, saveBeautifiedImageSchema } from '@/schemas/beautifier-schema';
import { userIdFromCtx } from '@/server/middleware/context-helpers';
import { appMiddleware } from '@/server/server-fn';

const log = createLogger('beautifier');

export type BeautifierSourceFileResult = { status: 'ok'; file: BeautifierSourceFile } | { status: 'not-found' } | { status: 'not-image' };

export const getBeautifierSourceFile = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(beautifierSourceFileQuerySchema)
  .handler(async ({ data, context }): Promise<BeautifierSourceFileResult> => {
    const userId = userIdFromCtx(context);
    const file = await getOwnedImageFile(data.fileId, userId);

    if (!file) return { status: 'not-found' };
    if (!file.contentType.startsWith('image/')) return { status: 'not-image' };

    const cdnUrl = file.private ? await getPrivateSignedUrl(fileLocation(file)) : fileUrl(file);

    return {
      status: 'ok',
      file: {
        id: file.id,
        title: file.title,
        contentType: file.contentType,
        size: file.size,
        createdAt: file.createdAt.toISOString(),
        cdnUrl,
        downloadUrl: `/api/download?id=${encodeURIComponent(file.id)}`,
        width: file.metadata?.width ?? null,
        height: file.metadata?.height ?? null,
        private: file.private,
      },
    };
  });

function beautifiedFilename(sourceFileId: string): string {
  return `beautified-${sourceFileId.slice(0, 8)}-${Date.now()}.png`;
}

async function deleteUploadedObject(object: ObjectLocation): Promise<void> {
  try {
    await getS3().client.send(new DeleteObjectCommand({ ...object }));
  } catch (error) {
    log.error('Deleting an upload after a database error failed', { key: object.Key, error });
  }
}

export const saveBeautifiedImage = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(saveBeautifiedImageSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    const source = await getOwnedImageFile(data.sourceFileId, userId);

    if (!source) throw new Error('Source file not found');
    if (!source.contentType.startsWith('image/')) throw new Error('Source file is not an image');

    const base64 = data.imageDataUrl.replace(/^data:image\/png;base64,/, '');
    const buffer = Buffer.from(base64, 'base64');
    const filename = beautifiedFilename(source.id);
    const key = `${userId}/${filename}`;

    const { inPrivateBucket, ...placement } = objectPlacement(source.private);
    await new Upload({
      client: getS3().client,
      params: {
        ...placement,
        Key: key,
        Body: buffer,
        ContentType: 'image/png',
        CacheControl: 'max-age=31536000',
      },
    }).done();

    let createdFile: Awaited<ReturnType<typeof createGeneratedFile>>;
    try {
      // Quota admission and the insert it guards stay in one transaction, opened
      // only after the upload so nothing waits on S3 while holding a row lock.
      createdFile = await createGeneratedFile(
        {
          ownerId: userId,
          folderId: source.folderId,
          size: buffer.byteLength,
          url: encodeURIComponent(filename),
          private: source.private,
          inPrivateBucket,
          tags: 'beautified',
          title: data.title ?? `${source.title || 'Image'} beautified.png`,
          contentType: 'image/png',
          dimensions: { width: data.config.width, height: data.config.height, description: `Beautified from ${source.id}` },
        },
        userId,
      );
    } catch (error) {
      await deleteUploadedObject({ Bucket: placement.Bucket, Key: key });
      throw error;
    }

    await addThumbnail(createdFile, buffer);
    return { file: { id: createdFile.id, url: fileUrl(createdFile), title: createdFile.title } };
  });
