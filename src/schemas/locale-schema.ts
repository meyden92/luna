import { z } from 'zod';
import { LOCALES } from '@/libs/locales';

export const localeSchema = z.enum(LOCALES);

export const updateLocaleSchema = z.object({
  locale: localeSchema,
});

export type UpdateLocaleInput = z.infer<typeof updateLocaleSchema>;
