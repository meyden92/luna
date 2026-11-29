import { and, eq, gte, lt, sql } from 'drizzle-orm';
import type { AnalysisReply } from '@/libs/assistant/analyse';
import { applyAnalysis } from '@/libs/assistant/apply-analysis';
import { assistantModel } from '@/libs/assistant/models';
import { callCostUsd, spendMonth } from '@/libs/assistant/spend';
import type { Locale } from '@/libs/locales';
import { type AuditHandle, writeAuditLog } from '../audit';
import { db } from '../client';
import { type AssistantUsageKind, assistantSettings, assistantUsage } from '../schema/assistant';
import { file, fileAnalysis } from '../schema/files';
import { updateOwnedFile } from './files';

/**
 * Query module for the Assistant: its settings row, audited; its usage rows
 * and the Analyses of files, which are not (see UNAUDITED_MODELS).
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
  replaceTitles: boolean;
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

/**
 * Writes an Analysis into its file in one transaction: the title and tags
 * through the audited file update, acting as the owner, and the Analysis row.
 * Whether the title may change follows the admin's choice read in the same
 * transaction. The file row stays locked from reading its title to writing the new one, so
 * an edit by the User in between cannot be overwritten. Returns undefined, and
 * writes nothing, when the file is gone or deleted.
 */
export async function saveFileAnalysis(analysis: {
  fileId: string;
  ownerId: string;
  reply: AnalysisReply;
  language: Locale;
  model: string;
}) {
  const { fileId, ownerId, reply } = analysis;
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ title: file.title, tags: file.tags, originalName: file.originalName, isDeleted: file.isDeleted })
      .from(file)
      .where(and(eq(file.id, fileId), eq(file.ownerId, ownerId)))
      .for('update');
    if (!current || current.isDeleted) return undefined;

    const [previous] = await tx
      .select({ setTitle: fileAnalysis.setTitle, setTags: fileAnalysis.setTags })
      .from(fileAnalysis)
      .where(eq(fileAnalysis.fileId, fileId));
    const settings = await getAssistantSettings(tx);
    if (!settings) throw new Error('Assistant settings missing');
    const applied = applyAnalysis({
      currentTitle: current.title,
      currentTags: current.tags,
      currentOriginalName: current.originalName,
      previous: previous ?? null,
      reply,
      replaceTitles: settings.replaceTitles,
    });

    if (applied.title !== current.title || applied.tags !== (current.tags ?? '') || applied.originalName !== current.originalName) {
      await updateOwnedFile(
        { id: fileId, ownerId, values: { title: applied.title, tags: applied.tags, originalName: applied.originalName } },
        ownerId,
        tx,
      );
    }

    const values = {
      description: reply.description,
      text: reply.text,
      setTitle: applied.setTitle,
      setTags: applied.setTags,
      language: analysis.language,
      model: analysis.model,
    };
    const [row] = await tx
      .insert(fileAnalysis)
      .values({ id: crypto.randomUUID(), fileId, ...values })
      .onConflictDoUpdate({ target: fileAnalysis.fileId, set: { ...values, updatedAt: new Date() } })
      .returning();
    return row;
  });
}
