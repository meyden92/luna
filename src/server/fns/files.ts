import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  countGallery,
  type GalleryFilters,
  getOwnedFile,
  listGallery,
  listOwnedActiveFiles,
  moveFilesToFolder,
  softDeleteFiles,
  updateOwnedFile,
} from '@/db/queries/files';
import { getOwnedFolder } from '@/db/queries/folders';
import { getPlatformSettings } from '@/db/queries/platform-settings';
import { queueExplicitAnalyses } from '@/libs/assistant/analysis';
import { FILE_KINDS } from '@/libs/file-kinds';
import { isModel3d } from '@/libs/model-3d';
import { getCdnUrl } from '@/libs/runtime-config';
import {
  analyseFilesSchema,
  deleteFilesSchema,
  editFileSchema,
  moveFilesToFolderSchema,
  restoreOriginalNameSchema,
} from '@/schemas/file-schema';
import { userIdFromCtx } from '@/server/middleware/context-helpers';
import { appMiddleware } from '@/server/server-fn';

export const deleteFiles = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(deleteFilesSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    const fileIds = Array.isArray(data.fileIds) ? data.fileIds : [data.fileIds];

    const { withdrawObjects } = await import('@/libs/deleted-file-access');
    await withdrawObjects(await listOwnedActiveFiles(fileIds, userId));
    const files = await softDeleteFiles(fileIds, userId, userId);
    if (files.length === 0) throw new Error('No authorized files found for deletion');
    return files;
  });

export const moveFiles = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(moveFilesToFolderSchema)
  .handler(async ({ data, context }) => {
    const userId = userIdFromCtx(context);
    if (data.folderId) {
      const folder = await getOwnedFolder(data.folderId, userId);
      if (!folder) throw new Error('Folder not found or unauthorized');
    }

    const result = await moveFilesToFolder({ ids: data.fileIds, ownerId: userId, folderId: data.folderId }, userId);
    if (result.updated === 0) throw new Error('No authorized files found');
    return result;
  });

const setFilePrivacySchema = z.object({ fileId: z.string(), isPrivate: z.boolean() });

/**
 * Change only whether a link works for anyone, from the card menu, the Preview
 * switch, or an upload that asked for "Only me".
 */
export const setFilePrivacy = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(setFilePrivacySchema)
  .handler(async ({ data, context }): Promise<{ id: string; isPrivate: boolean }> => {
    const userId = userIdFromCtx(context);
    const fileInfo = await getOwnedFile(data.fileId, userId);
    if (!fileInfo || fileInfo.isDeleted) throw new Error('Not authorized to update this file');

    const { changeFilePrivacy } = await import('@/libs/file-privacy');
    await changeFilePrivacy(fileInfo, data.isPrivate, userId);
    return { id: fileInfo.id, isPrivate: data.isPrivate };
  });

/** What a browser may send as the picture of a 3D model, which `toBlob` makes a PNG where it cannot encode WebP. */
const MAX_MODEL_PICTURE_BYTES = 5 * 1024 * 1024;
/** A viewer filling an 8K display; a flat picture of far more pixels fits into the bytes and takes long to decode. */
const MAX_MODEL_PICTURE_PIXELS = 7680 * 4320;

function readModelPicture(data: unknown): { fileId: string; image: File } {
  if (!(data instanceof FormData)) throw new Error('Expected FormData');
  const fileId = data.get('fileId');
  const image: unknown = data.get('image');
  if (typeof fileId !== 'string' || !fileId || !(image instanceof File)) throw new Error('Expected a file id and a picture');
  if (image.size > MAX_MODEL_PICTURE_BYTES) throw new Error('The picture is too large');
  return { fileId, image };
}

/**
 * Stores the picture the owner's browser took of a 3D model as its Thumbnail.
 * The body is FormData: `fileId`, and the picture as `image`. A 3D model that
 * has a Thumbnail keeps it. `thumbnailKey` is null when the file was deleted or
 * its privacy changed meanwhile.
 */
export const setModelThumbnail = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator((data: FormData) => readModelPicture(data))
  .handler(async ({ data, context }): Promise<{ id: string; thumbnailKey: string | null }> => {
    const file = await getOwnedFile(data.fileId, userIdFromCtx(context));
    if (!file || file.isDeleted || file.moderationStatus === 'quarantined' || !isModel3d(file.contentType)) {
      throw new Error('Not authorized to set the Thumbnail of this file');
    }
    if (file.thumbnailKey) return { id: file.id, thumbnailKey: file.thumbnailKey };

    const { checkModerationGate } = await import('@/libs/moderation/hash-gate');
    const { storeThumbnail } = await import('@/libs/thumbnails');
    const { default: sharp } = await import('sharp');
    const picture = new Uint8Array(await data.image.arrayBuffer());
    const { format, width, height } = await sharp(picture).metadata();
    if (format !== 'webp' && format !== 'png') throw new Error('The picture is neither WebP nor PNG');
    if (width * height > MAX_MODEL_PICTURE_PIXELS) throw new Error('The picture has too many pixels');
    // Not the type the client declares: anything but an image type would skip the perceptual hash.
    const gate = await checkModerationGate(picture, 'image/webp');
    if (!gate.allowed) throw new Error('Thumbnail rejected by moderation policy');
    return { id: file.id, thumbnailKey: await storeThumbnail(file, picture) };
  });

/**
 * Rename or retag a file from the Preview. Each field is sent on its own, so a
 * rename cannot put back tags another tab has just changed, and the reverse.
 */
export const updateFile = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(editFileSchema)
  .handler(async ({ data, context }): Promise<{ id: string; title: string; tags: string }> => {
    const userId = userIdFromCtx(context);
    const result = await updateOwnedFile(
      {
        id: data.id,
        ownerId: userId,
        values: { title: data.title, tags: data.tags?.join(',') },
      },
      userId,
    );
    if (!result) throw new Error('Not authorized to update this file');
    return { id: result.id, title: result.title ?? '', tags: result.tags ?? '' };
  });

/**
 * Takes back the title the file arrived with, which an Analysis replaced, and
 * forgets it. The title then differs from what the Analysis set, so a later
 * Analysis leaves it alone.
 */
export const restoreOriginalName = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(restoreOriginalNameSchema)
  .handler(async ({ data, context }): Promise<{ id: string; title: string }> => {
    const userId = userIdFromCtx(context);
    const current = await getOwnedFile(data.id, userId);
    if (!current?.originalName) throw new Error('This file has no original name to restore');
    const result = await updateOwnedFile(
      { id: data.id, ownerId: userId, values: { title: current.originalName, originalName: null } },
      userId,
    );
    if (!result) throw new Error('Not authorized to update this file');
    return { id: result.id, title: result.title };
  });

/** Analyses the User's own images on request; the answer says how many were queued, were not images, or are held by moderation. */
export const analyseFiles = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(analyseFilesSchema)
  .handler(async ({ data, context }) => queueExplicitAnalyses(userIdFromCtx(context), data.ids));

// Accepts the client-side GalleryFilters shape directly (plus paging) so the
// filter semantics live in one place — here.
const galleryQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  search: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  fileType: z.enum(FILE_KINDS).optional(),
  fileTypeOperator: z.enum(['is', 'is not']).optional(),
  folderId: z.string().nullish(),
  privacy: z.enum(['public', 'private']).optional(),
  analysis: z.literal('missing').optional(),
  tags: z.array(z.string()).optional(),
  tagsOperator: z.enum(['is', 'is not', 'one of', 'none of']).optional(),
  excludeFoldered: z.boolean().optional(),
  sortBy: z.enum(['createdAt', 'updatedAt', 'name', 'size']).optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export const getGallery = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(galleryQuerySchema)
  .handler(async ({ data, context }) => listGallery(userIdFromCtx(context), data as GalleryFilters));

/**
 * How many files the current scope and filters match. Separate from getGallery
 * because the page head needs the whole total while the grid is still paging
 * through it — counting the loaded pages instead is what produced "30+".
 */
export const getGalleryCount = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(galleryQuerySchema)
  .handler(async ({ data, context }) => countGallery(userIdFromCtx(context), data as GalleryFilters));

const downloadSchema = z.object({ url: z.string().min(1) });

function getAllowedDownloadHosts(): Set<string> {
  const hosts = new Set<string>();
  const cdn = getCdnUrl();
  if (cdn) {
    try {
      hosts.add(new URL(cdn).hostname);
    } catch {
      /* ignore */
    }
  }
  return hosts;
}

export const downloadProxy = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .validator(downloadSchema)
  .handler(async ({ data }) => {
    let target: URL;
    try {
      target = new URL(data.url);
    } catch {
      throw new Error('Invalid URL');
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error('Invalid URL protocol');

    const allowed = getAllowedDownloadHosts();
    if (!allowed.has(target.hostname)) throw new Error('Download target not allowed');

    const response = await fetch(target.toString());
    if (!response.ok) throw new Error(`Failed to fetch: ${response.status}`);

    const maxBytes = (await getPlatformSettings()).downloadProxyMaxMib * 1024 * 1024;
    const cl = Number(response.headers.get('content-length') ?? '0');
    if (cl > maxBytes) throw new Error('File too large');

    const blob = await response.blob();
    if (blob.size > maxBytes) throw new Error('File too large');

    return new Response(blob, {
      headers: { 'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream' },
    });
  });
