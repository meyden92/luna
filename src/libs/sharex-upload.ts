import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import sharp from 'sharp';
import { createUploadedFile, findOwnedActiveFolderId, releaseUploadedFile } from '@/db/queries/uploads';
import type { token } from '@/db/schema/auth';
import type { JsonValue } from '@/db/schema/json';
import { queueUploadAnalysis, uploadAssistantAllowed } from '@/libs/assistant/analysis';
import { dispatchFlowTrigger } from '@/libs/flows/run-flow';
import { createLogger } from '@/libs/logger';
import { inspectMetadata } from '@/libs/metadata-scrubber';
import { checkModerationGate, createModerationCase } from '@/libs/moderation/hash-gate';
import { getCdnUrl } from '@/libs/runtime-config';
import { getS3, type ObjectLocation, objectPlacement } from '@/libs/S3Helper';
import { trackWork } from '@/libs/shutdown';
import { StorageQuotaExceededError, storageQuotaExceededPayload } from '@/libs/storage-quota';
import { addThumbnail } from '@/libs/thumbnails';
import { resolveUploadContentType } from '@/libs/upload-content-type';

const log = createLogger('sharex');

/** The Token options that shape a ShareX upload. */
export type SharexUploadSettings = Pick<
  typeof token.$inferSelect,
  'compressImage' | 'convertToJpeg' | 'jpegQuality' | 'folderId' | 'flowId' | 'allowAssistant'
>;

function toJpegFilename(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  const base = lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
  return `${base}.jpg`;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function deleteUploadedObject(object: ObjectLocation): Promise<void> {
  try {
    await getS3().client.send(new DeleteObjectCommand({ ...object }));
  } catch {
    // Best-effort cleanup after a failed upload attempt.
  }
}

/**
 * Stores a ShareX upload for `userId` and answers as the ShareX route does.
 * Callers must have authenticated, rate limited and size checked the request.
 */
export async function storeSharexUpload(userId: string, settings: SharexUploadSettings, file: File): Promise<Response> {
  const nameParts = file.name.split('-');
  const tags = ['sharex-upload', nameParts[0]];

  let uploadBuffer: Uint8Array | Buffer = new Uint8Array(await file.arrayBuffer());
  let uploadFileName = file.name.toString().trim() || 'Untitled';
  let uploadContentType = resolveUploadContentType(file.type || 'application/octet-stream', uploadFileName, uploadBuffer);
  // The link opens the stored object itself, and a browser reads text without a charset as windows-1252.
  if (uploadContentType.startsWith('text/') && !uploadContentType.includes('charset=')) uploadContentType += ';charset=utf-8';

  if (settings.compressImage && uploadContentType.startsWith('image/')) {
    try {
      if (settings.convertToJpeg) {
        uploadBuffer = await sharp(uploadBuffer)
          .rotate()
          .flatten({ background: { r: 255, g: 255, b: 255 } })
          .jpeg({ quality: settings.jpegQuality, mozjpeg: true })
          .toBuffer();
        uploadContentType = 'image/jpeg';
        uploadFileName = toJpegFilename(uploadFileName);
      } else {
        const meta = await sharp(uploadBuffer).metadata();
        const fmt = meta.format?.toLowerCase();
        if (fmt === 'jpeg' || fmt === 'jpg') {
          uploadBuffer = await sharp(uploadBuffer).rotate().jpeg({ quality: settings.jpegQuality, mozjpeg: true }).toBuffer();
        } else if (fmt === 'png') {
          uploadBuffer = await sharp(uploadBuffer).png({ quality: settings.jpegQuality, compressionLevel: 9 }).toBuffer();
        } else if (fmt === 'webp') {
          uploadBuffer = await sharp(uploadBuffer).webp({ quality: settings.jpegQuality }).toBuffer();
        } else if (fmt === 'avif') {
          uploadBuffer = await sharp(uploadBuffer).avif({ quality: settings.jpegQuality }).toBuffer();
        }
      }
    } catch (processingError) {
      log.error('Image processing failed, uploading the original', { error: processingError });
    }
  }

  const scrubReport = await inspectMetadata(Buffer.from(uploadBuffer), uploadContentType);

  const moderationGate = await checkModerationGate(uploadBuffer, uploadContentType);

  let imageDimensions: { width: number; height: number } | null = null;
  if (uploadContentType.startsWith('image/')) {
    try {
      const { width, height } = await sharp(uploadBuffer).metadata();
      if (width && height) imageDimensions = { width, height };
    } catch (metadataError) {
      log.error('Reading the image dimensions failed', { error: metadataError });
    }
  }

  const fileName = `${Date.now()}-${uploadFileName.split(' ').join('_')}`;

  const folderId = settings.folderId ? await findOwnedActiveFolderId(settings.folderId, userId) : null;

  const { inPrivateBucket, ...placement } = objectPlacement(!moderationGate.allowed);
  let dbResult: Awaited<ReturnType<typeof createUploadedFile>>;
  try {
    dbResult = await createUploadedFile(
      {
        ownerId: userId,
        size: uploadBuffer.byteLength,
        url: encodeURIComponent(fileName),
        title: uploadFileName,
        tags: tags.join(','),
        contentType: uploadContentType,
        folderId,
        privateUpload: false,
        quarantined: !moderationGate.allowed,
        inPrivateBucket,
        hashes: moderationGate.hashes,
        scrubReport: scrubReport as unknown as JsonValue,
        dimensions: imageDimensions,
      },
      userId,
    );
  } catch (error) {
    if (error instanceof StorageQuotaExceededError) {
      return json(storageQuotaExceededPayload(error), error.status);
    }
    throw error;
  }

  const key = `${userId}/${fileName}`;
  const upload = new Upload({
    client: getS3().client,
    params: {
      ...placement,
      Key: key,
      Body: uploadBuffer,
      ContentType: uploadContentType,
      CacheControl: 'max-age=31536000',
    },
  });
  try {
    await upload.done();
  } catch (error) {
    await Promise.all([releaseUploadedFile(dbResult.id, userId), deleteUploadedObject({ Bucket: placement.Bucket, Key: key })]);
    const message = error instanceof Error ? error.message : 'Upload failed';
    return json({ error: message, code: 'UPLOAD_FAILED' }, 500);
  }

  if (!moderationGate.allowed) {
    await createModerationCase({
      fileId: dbResult.id,
      gate: moderationGate,
      uploaderId: userId,
      uploadMetadata: { source: 'sharex', fileName: uploadFileName },
    });
    return json({ error: 'Upload rejected by moderation policy', code: 'MODERATION_REJECTED' }, 403);
  }

  await addThumbnail(dbResult, uploadBuffer);

  // ShareX has no way to ask for a private upload.
  const assistantAllowed = await uploadAssistantAllowed({ ownerId: userId, tokenAllows: settings.allowAssistant, privateAtUpload: false });
  void trackWork(
    dispatchFlowTrigger(
      'upload',
      userId,
      [{ fileId: dbResult.id, title: dbResult.title, contentType: dbResult.contentType, tags: dbResult.tags, assistantAllowed }],
      settings.flowId,
    ),
  );
  void trackWork(queueUploadAnalysis({ fileId: dbResult.id, ownerId: userId, contentType: dbResult.contentType, assistantAllowed }));

  const link = `${getCdnUrl()}/${userId}/${dbResult.url}`;
  return new Response(
    JSON.stringify({
      data: {
        link,
        thumbnail: link,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}
