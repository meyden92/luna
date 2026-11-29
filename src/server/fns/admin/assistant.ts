import { createServerFn } from '@tanstack/react-start';
import { assistantSpendUsd, getAssistantSettings, updateAssistantSettings } from '@/db/queries/assistant';
import { getConfig } from '@/libs/vault/vault';
import { assistantSettingsSchema } from '@/schemas/assistant-schema';
import { userIdFromCtx as adminIdFromCtx } from '@/server/middleware/context-helpers';
import { appMiddleware } from '@/server/server-fn';

/**
 * The Assistant's setup. Not gated on the Assistant being enabled: this is
 * where an admin switches it on.
 */

export const getAssistantSettingsForAdmin = createServerFn({ method: 'GET' })
  .middleware(appMiddleware({ auth: 'admin' }))
  .handler(async () => {
    const settings = await getAssistantSettings();
    return {
      hasKey: Boolean(getConfig('ANTHROPIC_API_KEY')),
      /** Null until an admin has chosen, which is not the same as "No cap". */
      saved: settings ? { model: settings.model, spendingCapUsd: settings.spendingCapUsd, replaceTitles: settings.replaceTitles } : null,
      spentUsd: await assistantSpendUsd(),
    };
  });

export const saveAssistantSettings = createServerFn({ method: 'POST' })
  .middleware(appMiddleware({ auth: 'admin' }))
  .validator(assistantSettingsSchema)
  .handler(async ({ data, context }) => {
    await updateAssistantSettings(data, adminIdFromCtx(context));
    return data;
  });
