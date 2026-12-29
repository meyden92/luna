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

    // Storage first, so a failure there cannot leave the database claiming a
    // privacy the object does not actually have.
    if (fileInfo.private !== data.isPrivate) {
      const { fileS3Key, setObjectPrivacy } = await import('@/libs/S3Helper');
      await setObjectPrivacy(fileS3Key(fileInfo.ownerId, fileInfo.url), data.isPrivate);
    }

    const result = await updateOwnedFile({ id: data.fileId, ownerId: userId, values: { private: data.isPrivate } }, userId);
    if (!result) throw new Error('Not authorized to update this file');
    return { id: result.id, isPrivate: result.private };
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
  fileType: z.enum(['image', 'video', 'audio', 'file']).optional(),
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
