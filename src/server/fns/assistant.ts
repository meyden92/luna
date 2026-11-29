import { createServerFn } from '@tanstack/react-start';
import { isAssistantEnabled } from '@/libs/assistant/config';
import { appMiddleware } from '@/server/server-fn';

/** Whether this instance runs the Assistant, for the screens that show or hide it. */
export const getAssistantStatus = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'user' }))
  .handler(async () => ({ enabled: await isAssistantEnabled() }));
