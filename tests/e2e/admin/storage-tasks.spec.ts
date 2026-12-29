import { CopyObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { expect, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { file } from '../../../src/db/schema/files';
import { test } from '../fixtures/test';
import { clickUntil } from '../utils/hydration';
import { uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// Each test takes its own file out of the private bucket, or its Thumbnail away; for every other file the tasks find
// nothing to do. One at a time, because a running task cannot be started again.
test.describe.configure({ mode: 'serial' });

async function runTask(adminPage: Page, name: string): Promise<void> {
  await adminPage.goto('/admin/tasks');
  const task = adminPage.getByRole('row').filter({ hasText: name });
  await clickUntil(task.getByRole('button', { name: 'Execute Now' }), adminPage.getByText('Task executed successfully'));
}

test('move-files-to-private-bucket takes a private file out of the public bucket', async ({
  adminPage,
  workerRequest,
  request,
  corpus,
  db,
  stack,
  bucket,
}) => {
  const [secret] = await uploadOwnFiles(workerRequest, uniquePrefix('move'), [corpus.file('notes.txt')], { private: true });
  const [row] = await db.select().from(file).where(eq(file.id, secret!.id));
  const key = `${row!.ownerId}/${decodeURIComponent(row!.url)}`;
  const publicUrl = `${stack.E2E_S3_ENDPOINT}/${bucket.name}/${row!.ownerId}/${row!.url}`;
  const source = `${bucket.privateName}/${row!.ownerId}/${encodeURIComponent(decodeURIComponent(row!.url))}`;
  await bucket.client.send(new CopyObjectCommand({ Bucket: bucket.name, Key: key, CopySource: source }));
  await db.update(file).set({ inPrivateBucket: false }).where(eq(file.id, secret!.id));
  expect((await request.get(publicUrl)).status()).toBe(200);

  await runTask(adminPage, 'move-files-to-private-bucket');

  expect((await request.get(publicUrl)).ok()).toBe(false);
  await bucket.client.send(new HeadObjectCommand({ Bucket: bucket.privateName, Key: key }));
  expect((await workerRequest.get(`/api/d/${secret!.id}`)).status()).toBe(200);
});

test('move-files-to-private-bucket finishes a move that was cut short', async ({ adminPage, workerRequest, corpus, db }) => {
  const [secret] = await uploadOwnFiles(workerRequest, uniquePrefix('resume'), [corpus.file('notes.txt')], { private: true });
  await db.update(file).set({ inPrivateBucket: false }).where(eq(file.id, secret!.id));
  expect((await workerRequest.get(`/api/d/${secret!.id}`)).ok()).toBe(false);

  await runTask(adminPage, 'move-files-to-private-bucket');

  expect((await workerRequest.get(`/api/d/${secret!.id}`)).status()).toBe(200);
});

test('create-thumbnails gives an image without a Thumbnail one', async ({ adminPage, workerRequest, corpus, db }) => {
  const [image] = await uploadOwnFiles(workerRequest, uniquePrefix('backfill'), [corpus.file('forest-path.jpg')]);
  await db.update(file).set({ thumbnailKey: null }).where(eq(file.id, image!.id));

  await runTask(adminPage, 'create-thumbnails');

  const [row] = await db.select({ thumbnailKey: file.thumbnailKey }).from(file).where(eq(file.id, image!.id));
  expect(row!.thumbnailKey).toContain(image!.id);
});
