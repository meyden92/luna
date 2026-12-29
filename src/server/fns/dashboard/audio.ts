import { createServerFn } from '@tanstack/react-start';
import { listOwnedAudioFiles } from '@/db/queries/delivery';
import { fileUrl } from '@/libs/file-urls';
import { userIdFromCtx } from '@/server/middleware/context-helpers';
import { appMiddleware } from '@/server/server-fn';

export const listMyAudioFiles = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .handler(async ({ context }) => {
    const files = await listOwnedAudioFiles(userIdFromCtx(context));

    return files.filter((file) => !file.url.includes('tts')).map((file) => ({ id: file.id, title: file.title, url: fileUrl(file) }));
  });
