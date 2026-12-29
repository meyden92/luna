import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';

/** Needs a real Postgres. Skips cleanly without `DATABASE_URL`. */
const hasDatabase = Boolean(process.env.DATABASE_URL);

/** Imported lazily; the client opens a connection pool at module load. */
async function loadModules() {
  const [{ db }, { file }, { user }, { getS3 }, { ensureVaultLoaded }, { storeThumbnail }] = await Promise.all([
    import('@/db/client'),
    import('@/db/schema/files'),
    import('@/db/schema/auth'),
    import('@/libs/S3Helper'),
    import('@/libs/vault/vault'),
    import('./thumbnails'),
  ]);
  await ensureVaultLoaded();
  return { db, file, user, getS3, storeThumbnail };
}

describe.skipIf(!hasDatabase)('storeThumbnail', async () => {
  const { db, file, user, getS3, storeThumbnail } = hasDatabase ? await loadModules() : ({} as Awaited<ReturnType<typeof loadModules>>);
  const ownerId = crypto.randomUUID();
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
    .png()
    .toBuffer();

  beforeAll(async () => {
    await db.insert(user).values({ id: ownerId, name: 'thumbnail-test', email: `${ownerId}@example.test` });
  });
  afterAll(async () => {
    await db.delete(file).where(eq(file.ownerId, ownerId));
    await db.delete(user).where(eq(user.id, ownerId));
  });

  /** A stored file, and storage that runs `onPut` while the Thumbnail is on its way there and remembers what it holds. */
  async function storeWhile(onPut: (id: string) => Promise<unknown>) {
    const id = crypto.randomUUID();
    const source = { id, ownerId, url: 'cube.glb', private: false, inPrivateBucket: false };
    await db.insert(file).values({ ...source, size: 1, title: 'cube.glb', contentType: 'model/gltf-binary' });
    const stored = new Set<string | undefined>();
    const send = spyOn(getS3().client, 'send').mockImplementation((async (command: unknown) => {
      if (command instanceof PutObjectCommand) {
        await onPut(id);
        stored.add(command.input.Key);
      }
      if (command instanceof DeleteObjectCommand) stored.delete(command.input.Key);
      return {};
    }) as never);
    try {
      return { id, key: await storeThumbnail(source, picture), stored: [...stored] };
    } finally {
      send.mockRestore();
    }
  }
  const recordedKey = async (id: string) => (await db.select().from(file).where(eq(file.id, id)))[0]!.thumbnailKey;

  test('records the key only once the Thumbnail can be loaded', async () => {
    let whileStoring: string | null = 'never stored';
    const { id, key, stored } = await storeWhile(async (id) => {
      whileStoring = await recordedKey(id);
    });

    expect(whileStoring).toBeNull();
    expect(key).toContain(id);
    expect(await recordedKey(id)).toBe(key);
    expect(stored).toEqual([key!]);
  });

  test.each([
    ['deleted', { isDeleted: true }],
    ['made private', { private: true }],
  ])('leaves nothing in storage when the file is %s meanwhile', async (_, change) => {
    const { id, key, stored } = await storeWhile((id) => db.update(file).set(change).where(eq(file.id, id)));

    expect(key).toBeNull();
    expect(await recordedKey(id)).toBeNull();
    expect(stored).toEqual([]);
  });
});
