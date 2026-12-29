import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { test } from '../fixtures/test';
import { clickUntil } from '../utils/hydration';
import { THUMBNAILS_TIMEOUT_MS } from '../utils/model-thumbnails';
import { cardOf, openOwnFiles, uniquePrefix } from '../utils/own-files';
import { sharexPost, storedFile, uploadFileInput, withToken } from '../utils/uploads';

// A GLB is stored as a 3D model because of its bytes, whatever type and name the client gives it.

test('GLB files picked in the Upload sheet are stored as 3D models, whatever their declared type and name', async ({
  workerPage,
  corpus,
  db,
  bucket,
}) => {
  test.setTimeout(THUMBNAILS_TIMEOUT_MS * 2);
  const buffer = readFileSync(corpus.file('cube.glb').path);
  const prefix = uniquePrefix('glb-web');
  const picked = [
    { name: `${prefix} declared.glb`, mimeType: 'model/gltf-binary', buffer },
    { name: `${prefix} generic.GLB`, mimeType: 'application/octet-stream', buffer },
    { name: `${prefix} untyped`, mimeType: '', buffer },
  ];
  await workerPage.goto('/dashboard');
  const sheet = workerPage.getByRole('dialog', { name: 'Upload files' });
  await clickUntil(workerPage.getByRole('button', { name: 'Upload', exact: true }).first(), sheet);

  // The browse dialog greys out what `accept` does not list.
  await expect(uploadFileInput(workerPage)).toHaveAttribute('accept', /(^|,)\.glb(,|$)/);
  await uploadFileInput(workerPage).setInputFiles(picked);
  await sheet.getByRole('button', { name: 'Upload 3 files' }).click();
  // Not the "Uploaded" toast, which can run out while the first 3D model freezes a page without a GPU.
  await expect(sheet).toBeHidden({ timeout: THUMBNAILS_TIMEOUT_MS });

  await openOwnFiles(workerPage, prefix, 3);
  for (const { name } of picked) {
    const stored = await storedFile(db, bucket, name);
    expect(stored.contentType, name).toBe('model/gltf-binary');
    expect(stored.bytes.equals(buffer), name).toBe(true);
    await expect(cardOf(workerPage, name).locator('svg.lucide-box')).toBeVisible();
  }
});

test('a file that only claims to be a 3D model is stored as an ordinary file', async ({ workerRequest, db, bucket }) => {
  const title = `${uniquePrefix('glb-fake')} fake.glb`;
  const response = await workerRequest.post('/api/upload/web', {
    multipart: { file: { name: title, mimeType: 'model/gltf-binary', buffer: Buffer.from('not a 3D model at all') } },
  });

  expect(response.status()).toBe(200);
  expect((await storedFile(db, bucket, title)).contentType).toBe('application/octet-stream');
});

test('another 3D format is still refused', async ({ workerRequest }) => {
  const response = await workerRequest.post('/api/upload/web', {
    multipart: { file: { name: 'part.stl', mimeType: 'model/stl', buffer: Buffer.from('solid part') } },
  });

  expect(response.status()).toBe(415);
});

test('a GLB uploaded through ShareX is stored as a 3D model', async ({ workerPage, playwright, stack, corpus, db, bucket }) => {
  const name = `${uniquePrefix('glb-sharex')} cube.glb`;

  await withToken(workerPage, 'glb-sharex-token', async (key) => {
    const { status } = await sharexPost(
      playwright,
      stack.E2E_BASE_URL,
      { name, mimeType: 'application/octet-stream', buffer: readFileSync(corpus.file('cube.glb').path) },
      { bearer: key },
    );
    expect(status).toBe(200);
  });

  expect((await storedFile(db, bucket, name)).contentType).toBe('model/gltf-binary');
});
