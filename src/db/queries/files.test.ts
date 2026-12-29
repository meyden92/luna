import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

/** The media kinds of a User's files, in the gallery's type filter and the Storage panel's totals, against a real Postgres. */
const hasDatabase = Boolean(process.env.DATABASE_URL);

/** Imported lazily; `../client` opens a connection pool at module load. */
async function loadModules() {
  const [client, authSchema, filesSchema, queries] = await Promise.all([
    import('../client'),
    import('../schema/auth'),
    import('../schema/files'),
    import('./files'),
  ]);
  return { db: client.db, ...authSchema, ...filesSchema, ...queries };
}

type Modules = Awaited<ReturnType<typeof loadModules>>;
const m = hasDatabase ? await loadModules() : ({} as Modules);

const ownerId = `files-test-${crypto.randomUUID()}`;

/** Sizes are powers of two, so a total names the files in it. */
const FILES = [
  { title: 'photo', contentType: 'image/png', size: 1 },
  { title: 'clip', contentType: 'video/mp4', size: 2 },
  { title: 'song', contentType: 'audio/mpeg', size: 4 },
  { title: 'binary model', contentType: 'model/gltf-binary', size: 8 },
  { title: 'json model', contentType: 'model/gltf+json', size: 16 },
  { title: 'upper-case model', contentType: 'Model/GLTF-Binary', size: 32 },
  { title: 'other model', contentType: 'model/stl', size: 64 },
  { title: 'document', contentType: 'application/pdf', size: 128 },
  { title: 'deleted model', contentType: 'model/gltf-binary', size: 256, isDeleted: true },
];

describe.skipIf(!hasDatabase)('the media kinds of a User’s files', () => {
  beforeAll(async () => {
    await m.db.insert(m.user).values({ id: ownerId, name: 'files test', email: `${ownerId}@example.invalid` });
    await m.db
      .insert(m.file)
      .values(FILES.map((values) => ({ id: crypto.randomUUID(), ownerId, url: `${ownerId}/${values.title}`, ...values })));
  });

  afterAll(async () => {
    await m.db.delete(m.file).where(eq(m.file.ownerId, ownerId));
    await m.db.delete(m.user).where(eq(m.user.id, ownerId));
  });

  test('storageByKind counts 3D models apart and leaves no live byte out', async () => {
    expect(await m.storageByKind(ownerId)).toEqual({ image: 1, video: 2, audio: 4, model3d: 8 + 16 + 32, other: 64 + 128 });
  });

  const models = ['binary model', 'json model', 'upper-case model'];
  const documents = ['document', 'other model'];
  test.each([
    ['model3d', 'is', models],
    ['model3d', 'is not', ['clip', 'document', 'other model', 'photo', 'song']],
    ['file', 'is', documents],
    ['file', 'is not', ['binary model', 'clip', 'json model', 'photo', 'song', 'upper-case model']],
  ] as const)('the gallery filter "%s" with "%s" lists and counts the right files', async (fileType, fileTypeOperator, expected) => {
    const filters = { fileType, fileTypeOperator };
    const { files } = await m.listGallery(ownerId, filters);
    expect(files.map((file) => file.title).sort()).toEqual([...expected]);
    expect(await m.countGallery(ownerId, filters)).toBe(expected.length);
  });
});
