import { createServerFn } from '@tanstack/react-start';
import {
  hardDeleteFiles,
  listDeletedFilesWithOwner,
  listSoftDeletedFiles,
  restoreDeletedFiles as queryRestoreDeletedFiles,
} from '@/db/queries/admin';
import { republishObjects } from '@/libs/deleted-file-access';
import { deleteFileObjects } from '@/libs/file-storage';
import { permanentlyDeleteFilesSchema, restoreFilesSchema } from '@/schemas/admin/deleted-files-schema';
import { userIdFromCtx as adminIdFromCtx } from '@/server/middleware/context-helpers';
import { appMiddleware } from '@/server/server-fn';

export const listDeletedFiles = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'admin' }))
  .handler(async () => {
    return listDeletedFilesWithOwner();
  });

export const restoreDeletedFiles = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'admin' }))
  .validator(restoreFilesSchema)
  .handler(async ({ data, context }) => {
    await republishObjects(await listSoftDeletedFiles(data.fileIds));
    const restored = await queryRestoreDeletedFiles(data.fileIds, adminIdFromCtx(context));
    if (restored.length === 0) throw new Error('No soft-deleted files found with the provided IDs');

    return { restoredCount: restored.length, fileIds: restored.map((f) => f.id) };
  });

export const permanentlyDeleteFiles = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'admin' }))
  .validator(permanentlyDeleteFilesSchema)
  .handler(async ({ data, context }) => {
    const filesToDelete = await listSoftDeletedFiles(data.fileIds);
    if (filesToDelete.length === 0) throw new Error('No soft-deleted files found with the provided IDs');

    // A file storage kept an object of keeps its row too, so the deletion can be retried.
    const kept = await deleteFileObjects(filesToDelete);
    const deletableIds = filesToDelete.filter((file) => !kept.has(file.id)).map((file) => file.id);
    const deletedCount = await hardDeleteFiles(deletableIds, adminIdFromCtx(context));
    return {
      deletedCount,
      s3DeletedCount: deletableIds.length,
      errors: [...kept.values()].map((reason) => `Storage error for ${reason}`),
      fileIds: deletableIds,
    };
  });
