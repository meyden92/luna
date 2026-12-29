import { afterAll, describe, expect, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

/** Needs a real Postgres. Skips cleanly without `DATABASE_URL`. */
const hasDatabase = Boolean(process.env.DATABASE_URL);

/** Imported lazily; `../client` opens a connection pool at module load. */
async function loadModules() {
  const [client, filesSchema, authSchema, adminSchema, tasks] = await Promise.all([
    import('../client'),
    import('../schema/files'),
    import('../schema/auth'),
    import('../schema/admin'),
    import('./tasks'),
  ]);
  return {
    db: client.db,
    file: filesSchema.file,
    user: authSchema.user,
    auditLog: adminSchema.auditLog,
    markFileAsModel3d: tasks.markFileAsModel3d,
  };
}

describe.skipIf(!hasDatabase)('markFileAsModel3d', async () => {
  const { db, file, user, auditLog, markFileAsModel3d } = hasDatabase
    ? await loadModules()
    : ({} as Awaited<ReturnType<typeof loadModules>>);
  const ownerId = crypto.randomUUID();
  const ids: string[] = [];

  async function storedFile(columns: { contentType?: string; isDeleted?: boolean } = {}) {
    const id = crypto.randomUUID();
    ids.push(id);
    await db
      .insert(file)
      .values({ id, ownerId, size: 1, url: 'cube.glb', title: 'cube.glb', contentType: 'application/octet-stream', ...columns });
    return id;
  }
  const contentTypeOf = async (id: string) => (await db.select().from(file).where(eq(file.id, id)))[0]!.contentType;

  await db?.insert(user).values({ id: ownerId, name: 'tasks-test', email: `${ownerId}@example.test` });

  afterAll(async () => {
    await db.delete(auditLog).where(inArray(auditLog.recordId, ids));
    await db.delete(file).where(eq(file.ownerId, ownerId));
    await db.delete(user).where(eq(user.id, ownerId));
  });

  test('makes a live octet-stream file a 3D model, once, with an audit entry', async () => {
    const id = await storedFile();

    expect(await markFileAsModel3d(id)).toBe(true);
    expect(await markFileAsModel3d(id)).toBe(false);

    expect(await contentTypeOf(id)).toBe('model/gltf-binary');
    const entries = await db.select().from(auditLog).where(eq(auditLog.recordId, id));
    expect(entries.map((entry) => entry.action.toLowerCase())).toEqual(['update']);
  });

  test.each([
    ['was given another type', { contentType: 'text/plain' }, 'text/plain'],
    ['was deleted', { isDeleted: true }, 'application/octet-stream'],
  ])('leaves a file that %s meanwhile alone', async (_, columns, kept) => {
    const id = await storedFile(columns);

    expect(await markFileAsModel3d(id)).toBe(false);

    expect(await contentTypeOf(id)).toBe(kept);
  });
});
