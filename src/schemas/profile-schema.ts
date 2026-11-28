import { z } from 'zod';
import { localeSchema } from './locale-schema';

/** An omitted field is left as it is, so each settings panel sends only its own. */
export const updateProfileSchema = z.object({
  receiveEmails: z.boolean().optional(),
  isProfilePublic: z.boolean().optional(),
  bio: z.string().max(100).optional(),
  description: z.string().max(1000).optional(),
  assistantEnabled: z.boolean().optional(),
  assistantLanguage: localeSchema.optional(),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
