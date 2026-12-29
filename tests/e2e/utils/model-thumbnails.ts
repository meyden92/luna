import { readFileSync } from 'node:fs';
import { type APIRequestContext, type BrowserContext, expect, type Locator, type Page, type Request, type Route } from '@playwright/test';
import { corpusFile } from '../fixtures/corpus';
import { packGlb, unpackGlb } from '../stack/fal-fake/glb';
import type { StackEnv } from '../stack-env';
import { clickUntil } from './hydration';
import { cardOf } from './own-files';
import { type UploadPart, uploadFileInput } from './uploads';

/** Several 3D models, each drawn without a GPU, one after the other. */
export const THUMBNAILS_TIMEOUT_MS = 90_000;

/** `cube.glb` with its one node changed, and an animation of that node if `endAt` says where it moves to; `padding` bytes make it larger. */
export function cubeVariant(node: { scale?: number[]; translation?: number[] }, endAt?: [number, number, number], padding = 0): Buffer {
  const { gltf, binary: mesh } = unpackGlb(readFileSync(corpusFile('cube.glb').path));
  gltf.nodes[0] = { ...gltf.nodes[0], ...node };
  if (!endAt) return Buffer.from(packGlb(gltf, mesh));

  const keyframes = Buffer.from(new Float32Array([0, 1, 0, 0, 0, ...endAt]).buffer);
  const times = gltf.accessors.length;
  gltf.accessors.push(
    { bufferView: gltf.bufferViews.length, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
    { bufferView: gltf.bufferViews.length, byteOffset: 8, componentType: 5126, count: 2, type: 'VEC3' },
  );
  gltf.bufferViews.push({ buffer: 0, byteOffset: mesh.length, byteLength: keyframes.length });
  gltf.animations = [
    { samplers: [{ input: times, output: times + 1 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] },
  ];
  gltf.buffers[0].byteLength = mesh.length + keyframes.length + padding;
  return Buffer.from(packGlb(gltf, Buffer.concat([mesh, keyframes, Buffer.alloc(padding)])));
}

/** Uploads files through the Upload sheet of a page on the Files screen, and waits until the sheet has closed. */
export async function uploadThroughSheet(page: Page, files: UploadPart[], options: { private?: boolean } = {}): Promise<void> {
  await page.goto('/dashboard');
  const sheet = page.getByRole('dialog', { name: 'Upload files' });
  await clickUntil(page.getByRole('button', { name: 'Upload', exact: true }).first(), sheet);
  await sheet.getByRole('button', { name: options.private ? 'Only me' : 'Anyone with the link' }).click();
  await uploadFileInput(page).setInputFiles(files);
  await sheet.getByRole('button', { name: /^Upload \d+ files?$/ }).click();
  // The sheet closes only when every upload succeeded. Not the "Uploaded" toast: without a GPU the first 3D model freezes
  // the page for seconds, and the toast can run out in that time.
  await expect(sheet).toBeHidden({ timeout: THUMBNAILS_TIMEOUT_MS });
}

/** The file part of a `cube.glb` titled `name`, or of other bytes. */
export const glbPart = (name: string, buffer: Buffer = readFileSync(corpusFile('cube.glb').path)): UploadPart => ({
  name,
  mimeType: 'model/gltf-binary',
  buffer,
});

/** Waits until a file's card shows a picture that has loaded, and returns it. */
export async function expectCardPicture(page: Page, title: string): Promise<Locator> {
  const picture = cardOf(page, title).locator('img');
  await expect(picture).toBeVisible({ timeout: THUMBNAILS_TIMEOUT_MS });
  await expect.poll(() => picture.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  return picture;
}

/** Whether a request sends the Thumbnail of a 3D model: the one server function the Files screen calls with FormData. */
export const isThumbnailCall = (request: Request): boolean =>
  request.url().includes('/_serverFn/') && Boolean(request.headers()['content-type']?.startsWith('multipart/form-data'));

/** Drops the calls that send Thumbnails of 3D models, until the returned function is called. */
export async function dropThumbnailCalls(target: Page | BrowserContext): Promise<() => Promise<void>> {
  const drop = (route: Route) => (isThumbnailCall(route.request()) ? route.abort() : route.fallback());
  await target.route('**/_serverFn/**', drop);
  return () => target.unroute('**/_serverFn/**', drop);
}

/** The bytes of a stored picture the page shows. The browser reaches the storage under a name that only it resolves. */
export async function storedPicture(request: APIRequestContext, stack: StackEnv, picture: Locator): Promise<Buffer> {
  const { pathname } = new URL(await picture.evaluate((element) => (element as HTMLImageElement).src));
  return (await request.get(`${stack.E2E_S3_ENDPOINT}${pathname}`)).body();
}

/**
 * The address of the server function that takes a 3D model's Thumbnail, read off the call the page makes after an
 * upload. That call is dropped, so the uploaded file stays without a Thumbnail.
 */
export async function thumbnailFnUrl(page: Page, title: string): Promise<string> {
  const allowCalls = await dropThumbnailCalls(page);
  const call = page.waitForRequest(isThumbnailCall, { timeout: THUMBNAILS_TIMEOUT_MS });
  await uploadThroughSheet(page, [glbPart(title)]);
  const url = (await call).url();
  await allowCalls();
  return url;
}

/** Sends a picture as a file's Thumbnail, as the app does. `error` is the answer to a refused call; `key` is null when nothing was stored. */
export async function sendThumbnail(
  request: APIRequestContext,
  url: string,
  fileId: string,
  picture: Buffer,
  mimeType = 'image/webp',
): Promise<{ error: string | null; key: string | null }> {
  const response = await request.post(url, {
    headers: { 'x-tsr-serverFn': 'true', origin: new URL(url).origin },
    multipart: { fileId, image: { name: 'blob', mimeType, buffer: picture } },
  });
  const body = await response.text();
  return {
    error: !response.ok() || body.includes('$TSR/Error') ? body : null,
    key: /"([^"]*thumbnail[^"]*\.webp)"/.exec(body)?.[1] ?? null,
  };
}
