import { describe, expect, test } from 'bun:test';
import { eq, inArray, ne } from 'drizzle-orm';

/** Needs a real Postgres; skips cleanly without `DATABASE_URL`. */
const hasDatabase = Boolean(process.env.DATABASE_URL);

/** Lazy, because `../client` opens a connection pool at module load. */
async function loadModules() {
  const [client, adminSchema, authSchema, admin, rbac] = await Promise.all([
    import('../client'),
    import('../schema/admin'),
    import('../schema/auth'),
    import('./admin'),
    import('./rbac'),
  ]);
  return { db: client.db, auditLog: adminSchema.auditLog, user: authSchema.user, admin, rbac };
}

type Modules = Awaited<ReturnType<typeof loadModules>>;
type Tx = Parameters<Parameters<Modules['db']['transaction']>[0]>[0];
const { db, auditLog, user, admin, rbac } = hasDatabase ? await loadModules() : ({} as Modules);

const runId = crypto.randomUUID().slice(0, 12);
const groupAdmin = `last-admin-group-${runId}`;
const superAdmin = `last-admin-super-${runId}`;
const REFUSED = 'This is the last active admin. Make someone else an admin first.';

/** Runs `body` in a transaction that is always rolled back, so it may touch rows it did not create. */
async function rolledBack(body: (tx: Tx) => Promise<void>) {
  const rollback = new Error('rollback');
  const run = db.transaction(async (tx) => {
    await body(tx);
    throw rollback;
  });
  await run.catch((error) => {
    if (error !== rollback) throw error;
  });
}

/** Runs `body` on an instance whose only active admin is `groupAdmin`. */
function withOneAdmin(body: (tx: Tx) => Promise<void>) {
  return rolledBack(async (tx) => {
    await tx.insert(user).values([
      { id: groupAdmin, email: `${groupAdmin}@example.invalid`, name: 'group admin', storageQuotaMiB: 1 },
      { id: superAdmin, email: `${superAdmin}@example.invalid`, name: 'super admin', storageQuotaMiB: 1, isSuperAdmin: true },
    ]);
    const group = await rbac.ensureSystemGroup({ key: rbac.ADMIN_GROUP_KEY, name: 'Admin', description: 'Admin' }, null, tx);
    await rbac.ensureGroupAssignment({ userId: groupAdmin, groupId: group.id }, null, tx);
    await tx.update(user).set({ banned: true, banExpires: null }).where(ne(user.id, groupAdmin));
    await body(tx);
  });
}

const statusOf = (id: string, tx: Tx) => rbac.getAccountStatus(id, tx);

describe.skipIf(!hasDatabase)('the last active admin', () => {
  test('cannot be suspended', async () => {
    await withOneAdmin(async (tx) => {
      await expect(admin.suspendUserAccount({ id: groupAdmin, banReason: 'test' }, null, tx)).rejects.toThrow(REFUSED);
      expect((await statusOf(groupAdmin, tx))?.banned).not.toBe(true);
    });
  });

  test('cannot be deleted', async () => {
    await withOneAdmin(async (tx) => {
      await expect(admin.softDeleteUserAccount({ id: groupAdmin, banReason: 'test' }, null, tx)).rejects.toThrow(REFUSED);
      expect((await statusOf(groupAdmin, tx))?.isDeleted).toBe(false);
    });
  });

  test('cannot lose the Admin group', async () => {
    await withOneAdmin(async (tx) => {
      await expect(admin.replaceUserGroupAssignments({ userId: groupAdmin, groupIds: [] }, null, tx)).rejects.toThrow(REFUSED);
      expect(await rbac.isUserAdmin(groupAdmin, tx)).toBe(true);
    });
  });

  test('can be suspended once a super admin is active too', async () => {
    await withOneAdmin(async (tx) => {
      await tx.update(user).set({ banned: false }).where(eq(user.id, superAdmin));
      await admin.suspendUserAccount({ id: groupAdmin, banReason: 'test' }, null, tx);
      expect((await statusOf(groupAdmin, tx))?.banned).toBe(true);
    });
  });
});

test.skipIf(!hasDatabase)('pruning the audit log deletes the entries before the cutoff and keeps the rest', async () => {
  await rolledBack(async (tx) => {
    const [before, after] = [`prune-old-${runId}`, `prune-new-${runId}`];
    await tx.insert(auditLog).values([
      { id: before, model: 'File', action: 'update', recordId: runId, timestamp: new Date('2001-01-01T11:59:59Z') },
      { id: after, model: 'File', action: 'update', recordId: runId, timestamp: new Date('2001-01-01T12:00:01Z') },
    ]);

    expect(await admin.deleteAuditLogsBefore(new Date('2001-01-01T12:00:00Z'), tx)).toBe(1);

    const left = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(inArray(auditLog.id, [before, after]));
    expect(left).toEqual([{ id: after }]);
  });
});
