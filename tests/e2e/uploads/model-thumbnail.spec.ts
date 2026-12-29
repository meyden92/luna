import { ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { expect } from '@playwright/test';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { file } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { sendThumbnail, THUMBNAILS_TIMEOUT_MS, thumbnailFnUrl } from '../utils/model-thumbnails';
import { uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// What the server accepts as the Thumbnail of a 3D model. The picture comes from a browser, so every call here is one a
// client could make by hand.

test.describe.configure({ timeout: THUMBNAILS_TIMEOUT_MS * 2 });

const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

const pictureOf = (colour: string) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: colour } })
    .png()
    .toBuffer();

async function storedRow(db: TestDb, id: string) {
  const [row] = await db.select().from(file).where(eq(file.id, id));
  return row!;
}

/** Every object in either bucket whose key names the file. Its original is stored under another id. */
async function thumbnailObjects(bucket: { client: S3Client; name: string; privateName: string }, fileId: string): Promise<string[]> {
  const found: string[] = [];
  for (const Bucket of [bucket.name, bucket.privateName]) {
    let ContinuationToken: string | undefined;
    do {
      const page = await bucket.client.send(new ListObjectsV2Command({ Bucket, ContinuationToken }));
      found.push(...(page.Contents ?? []).filter(({ Key }) => Key?.includes(fileId)).map(({ Key }) => `${Bucket}/${Key}`));
      ContinuationToken = page.NextContinuationToken;
    } while (ContinuationToken);
  }
  return found;
}

test('only the owner sets a Thumbnail, only on a live 3D model, and only up to 5 MiB', async ({
  workerPage,
  workerRequest,
  emptyRequest,
  request,
  corpus,
  db,
  bucket,
}) => {
  const prefix = uniquePrefix('thumb-rules');
  const url = await thumbnailFnUrl(workerPage, `${prefix} first.glb`);
  const [model, document] = await uploadOwnFiles(workerRequest, prefix, [corpus.file('cube.glb'), corpus.file('notes.txt')]);
  const picture = await pictureOf('red');
  // A decoder ignores what follows the image, so nothing but its size is wrong with the padded one.
  const padded = (size: number) => Buffer.concat([picture, Buffer.alloc(size - picture.length)]);
  const before = await storedRow(db, model!.id);

  expect(await sendThumbnail(request, url, model!.id, picture), 'signed out').toMatchObject({
    error: expect.stringMatching(/Unauthorized/),
  });
  expect(await sendThumbnail(emptyRequest, url, model!.id, picture), 'another User').toMatchObject({
    error: expect.stringMatching(/Not authorized to set/),
  });
  expect(await sendThumbnail(workerRequest, url, model!.id, padded(MAX_PICTURE_BYTES + 1)), 'too large').toMatchObject({
    error: expect.stringMatching(/picture is too large/),
  });
  const vast = await sharp({ create: { width: 8000, height: 5000, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  expect(vast.length).toBeLessThan(MAX_PICTURE_BYTES);
  expect(await sendThumbnail(workerRequest, url, model!.id, vast), 'too many pixels').toMatchObject({
    error: expect.stringMatching(/too many pixels/),
  });
  expect(await sendThumbnail(workerRequest, url, model!.id, Buffer.from('no picture')), 'no picture').toMatchObject({
    error: expect.stringMatching(/unsupported image format/),
  });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48"/></svg>');
  expect(await sendThumbnail(workerRequest, url, model!.id, svg), 'an SVG declared as WebP').toMatchObject({
    error: expect.stringMatching(/neither WebP nor PNG/),
  });
  expect(await sendThumbnail(workerRequest, url, document!.id, picture), 'no 3D model').toMatchObject({
    error: expect.stringMatching(/Not authorized to set/),
  });
  for (const state of [{ moderationStatus: 'quarantined' }, { isDeleted: true }]) {
    await db.update(file).set(state).where(eq(file.id, model!.id));
    expect(await sendThumbnail(workerRequest, url, model!.id, picture), JSON.stringify(state)).toMatchObject({
      error: expect.stringMatching(/Not authorized to set/),
    });
    await db.update(file).set({ moderationStatus: 'clear', isDeleted: false }).where(eq(file.id, model!.id));
  }
  expect(await storedRow(db, model!.id)).toEqual(before);
  expect((await storedRow(db, document!.id)).thumbnailKey).toBeNull();
  expect(await thumbnailObjects(bucket, model!.id)).toEqual([]);

  const accepted = await sendThumbnail(workerRequest, url, model!.id, padded(MAX_PICTURE_BYTES));
  expect(accepted.error).toBeNull();
  expect((await storedRow(db, model!.id)).thumbnailKey).toBe(accepted.key);
});

test('a Thumbnail is stored as WebP and an existing one is not replaced', async ({
  workerPage,
  workerRequest,
  request,
  corpus,
  stack,
  db,
  bucket,
}) => {
  const prefix = uniquePrefix('thumb-keep');
  const url = await thumbnailFnUrl(workerPage, `${prefix} first.glb`);
  const [model] = await uploadOwnFiles(workerRequest, prefix, [corpus.file('cube.glb')]);

  // Two tabs that open the same 3D model at once.
  const red = await pictureOf('red');
  const [first, second] = await Promise.all([red, red].map((picture) => sendThumbnail(workerRequest, url, model!.id, picture)));
  expect(first).toEqual({ error: null, key: expect.any(String) });
  expect(second).toEqual(first);
  expect(await sendThumbnail(workerRequest, url, model!.id, await pictureOf('blue'))).toEqual(first);

  expect((await storedRow(db, model!.id)).thumbnailKey).toBe(first!.key);
  expect(await thumbnailObjects(bucket, model!.id)).toEqual([`${bucket.name}/${first!.key}`]);
  const stored = await (await request.get(`${stack.E2E_S3_ENDPOINT}/${bucket.name}/${first!.key}`)).body();
  expect((await sharp(stored).metadata()).format).toBe('webp');
  const { dominant } = await sharp(stored).stats();
  expect(dominant.r, 'the first picture, not the blue one').toBeGreaterThan(dominant.b);
});

for (const [change, values] of [
  ['made private', { private: true }],
  ['deleted', { isDeleted: true }],
] as const) {
  test(`a file ${change} while its Thumbnail is on the way leaves no copy of the picture`, async ({
    workerPage,
    workerRequest,
    corpus,
    db,
    bucket,
  }) => {
    const prefix = uniquePrefix('thumb-race');
    const url = await thumbnailFnUrl(workerPage, `${prefix} first.glb`);
    const [model] = await uploadOwnFiles(workerRequest, prefix, [corpus.file('cube.glb')]);
    const picture = await pictureOf('red');

    // The open transaction holds the row: the server has read the file as public and live, and waits to record the key.
    const pending = await db.transaction(async (tx) => {
      await tx.update(file).set(values).where(eq(file.id, model!.id));
      const sending = sendThumbnail(workerRequest, url, model!.id, picture);
      await expect
        .poll(async () => {
          const waiting = await db.execute<{ pid: number }>(
            sql`select pid from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%update "file"%'`,
          );
          return waiting.rows.length;
        })
        .toBeGreaterThan(0);
      return { sending };
    });

    expect(await pending.sending).toEqual({ error: null, key: null });
    expect((await storedRow(db, model!.id)).thumbnailKey).toBeNull();
    expect(await thumbnailObjects(bucket, model!.id)).toEqual([]);
  });
}
