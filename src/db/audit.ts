import { getRequestHeaders } from '@tanstack/react-start/server';
import { DiffEngine } from '@/libs/audit/diff-engine';
import { MetadataCollector } from '@/libs/audit/metadata-collector';
import { Summarizer } from '@/libs/audit/summarizer';
import { createLogger } from '@/libs/logger';
import type { Db, Tx } from './client';
import { auditLog } from './schema/admin';
import type { JsonValue } from './schema/json';

const log = createLogger('audit');

/**
 * Explicit audited writes (issue #13).
 *
 * Drizzle has no query-interception layer, so `Prisma.defineExtension` has no
 * equivalent and auditing becomes explicit. This is not a new mechanism: it
 * generalises `writeCreateAuditLog`, which already audited five transaction
 * sites in production precisely because implicit interception could not reach
 * them. `DiffEngine`, `MetadataCollector` and `Summarizer` are unchanged.
 *
 * Audit calls belong INSIDE the query module's write function, never at the
 * call site — that is what makes them impossible to forget.
 */

/**
 * The 21 models that record deliberate user or admin action. Session
 * churn, derived artifacts, analytics and execution records are deliberately
 * absent; the implicit extension covered everything, so an over-eager port is
 * as wrong as a missing one.
 *
 * Names match Prisma's model names because they are what `audit_log.model`
 * already holds and what the admin audit UI filters on.
 */
export const AUDITED_MODELS = [
  // Content
  'File',
  'Folder',
  'Snippet',
  // Sharing
  'FormShare',
  'FormShareField',
  // Automation definitions
  'Flow',
  'Task',
  // User data
  'NicotineEntry',
  // Account and credentials
  'User',
  'Token',
  // Administration
  'RbacGroup',
  'UserGroupAssignment',
  'DenylistEntry',
  'ModerationCase',
  'SourceSession',
  'SyncExcludedPath',
  'PlatformSettings',
  'VaultEntry',
  // Studio configuration
  'StudioCategory',
  'StudioModel',
  'StudioTemplate',
  'StudioSettings',
  'StudioBudgetOverride',
  // Assistant
  'AssistantSettings',
] as const;

export type AuditedModel = (typeof AUDITED_MODELS)[number];

/**
 * The 14 models that are deliberately not audited, with the reason. Kept
 * alongside the audited set so #45 can assert both directions: that every
 * audited model produces rows, and that these produce none.
 */
export const UNAUDITED_MODELS: Record<string, string> = {
  Session: 'session and auth churn',
  Account: 'session and auth churn',
  Verification: 'session and auth churn',
  FileRendition: 'derived artifact',
  FileMetadata: 'derived artifact',
  OCRResult: 'derived artifact',
  EgressRollup: 'analytics',
  FlowRun: 'execution record, not intent',
  TaskExecution: 'execution record, not intent',
  AuditLog: 'self',
  Generation: 'private to the User; admins must not read prompts through the audit log',
  GenerationOutput: 'private to the User; admins must not read Outputs through the audit log',
  AssistantUsage: 'a per-call execution record, not intent',
  FileAnalysis: 'derived by the Assistant; the title and tags it writes are audited as the File update',
};

/**
 * Fields stripped from every audit snapshot, per model.
 *
 * Field-level redaction is mandatory, not optional (#13). `Token` stays audited
 * because creating and revoking an API key is exactly the kind of deliberate act
 * worth recording, but the secret must never reach an audit row — the Prisma
 * implementation had no redaction at all and wrote credentials in cleartext,
 * raised as #27.
 */
const REDACTED_FIELDS: Partial<Record<AuditedModel, string[]>> = {
  Token: ['keyHash'],
  // A Source session's cookies: setting or clearing one is recorded, its value never is.
  SourceSession: ['encryptedValue'],
  // A Vault entry: which one changed and when is recorded, its value never is.
  VaultEntry: ['ciphertext'],
};

export type AuditAction = 'create' | 'update' | 'delete';

/** A row snapshot. Every audited model has a string `id`. */
type AuditRecord = { id: string } & Record<string, unknown>;

/**
 * Accepts the top-level handle or a transaction handle. Both expose
 * `.transaction()`, which is what the savepoint below relies on.
 */
export type AuditHandle = Db | Tx;

/** Deep-clones through JSON so jsonb receives plain data, minus redacted fields. */
function snapshot(model: AuditedModel, record: AuditRecord | null): JsonValue {
  if (!record) return null;
  const redacted = REDACTED_FIELDS[model];
  const source = redacted ? Object.fromEntries(Object.entries(record).filter(([key]) => !redacted.includes(key))) : record;
  return JSON.parse(JSON.stringify(source)) as JsonValue;
}

async function currentUserId(): Promise<string | null> {
  try {
    const { auth } = await import('@/libs/auth/auth');
    const session = await auth.api.getSession({ headers: getRequestHeaders() });
    return session?.user?.id ?? null;
  } catch {
    // No request context (a scheduled task, a script). Not an error.
    return null;
  }
}

/**
 * Writes one audit row for a change already made on `handle`.
 *
 * The write happens on a SAVEPOINT. That is what lets both requirements hold at
 * once, which they otherwise cannot: the audit row is written inside the same
 * transaction as the business write, and yet a failing audit write can never
 * roll back or corrupt that business write. Without the savepoint, a failed
 * INSERT poisons the surrounding Postgres transaction and catching the error
 * would not save it.
 *
 * `userId` defaults to the caller resolved from the request, so scheduled tasks
 * and scripts audit as `null` rather than misattributing.
 */
export async function writeAuditLog(
  handle: AuditHandle,
  {
    model,
    action,
    before = null,
    after = null,
    userId,
    changeSet,
  }: {
    model: AuditedModel;
    action: AuditAction;
    before?: AuditRecord | null;
    after?: AuditRecord | null;
    userId?: string | null;
    /** Groups several rows changed together under one id; generated if absent. */
    changeSet?: string;
  },
): Promise<void> {
  try {
    const metadata = await MetadataCollector.collectFromRequest();
    const actor = userId === undefined ? await currentUserId() : userId;
    const row = auditRow(model, action, before, after, {
      actor,
      metadata,
      changeSet: changeSet ?? MetadataCollector.generateChangeSetId(),
    });
    await handle.transaction(async (savepoint) => {
      await savepoint.insert(auditLog).values(row);
    });
  } catch (error) {
    // The invariant, carried over verbatim from the Prisma implementation: an
    // audit failure must never corrupt, alter or roll back the business write.
    // That covers the whole body, not just the insert -- a bug in diffing or
    // metadata collection would otherwise take the business write down with it.
    // Loud on the way out, because a silently missing audit row is its own bug.
    log.error('Recording a change failed', { action, model, error });
  }
}

/** One `audit_log` row; the request-wide parts are resolved once by the caller. */
function auditRow(
  model: AuditedModel,
  action: AuditAction,
  before: AuditRecord | null,
  after: AuditRecord | null,
  { actor, metadata, changeSet }: { actor: string | null; metadata: unknown; changeSet: string },
) {
  const beforeSnapshot = snapshot(model, before);
  const afterSnapshot = snapshot(model, after);
  const recordId = after?.id ?? before?.id;
  if (!recordId) throw new Error('neither snapshot carries an id');

  const diff = DiffEngine.generateDiffResult(beforeSnapshot, afterSnapshot);
  return {
    id: crypto.randomUUID(),
    model,
    action,
    recordId,
    userId: actor,
    before: beforeSnapshot,
    after: afterSnapshot,
    metadata: metadata ? (JSON.parse(JSON.stringify(metadata)) as JsonValue) : null,
    changeSet,
    summary: Summarizer.generateActionSummary(model, action, diff.changes, recordId),
    fieldChanges: diff.hasChanges ? (JSON.parse(JSON.stringify(diff.changes)) as JsonValue) : null,
  };
}

/**
 * Audits several rows changed together — a bulk update or delete — under one
 * changeSet, mirroring what the implicit extension did for `updateMany` and
 * `deleteMany`. One insert on one savepoint, with the same failure invariant as
 * `writeAuditLog`: the whole batch is lost rather than the business write.
 */
export async function writeAuditLogs(
  handle: AuditHandle,
  model: AuditedModel,
  action: AuditAction,
  records: readonly { before?: AuditRecord | null; after?: AuditRecord | null }[],
  userId?: string | null,
): Promise<void> {
  if (records.length === 0) return;
  try {
    const metadata = await MetadataCollector.collectFromRequest();
    const actor = userId === undefined ? await currentUserId() : userId;
    const changeSet = MetadataCollector.generateChangeSetId();
    const rows = records.map(({ before = null, after = null }) => auditRow(model, action, before, after, { actor, metadata, changeSet }));
    await handle.transaction(async (savepoint) => {
      await savepoint.insert(auditLog).values(rows);
    });
  } catch (error) {
    log.error('Recording a bulk change failed', { action, model, rows: records.length, error });
  }
}

/** Pairs each row with its updated version for `writeAuditLogs`, dropping rows the update did not reach. */
export function updatedPairs<T extends AuditRecord>(before: readonly T[], after: readonly T[]): { before: T; after: T }[] {
  const afterById = new Map(after.map((row) => [row.id, row]));
  return before.flatMap((row) => {
    const updated = afterById.get(row.id);
    return updated ? [{ before: row, after: updated }] : [];
  });
}
