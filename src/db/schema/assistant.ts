import { boolean, index, integer, numeric, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from './auth';

/**
 * The Assistant: the admin's model, Spending cap and title choice, and what each call to
 * the vendor cost. Costs are USD in `numeric`, read as numbers.
 */

/**
 * A single row, created on first write (see `src/db/queries/assistant.ts`).
 * No row means no choice has been made yet; a row with a null cap means the
 * admin chose "No cap".
 */
export const assistantSettings = pgTable('assistant_settings', {
  id: text('id').primaryKey(),
  model: text('model').notNull(),
  spendingCapUsd: numeric('spending_cap_usd', { precision: 12, scale: 2, mode: 'number' }),
  /** Whether an Analysis may replace a meaningless title; off, it never touches titles. */
  replaceTitles: boolean('replace_titles').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const ASSISTANT_USAGE_KINDS = ['analysis', 'question', 'sentence'] as const;
export type AssistantUsageKind = (typeof ASSISTANT_USAGE_KINDS)[number];

/** One call to the vendor. Kept when its User is deleted, as the spend stays spent. */
export const assistantUsage = pgTable(
  'assistant_usage',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ASSISTANT_USAGE_KINDS }).notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null', onUpdate: 'cascade' }),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('assistant_usage_createdAt_idx').on(t.createdAt)],
);
