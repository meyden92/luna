import { z } from 'zod';
import { ASSISTANT_MODEL_IDS } from '@/libs/assistant/models';

/** The Spending cap is an amount or an explicit "none"; the admin must pick one, so there is no default. */
export const assistantSettingsSchema = z.object({
  model: z.enum(ASSISTANT_MODEL_IDS),
  spendingCapUsd: z.number().positive().max(1_000_000).multipleOf(0.01).nullable(),
  replaceTitles: z.boolean(),
});
