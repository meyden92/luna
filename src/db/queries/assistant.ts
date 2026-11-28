import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { assistantModel } from '@/libs/assistant/models';
import { callCostUsd, spendMonth } from '@/libs/assistant/spend';
import { type AuditHandle, writeAuditLog } from '../audit';
import { db } from '../client';
import { type AssistantUsageKind, assistantSettings, assistantUsage } from '../schema/assistant';

/**
 * Query module for the Assistant: its settings row, audited, and its usage
 * rows, which are not (see UNAUDITED_MODELS).
 */

export type AssistantSettings = typeof assistantSettings.$inferSelect;

const SETTINGS_ID = 'default';

/** The admin's choice, or undefined while none has been made. */
export async function getAssistantSettings(handle: AuditHandle = db): Promise<AssistantSettings | undefined> {
  const [row] = await handle.select().from(assistantSettings).where(eq(assistantSettings.id, SETTINGS_ID));
  return row;
}

interface SettingsValues {
  model: string;
  /** Null means "No cap". */
  spendingCapUsd: number | null;
}

export async function updateAssistantSettings(values: SettingsValues, userId: string | null, handle: AuditHandle = db) {
  const before = await getAssistantSettings(handle);
  if (!before) {
    const [created] = await handle
      .insert(assistantSettings)
      .values({ id: SETTINGS_ID, ...values })
      .returning();
    if (!created) throw new Error('Failed to create Assistant settings');
    await writeAuditLog(handle, { model: 'AssistantSettings', action: 'create', after: created, userId });
    return created;
  }
  const [after] = await handle
    .update(assistantSettings)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(assistantSettings.id, SETTINGS_ID))
    .returning();
  if (after) await writeAuditLog(handle, { model: 'AssistantSettings', action: 'update', before, after, userId });
  return after;
}

/** Books one call, priced from its token counts. */
export async function recordAssistantUsage(
  usage: { kind: AssistantUsageKind; userId: string | null; model: string; inputTokens: number; outputTokens: number },
  handle: AuditHandle = db,
) {
  const model = assistantModel(usage.model);
  if (!model) throw new Error(`Unknown Assistant model ${usage.model}`);
  const [row] = await handle
    .insert(assistantUsage)
    .values({
      id: crypto.randomUUID(),
      ...usage,
      costUsd: callCostUsd(model, usage.inputTokens, usage.outputTokens),
    })
    .returning();
  return row;
}

/** What the Assistant cost in the UTC calendar month `now` falls in. */
export async function assistantSpendUsd(handle: AuditHandle = db, now: Date = new Date()): Promise<number> {
  const { from, to } = spendMonth(now);
  const [row] = await handle
    .select({ spentUsd: sql<number>`coalesce(sum(${assistantUsage.costUsd}), 0)`.mapWith(Number) })
    .from(assistantUsage)
    .where(and(gte(assistantUsage.createdAt, from), lt(assistantUsage.createdAt, to)));
  return row?.spentUsd ?? 0;
}
