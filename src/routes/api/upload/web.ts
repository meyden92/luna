import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createFileRoute } from '@tanstack/react-router';
import { MAX_WEB_UPLOAD_BYTES } from '@/components/uploader/upload-transport';
import { getOwnedFolder } from '@/db/queries/folders';
import { createUploadedFile, releaseUploadedFile } from '@/db/queries/uploads';
import type { JsonValue } from '@/db/schema/json';
import { checkScopedRateLimit, retryAfterSeconds } from '@/libs/api/rate-limit';
import { queueUploadAnalysis, uploadAssistantAllowed } from '@/libs/assistant/analysis';
import { dispatchFlowTrigger } from '@/libs/flows/run-flow';
import { inspectMetadata } from '@/libs/metadata-scrubber';
import { GLB_CONTENT_TYPE } from '@/libs/model-3d';
import { checkModerationGate, createModerationCase } from '@/libs/moderation/hash-gate';
import { requireAuthenticatedUser } from '@/libs/rbac/guards';
import { getS3, type ObjectLocation, objectPlacement } from '@/libs/S3Helper';
import { trackWork } from '@/libs/shutdown';
import { StorageQuotaExceededError, storageQuotaExceededPayload } from '@/libs/storage-quota';
import { addThumbnail } from '@/libs/thumbnails';
import { resolveUploadContentType } from '@/libs/upload-content-type';
import { sanitizeUploadFilename } from '@/libs/upload-filename';

const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function isAllowedUploadContentType(contentType: string): boolean {
  return (
    contentType.startsWith('image/') ||
    contentType.startsWith('video/') ||
    contentType.startsWith('audio/') ||
    contentType.startsWith('text/') ||
    contentType.startsWith('application/vnd.') ||
    [
      'application/gzip',
      'application/json',
      'application/octet-stream',
      'application/pdf',
      'application/x-7z-compressed',
      'application/x-rar-compressed',
      'application/x-tar',
      'application/x-zip-compressed',
      'application/xml',
      'application/zip',
      GLB_CONTENT_TYPE,
    ].includes(contentType)
  );
}

/** The bare media type: a part may be declared as `application/json;charset=utf-8`, which the allowlist would not match. */
function normalizeUploadContentType(contentType: string | null | undefined): string {
  const normalized = contentType?.split(';')[0]?.trim().toLowerCase();
  return normalized || 'application/octet-stream';
}

function parsePositiveInteger(value: FormDataEntryValue | null): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

async function deleteUploadedObject(object: ObjectLocation): Promise<void> {
  try {
    await getS3().client.send(new DeleteObjectCommand({ ...object }));
  } catch {
    // Best-effort cleanup. The upload error should remain the surfaced failure.
  }
}

async function handle(request: Request): Promise<Response> {
  let userId: string;
  try {
    const user = await requireAuthenticatedUser(request.headers);
    userId = user.id;
  } catch {
    return json({ error: 'Authentication required', code: 'UNAUTHORIZED' }, 401);
  }

  const rl = checkScopedRateLimit('uploadWeb', userId);
  if (!rl.allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests', code: 'RATE_LIMITED' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': retryAfterSeconds(rl.retryAfterMs) },
    });
  }

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > MAX_WEB_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES) {
    return json({ error: 'File too large', code: 'PAYLOAD_TOO_LARGE' }, 413);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return json({ error: 'Invalid form data', code: 'VALIDATION_FAILED' }, 400);
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return json({ error: 'Missing file', code: 'VALIDATION_FAILED' }, 400);
  }

  const fileName = sanitizeUploadFilename(formData.get('filename')?.toString() || file.name);
  const declaredContentType = normalizeUploadContentType(file.type);
  if (file.size <= 0) {
    return json({ error: 'File is empty', code: 'VALIDATION_FAILED' }, 400);
  }
  if (file.size > MAX_WEB_UPLOAD_BYTES) {
    return json({ error: 'File too large', code: 'PAYLOAD_TOO_LARGE' }, 413);
  }
  if (!isAllowedUploadContentType(declaredContentType)) {
    return json({ error: `Unsupported file type: ${declaredContentType}`, code: 'UNSUPPORTED_FILE_TYPE' }, 415);
  }

  const uploadBuffer = Buffer.from(await file.arrayBuffer());
  const contentType = resolveUploadContentType(declaredContentType, fileName, uploadBuffer);
  const scrubReport = await inspectMetadata(uploadBuffer, contentType);
  const moderationGate = await checkModerationGate(uploadBuffer, contentType);
  const storedFileName = `${randomUUID()}-${fileName}`;
  const key = `${userId}/${storedFileName}`;
  const width = parsePositiveInteger(formData.get('width'));
  const height = parsePositiveInteger(formData.get('height'));

  /*
   * The folder and the visibility the upload asked for. Applied on the way in
   * rather than patched afterwards: a file the owner marked "Only me" must never
   * exist as a public object, not even for the round trip it would take to
   * correct it. Moderation can still override the choice towards private.
   */
  const requestedPrivate = formData.get('private')?.toString() === 'true';
  const requestedFolderId = formData.get('folderId')?.toString() || null;
  const requestedFolder = requestedFolderId ? await getOwnedFolder(requestedFolderId, userId) : null;
  if (requestedFolderId && !requestedFolder) {
    return json({ error: 'Unknown folder', code: 'VALIDATION_FAILED' }, 400);
  }

  const { inPrivateBucket, ...placement } = objectPlacement(requestedPrivate || !moderationGate.allowed);
  let dbResult: Awaited<ReturnType<typeof createUploadedFile>>;
  try {
    dbResult = await createUploadedFile(
      {
        ownerId: userId,
        size: uploadBuffer.byteLength,
        url: encodeURIComponent(storedFileName),
        title: fileName,
        tags: 'web-upload',
        contentType,
        folderId: requestedFolderId,
        privateUpload: requestedPrivate,
        quarantined: !moderationGate.allowed,
        inPrivateBucket,
        hashes: moderationGate.hashes,
        scrubReport: scrubReport as unknown as JsonValue,
        dimensions: width && height ? { width, height } : null,
      },
      userId,
    );
  } catch (error) {
    if (error instanceof StorageQuotaExceededError) {
      return json(storageQuotaExceededPayload(error), error.status);
    }
    throw error;
  }

  try {
    await new Upload({
      client: getS3().client,
      params: {
        ...placement,
        Key: key,
        Body: uploadBuffer,
        ContentType: contentType,
        CacheControl: 'max-age=31536000',
      },
    }).done();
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
      uploadMetadata: { source: 'web', fileName },
    });
    return json({ error: 'Upload rejected by moderation policy', code: 'MODERATION_REJECTED' }, 403);
  }

  const thumbnailKey = await addThumbnail(dbResult, uploadBuffer);

  const assistantAllowed = await uploadAssistantAllowed({ ownerId: userId, tokenAllows: true, privateAtUpload: requestedPrivate });
  void trackWork(
    dispatchFlowTrigger('upload', userId, [
      { fileId: dbResult.id, title: dbResult.title, contentType: dbResult.contentType, tags: dbResult.tags, assistantAllowed },
    ]),
  );
  void trackWork(queueUploadAnalysis({ fileId: dbResult.id, ownerId: userId, contentType: dbResult.contentType, assistantAllowed }));

  return json({
    success: true,
    file: {
      id: dbResult.id,
      title: dbResult.title,
      createdAt: dbResult.createdAt,
      ownerId: dbResult.ownerId,
      folderId: dbResult.folderId,
      tags: dbResult.tags,
      url: dbResult.url,
      private: dbResult.private,
      thumbnailKey,
      isDeleted: dbResult.isDeleted,
      size: dbResult.size,
      contentType: dbResult.contentType,
      metadata: dbResult.metadata ? { width: dbResult.metadata.width, height: dbResult.metadata.height, duration: null } : null,
      // The gallery cache reads the folder's name off the file, so send it back.
      folder: requestedFolder ? { id: requestedFolder.id, name: requestedFolder.name, color: requestedFolder.color } : null,
    },
  });
}

export const Route = createFileRoute('/api/upload/web')({
  server: { handlers: { POST: ({ request }) => trackWork(handle(request)) } },
});
