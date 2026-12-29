import { afterAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { FlowLog } from './run-flow';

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
  const [client, filesSchema, authSchema, adminSchema, automationSchema, uploads, flows, files, moderation, runFlow, image] =
    await Promise.all([
      import('@/db/client'),
      import('@/db/schema/files'),
      import('@/db/schema/auth'),
      import('@/db/schema/admin'),
      import('@/db/schema/automation'),
      import('@/db/queries/uploads'),
      import('@/db/queries/flows'),
      import('@/db/queries/files'),
      import('@/db/queries/moderation'),
      import('./run-flow'),
      import('@/libs/assistant/analysis-image'),
    ]);
  return {
    db: client.db,
    file: filesSchema.file,
    user: authSchema.user,
    auditLog: adminSchema.auditLog,
    moderationCase: adminSchema.moderationCase,
    flow: automationSchema.flow,
    flowRun: automationSchema.flowRun,
    createUploadedFile: uploads.createUploadedFile,
    createOwnedFlow: flows.createOwnedFlow,
    updateOwnedFile: files.updateOwnedFile,
    quarantineFile: moderation.quarantineFile,
    resolveModerationCase: moderation.resolveModerationCase,
    runFlow: runFlow.runFlow,
    analysisImage: image.analysisImage,
  };
}

type Modules = Awaited<ReturnType<typeof loadModules>>;

const {
  db,
  file,
  user,
  auditLog,
  moderationCase,
  flow,
  flowRun,
  createUploadedFile,
  createOwnedFlow,
  updateOwnedFile,
  quarantineFile,
  resolveModerationCase,
  runFlow,
  analysisImage,
} = hasDatabase ? await loadModules() : ({} as Modules);

const runId = crypto.randomUUID().replace(/-/g, '');
const ownerId = `run-flow-test-owner-${runId}`;

if (hasDatabase) {
  await db.insert(user).values({ id: ownerId, email: `${ownerId}@example.invalid`, name: 'run-flow test' });
}

afterAll(async () => {
  if (!hasDatabase) return;
  await db.delete(flowRun).where(eq(flowRun.ownerId, ownerId));
  await db.delete(flow).where(eq(flow.ownerId, ownerId));
  await db.delete(moderationCase).where(eq(moderationCase.uploaderId, ownerId));
  await db.delete(file).where(eq(file.ownerId, ownerId));
  await db.delete(auditLog).where(eq(auditLog.userId, ownerId));
  await db.delete(user).where(eq(user.id, ownerId));
});

function uploadFixture(name: string) {
  return createUploadedFile(
    {
      ownerId,
      size: 1024,
      url: `${runId}-${name}`,
      title: name,
      tags: 'web-upload',
      contentType: 'image/png',
      privateUpload: false,
      quarantined: false,
      inPrivateBucket: false,
      hashes: { sha256: `${runId}${runId}`.slice(0, 64), md5: runId.slice(0, 32), phash: null },
      scrubReport: { version: 2 },
    },
    ownerId,
  );
}

describe.skipIf(!hasDatabase)('tag step', () => {
  test('adds to the tags the file has now, not to the ones its Run started with', async () => {
    const created = await uploadFixture('fixture.png');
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

describe.skipIf(!hasDatabase)('a step no file reached', () => {
  test('is recorded as skipped instead of claiming it acted', async () => {
    const created = await uploadFixture('dropped.png');
    const automation = await createOwnedFlow(
      {
        name: 'dropped',
        ownerId,
        enabled: true,
        triggerType: 'upload',
        graph: {
          nodes: [
            { id: 'trigger', type: 'trigger', position: { x: 0, y: 0 }, config: { triggerType: 'upload' } },
            { id: 'c1', type: 'condition', position: { x: 0, y: 1 }, config: { field: 'title', contains: 'invoice' } },
            { id: 't1', type: 'tag', position: { x: 0, y: 2 }, config: { tags: ['finance'] } },
          ],
          edges: [
            { id: 'trigger-c1', from: 'trigger', to: 'c1' },
            { id: 'c1-t1', from: 'c1', to: 't1' },
          ],
        },
      },
      ownerId,
    );

    await runFlow(
      automation.id,
      [{ fileId: created.id, title: created.title, contentType: 'image/png', assistantAllowed: false }],
      'upload',
    );

    const [run] = await db.select({ logs: flowRun.logs }).from(flowRun).where(eq(flowRun.flowId, automation.id));
    const logs = (run?.logs ?? []) as FlowLog[];
    expect(logs.map((entry) => [entry.nodeId, entry.status])).toEqual([
      ['c1', 'success'],
      ['t1', 'skipped'],
    ]);
  });
});

describe.skipIf(!hasDatabase)('a file moderation holds', () => {
  const hold = (fileId: string) =>
    quarantineFile({ fileId, matchType: 'sha256', matchedEntryId: null, distance: null, uploaderId: ownerId }, ownerId);

  test('fails a Question on it as one that may not be sent, even when its trigger allowed the Assistant', async () => {
    const held = await uploadFixture('held.png');
    await hold(held.id);
    const automation = await createOwnedFlow(
      {
        name: 'question',
        ownerId,
        enabled: true,
        triggerType: 'analysed',
        graph: {
          nodes: [
            { id: 'trigger', type: 'trigger', position: { x: 0, y: 0 }, config: { triggerType: 'analysed' } },
            { id: 'q1', type: 'question', position: { x: 0, y: 1 }, config: { question: 'Is this a cat?' } },
          ],
          edges: [{ id: 'trigger-q1', from: 'trigger', to: 'q1' }],
        },
      },
      ownerId,
    );

    await runFlow(automation.id, [{ fileId: held.id, title: held.title, contentType: 'image/png', assistantAllowed: true }], 'analysed');

    const [run] = await db.select({ status: flowRun.status, error: flowRun.error }).from(flowRun).where(eq(flowRun.flowId, automation.id));
    expect(run).toEqual({ status: 'failed', error: '“held.png” may not be sent to the Assistant: moderation holds it.' });
  });

  test('gives no image of it to the Assistant while its case is open or escalated', async () => {
    const held = await uploadFixture('escalated.png');
    const opened = await hold(held.id);
    await expect(analysisImage(held)).rejects.toThrow('may not be sent to the Assistant');

    await resolveModerationCase({ id: opened.id, status: 'escalated', reviewerId: null }, ownerId);
    await expect(analysisImage(held)).rejects.toThrow('may not be sent to the Assistant');
  });
});
