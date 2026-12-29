import { CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { expect, type Page } from '@playwright/test';
import { desc, eq, inArray } from 'drizzle-orm';
import { task, taskExecution } from '../../../src/db/schema/automation';
import { file } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { clickUntil } from '../utils/hydration';
import { expectCardPicture } from '../utils/model-thumbnails';
import { expectModelLoaded } from '../utils/model-viewer';
import { uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// Each test makes only its own files look like ones the task has to work on; for every other file the tasks find
// nothing to do. One at a time, because a running task cannot be started again.
test.describe.configure({ mode: 'serial' });

/** The S3 client and bucket names of the `bucket` fixture. */
type Bucket = { client: S3Client; name: string; privateName: string };

async function runTask(adminPage: Page, name: string): Promise<void> {
  await adminPage.goto('/admin/tasks');
  const task = adminPage.getByRole('row').filter({ hasText: name });
  await clickUntil(task.getByRole('button', { name: 'Execute Now' }), adminPage.getByText('Task executed successfully'));
}

/** Puts a private file's object into the main bucket, where it sat before there was a private one. */
async function leaveInPublicBucket(db: TestDb, bucket: Bucket, id: string): Promise<void> {
  const [row] = await db.select().from(file).where(eq(file.id, id));
  const key = `${row!.ownerId}/${decodeURIComponent(row!.url)}`;
  const source = `${bucket.privateName}/${row!.ownerId}/${encodeURIComponent(decodeURIComponent(row!.url))}`;
  await bucket.client.send(new CopyObjectCommand({ Bucket: bucket.name, Key: key, CopySource: source }));
  await db.update(file).set({ inPrivateBucket: false }).where(eq(file.id, id));
}

/** What the latest run of a task returned. */
async function lastResult(db: TestDb, name: string): Promise<unknown> {
  const [run] = await db
    .select({ result: taskExecution.result })
    .from(taskExecution)
    .innerJoin(task, eq(task.id, taskExecution.taskId))
    .where(eq(task.name, name))
    .orderBy(desc(taskExecution.startedAt))
    .limit(1);
  return run!.result;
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
  await leaveInPublicBucket(db, bucket, secret!.id);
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

test('detect-3d-models makes the stored .glb files that are GLBs 3D models, and no others', async ({
  adminPage,
  workerPage,
  workerRequest,
  corpus,
  db,
  bucket,
}) => {
  const prefix = uniquePrefix('detect');
  const cube = corpus.file('cube.glb');
  const upload = async (name: string, options: { private?: boolean } = {}) => {
    const [own] = await uploadOwnFiles(workerRequest, prefix, [cube], { ...options, titleFor: () => `${prefix} ${name}` });
    return own!.id;
  };
  const real = await upload('real.glb');
  const upperCase = await upload('upper.GLB');
  const secret = await upload('secret.glb', { private: true });
  const secretInPublicBucket = await upload('secret-public-bucket.glb', { private: true });
  await leaveInPublicBucket(db, bucket, secretInPublicBucket);
  const deleted = await upload('deleted.glb');
  const fakeUpload = await workerRequest.post('/api/upload/web', {
    multipart: { file: { name: `${prefix} fake.glb`, mimeType: 'model/gltf-binary', buffer: Buffer.from('not a 3D model at all') } },
  });
  const fake = ((await fakeUpload.json()) as { file: { id: string } }).file.id;
  // Uploaded last, so the task reads it first: the others have to be recognised after it has failed.
  const missing = await upload('missing.glb');
  const ids = [real, upperCase, secret, secretInPublicBucket, deleted, fake, missing];

  // As stored before 3D models were recognised.
  await db.update(file).set({ contentType: 'application/octet-stream' }).where(inArray(file.id, ids));
  await db.update(file).set({ isDeleted: true, deletedAt: new Date() }).where(eq(file.id, deleted));
  const [gone] = await db.select().from(file).where(eq(file.id, missing));
  await bucket.client.send(new DeleteObjectCommand({ Bucket: bucket.name, Key: `${gone!.ownerId}/${decodeURIComponent(gone!.url)}` }));

  const rows = async () => {
    const found = await db
      .select({ id: file.id, contentType: file.contentType, updatedAt: file.updatedAt })
      .from(file)
      .where(inArray(file.id, ids));
    return ids.map((id) => found.find((row) => row.id === id)!);
  };

  await runTask(adminPage, 'detect-3d-models');

  const afterFirstRun = await rows();
  expect(afterFirstRun.map((row) => row.contentType)).toEqual([
    'model/gltf-binary',
    'model/gltf-binary',
    'model/gltf-binary',
    'model/gltf-binary',
    'application/octet-stream',
    'application/octet-stream',
    'application/octet-stream',
  ]);
  const first = (await lastResult(db, 'detect-3d-models')) as { checked: number; recognised: number; failed: number };
  expect(first.checked).toBeGreaterThanOrEqual(6);
  expect(first.recognised).toBeGreaterThanOrEqual(4);
  expect(first.failed).toBeGreaterThanOrEqual(1);

  await workerPage.goto(`/view/${real}`);
  await expectModelLoaded(workerPage);

  await runTask(adminPage, 'detect-3d-models');

  expect(await rows()).toEqual(afterFirstRun);
  expect(await lastResult(db, 'detect-3d-models')).toMatchObject({ recognised: 0 });

  // Its owner opening it gives it a Thumbnail, as for any other 3D model.
  await workerPage.goto(`/dashboard?file=${real}`);
  await expectModelLoaded(workerPage);
  await workerPage.keyboard.press('Escape');
  await expectCardPicture(workerPage, `${prefix} real.glb`);

  // A row without its object would turn up in other specs' views of the bucket.
  await db.update(file).set({ isDeleted: true, deletedAt: new Date() }).where(eq(file.id, missing));
});
