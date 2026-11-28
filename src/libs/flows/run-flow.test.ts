import { afterAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

/**
 * The tag step against a real file row. A Run's items carry the tags read when
 * its trigger fired; an Analysis can write the Assistant's keywords into the
 * file before the step runs, and the step must add to those rather than write
 * the stale tags back over them.
 *
 * Needs a real Postgres. Skips cleanly without `DATABASE_URL`.
 */
const hasDatabase = Boolean(process.env.DATABASE_URL);

/** Imported lazily; `@/db/client` opens a connection pool at module load. */
async function loadModules() {
  const [client, filesSchema, authSchema, adminSchema, automationSchema, uploads, flows, files, runFlow] = await Promise.all([
    import('@/db/client'),
    import('@/db/schema/files'),
    import('@/db/schema/auth'),
    import('@/db/schema/admin'),
    import('@/db/schema/automation'),
    import('@/db/queries/uploads'),
    import('@/db/queries/flows'),
    import('@/db/queries/files'),
    import('./run-flow'),
  ]);
  return {
    db: client.db,
    file: filesSchema.file,
    user: authSchema.user,
    auditLog: adminSchema.auditLog,
    flow: automationSchema.flow,
    flowRun: automationSchema.flowRun,
    createUploadedFile: uploads.createUploadedFile,
    createOwnedFlow: flows.createOwnedFlow,
    updateOwnedFile: files.updateOwnedFile,
    runFlow: runFlow.runFlow,
  };
}

type Modules = Awaited<ReturnType<typeof loadModules>>;

const { db, file, user, auditLog, flow, flowRun, createUploadedFile, createOwnedFlow, updateOwnedFile, runFlow } = hasDatabase
  ? await loadModules()
  : ({} as Modules);

const runId = crypto.randomUUID().replace(/-/g, '');
const ownerId = `run-flow-test-owner-${runId}`;

if (hasDatabase) {
  await db.insert(user).values({ id: ownerId, email: `${ownerId}@example.invalid`, name: 'run-flow test' });
}

afterAll(async () => {
  if (!hasDatabase) return;
  await db.delete(flowRun).where(eq(flowRun.ownerId, ownerId));
  await db.delete(flow).where(eq(flow.ownerId, ownerId));
  await db.delete(file).where(eq(file.ownerId, ownerId));
  await db.delete(auditLog).where(eq(auditLog.userId, ownerId));
  await db.delete(user).where(eq(user.id, ownerId));
});

describe.skipIf(!hasDatabase)('tag step', () => {
  test('adds to the tags the file has now, not to the ones its Run started with', async () => {
    const created = await createUploadedFile(
      {
        ownerId,
        size: 1024,
        url: `${runId}-fixture.png`,
        title: 'fixture.png',
        tags: 'web-upload',
        contentType: 'image/png',
        privateUpload: false,
        hashes: { sha256: `${runId}${runId}`.slice(0, 64), md5: runId.slice(0, 32), phash: null },
        scrubReport: { version: 2 },
      },
      ownerId,
    );
    const automation = await createOwnedFlow(
      {
        name: 'tag',
        ownerId,
        enabled: true,
        triggerType: 'upload',
        graph: {
          nodes: [
            { id: 'trigger', type: 'trigger', position: { x: 0, y: 0 }, config: { triggerType: 'upload' } },
            { id: 't1', type: 'tag', position: { x: 0, y: 1 }, config: { tags: ['marked'] } },
          ],
          edges: [{ id: 'trigger-t1', from: 'trigger', to: 't1' }],
        },
      },
      ownerId,
    );
    // The Analysis lands between the trigger and the step.
    await updateOwnedFile({ id: created.id, ownerId, values: { tags: 'web-upload,harbour' } }, ownerId);

    await runFlow(automation.id, [{ fileId: created.id, tags: 'web-upload', contentType: 'image/png', assistantAllowed: false }], 'upload');

    const [stored] = await db.select({ tags: file.tags }).from(file).where(eq(file.id, created.id));
    expect(stored?.tags).toBe('web-upload,harbour,marked');
  });
});
