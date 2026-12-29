import type { APIRequestContext } from '@playwright/test';
import { expect } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { file } from '../../../src/db/schema/files';
import { test } from '../fixtures/test';
import type { StackEnv } from '../stack-env';
import { expectCardPicture, glbPart, THUMBNAILS_TIMEOUT_MS, uploadThroughSheet } from '../utils/model-thumbnails';
import { cardOf, openCardMenu, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// Who can read a file's objects: at their raw storage address, and through `/api/file/<id>`, which redirects its
// owner to a signed link.

type Buckets = { name: string; privateName: string };

/** The raw addresses of the file's original and Thumbnail in both buckets, reachable from the test process. */
async function rawUrls(db: import('../fixtures/db').TestDb, stack: StackEnv, bucket: Buckets, id: string): Promise<string[]> {
  const [row] = await db.select().from(file).where(eq(file.id, id));
  expect(row?.thumbnailKey, 'the file has a Thumbnail').toBeTruthy();
  return [bucket.name, bucket.privateName].flatMap((name) =>
    [`${row!.ownerId}/${row!.url}`, row!.thumbnailKey].map((key) => `${stack.E2E_S3_ENDPOINT}/${name}/${key}`),
  );
}

const statuses = (request: APIRequestContext, urls: string[]) =>
  Promise.all(urls.map(async (url) => ((await request.get(url)).ok() ? 'readable' : 'refused')));

const PUBLIC = ['readable', 'readable', 'refused', 'refused'];
const OFFLINE = ['refused', 'refused', 'refused', 'refused'];

test('an image uploaded for "Only me" is refused at every raw storage address', async ({
  workerRequest,
  request,
  corpus,
  db,
  stack,
  bucket,
}) => {
  const [secret] = await uploadOwnFiles(workerRequest, uniquePrefix('raw-private'), [corpus.file('forest-path.jpg')], { private: true });

  expect(await statuses(request, await rawUrls(db, stack, bucket, secret!.id))).toEqual(OFFLINE);
});

test('the raw storage links follow the visibility of a file, and die when it is deleted', async ({
  workerPage,
  workerRequest,
  request,
  corpus,
  db,
  stack,
  bucket,
}) => {
  const prefix = uniquePrefix('raw-toggle');
  const [image] = await uploadOwnFiles(workerRequest, prefix, [corpus.file('forest-path.jpg')]);
  const urls = await rawUrls(db, stack, bucket, image!.id);
  expect(await statuses(request, urls)).toEqual(PUBLIC);

  await openOwnFiles(workerPage, prefix, 1);
  const choose = async (item: string, done: string) => {
    await openCardMenu(workerPage, image!.title);
    await workerPage.getByRole('menuitem', { name: item }).click();
    await expect(workerPage.getByText(done)).toBeVisible();
  };

  await choose('Make private', 'Made private');
  expect(await statuses(request, urls)).toEqual(OFFLINE);

  await choose('Make public', 'Made public');
  expect(await statuses(request, urls)).toEqual(PUBLIC);

  await openCardMenu(workerPage, image!.title);
  await workerPage.getByRole('menuitem', { name: 'Delete' }).click();
  await workerPage.getByRole('alertdialog', { name: 'Delete this file?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(workerPage.getByText('File deleted')).toBeVisible();
  expect(await statuses(request, urls)).toEqual(OFFLINE);
});

test('the Thumbnail of a private 3D model is in the private bucket, and moves with its visibility', async ({
  workerPage,
  request,
  db,
  stack,
  bucket,
}) => {
  test.setTimeout(THUMBNAILS_TIMEOUT_MS * 2);
  const prefix = uniquePrefix('raw-model');
  const title = `${prefix} cube.glb`;
  await uploadThroughSheet(workerPage, [glbPart(title)], { private: true });
  await workerPage.getByLabel('Search files').fill(prefix);
  await expectCardPicture(workerPage, title);
  const [model] = await db.select({ id: file.id }).from(file).where(eq(file.title, title));
  const urls = await rawUrls(db, stack, bucket, model!.id);
  expect(await statuses(request, urls)).toEqual(OFFLINE);

  await openCardMenu(workerPage, title);
  await workerPage.getByRole('menuitem', { name: 'Make public' }).click();
  await expect(workerPage.getByText('Made public')).toBeVisible();
  expect(await statuses(request, urls)).toEqual(PUBLIC);
  await expectCardPicture(workerPage, title);

  await openCardMenu(workerPage, title);
  await workerPage.getByRole('menuitem', { name: 'Make private' }).click();
  await expect(workerPage.getByText('Made private')).toBeVisible();
  expect(await statuses(request, urls)).toEqual(OFFLINE);
});

test('/api/file redirects the owner and an admin to the bytes, and nobody else', async ({
  workerRequest,
  adminRequest,
  emptyRequest,
  request,
  corpus,
  db,
}) => {
  const entry = corpus.file('forest-path.jpg');
  const [secret] = await uploadOwnFiles(workerRequest, uniquePrefix('api-file'), [entry], { private: true });
  const path = `/api/file/${secret!.id}`;
  const status = async (client: APIRequestContext) => (await client.get(path, { maxRedirects: 0 })).status();

  expect(await status(request)).toBe(401);
  expect(await status(emptyRequest)).toBe(404);
  expect(await status(adminRequest)).toBe(302);
  const redirect = await workerRequest.get(path, { maxRedirects: 0 });
  expect(redirect.status()).toBe(302);
  expect(redirect.headers()['cache-control']).toBe('private, max-age=300');
  const location = new URL(redirect.headers().location!);
  expect(location.searchParams.get('X-Amz-Signature')).toBeTruthy();

  // A quarantined or deleted file is the admins' to look at, no longer its owner's.
  await db.update(file).set({ moderationStatus: 'quarantined' }).where(eq(file.id, secret!.id));
  expect(await status(workerRequest)).toBe(404);
  expect(await status(adminRequest)).toBe(302);
  await db.update(file).set({ moderationStatus: 'clear', isDeleted: true }).where(eq(file.id, secret!.id));
  expect(await status(workerRequest)).toBe(404);
  expect(await status(adminRequest)).toBe(302);
});

test('a card shows the Thumbnail and the Preview the original, for a public and a private image', async ({
  workerPage,
  workerRequest,
  corpus,
}) => {
  const original = corpus.file('landscape-photo.jpg');
  for (const isPrivate of [false, true]) {
    const prefix = uniquePrefix(isPrivate ? 'thumb-private' : 'thumb-public');
    const [image] = await uploadOwnFiles(workerRequest, prefix, [original], { private: isPrivate });
    await openOwnFiles(workerPage, prefix, 1);

    const card = cardOf(workerPage, image!.title);
    const naturalWidth = (locator: import('@playwright/test').Locator) =>
      locator.evaluate((element) => (element as HTMLImageElement).naturalWidth);
    await expect.poll(() => naturalWidth(card.locator('img'))).toBe(800);

    await card.click();
    const stage = workerPage.getByRole('dialog', { name: image!.title, exact: true }).getByRole('img', { name: image!.title }).first();
    await expect.poll(() => naturalWidth(stage)).toBe(original.dimensions!.width);
    await workerPage.keyboard.press('Escape');
  }
});

test('a quarantined file cannot be made public', async ({ workerPage, workerRequest, request, corpus, db, stack, bucket }) => {
  const prefix = uniquePrefix('held');
  const [held] = await uploadOwnFiles(workerRequest, prefix, [corpus.file('forest-path.jpg')], { private: true });
  await openOwnFiles(workerPage, prefix, 1);
  await db.update(file).set({ moderationStatus: 'quarantined' }).where(eq(file.id, held!.id));

  await openCardMenu(workerPage, held!.title);
  await workerPage.getByRole('menuitem', { name: 'Make public' }).click();
  await expect(workerPage.getByText(/moderation holds it/)).toBeVisible();
  expect(await statuses(request, await rawUrls(db, stack, bucket, held!.id))).toEqual(OFFLINE);
});
