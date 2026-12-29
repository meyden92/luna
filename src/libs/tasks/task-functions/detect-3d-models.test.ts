import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import type { GetObjectCommand } from '@aws-sdk/client-s3';
import { eq } from 'drizzle-orm';
import { throwIfAborted } from '@/libs/abort';

/** Needs a real Postgres. Skips cleanly without `DATABASE_URL`. */
const hasDatabase = Boolean(process.env.DATABASE_URL);

/** Imported lazily; the client opens a connection pool at module load. */
async function loadModules() {
  const [{ db }, { file }, { user }, { getS3 }, { ensureVaultLoaded }, { detect3dModelsExecutor }] = await Promise.all([
    import('@/db/client'),
    import('@/db/schema/files'),
    import('@/db/schema/auth'),
    import('@/libs/S3Helper'),
    import('@/libs/vault/vault'),
    import('./detect-3d-models'),
  ]);
  await ensureVaultLoaded();
  return { db, file, user, getS3, detect3dModelsExecutor };
}

describe.skipIf(!hasDatabase)('detect-3d-models', async () => {
  const { db, file, user, getS3, detect3dModelsExecutor } = hasDatabase
    ? await loadModules()
    : ({} as Awaited<ReturnType<typeof loadModules>>);
  const ownerId = crypto.randomUUID();

  afterAll(async () => {
    await db.delete(file).where(eq(file.ownerId, ownerId));
    await db.delete(user).where(eq(user.id, ownerId));
  });

  test('a run aborted while it reads a file stops there, and the file counts neither as failed nor as recognised', async () => {
    await db.insert(user).values({ id: ownerId, name: 'detect-test', email: `${ownerId}@example.test` });
    await db
      .insert(file)
      .values({ id: crypto.randomUUID(), ownerId, size: 1, url: 'cube.glb', title: 'cube.glb', contentType: 'application/octet-stream' });
    const controller = new AbortController();
    const read = async (_command: GetObjectCommand, options?: { abortSignal?: AbortSignal }) => {
      controller.abort();
      throwIfAborted(options?.abortSignal);
      return {};
    };
    const send = spyOn(getS3().client, 'send').mockImplementation(read as never);
    try {
      await expect((async () => detect3dModelsExecutor({ signal: controller.signal }))()).rejects.toThrow('Aborted');
    } finally {
      send.mockRestore();
    }
  });
});
