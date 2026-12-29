import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { file } from '../../../src/db/schema/files';
import { corpusFile } from '../fixtures/corpus';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import type { StackEnv } from '../stack-env';
import { clickUntil } from '../utils/hydration';
import { dropThumbnailCalls, expectCardPicture, isThumbnailCall, storedPicture, THUMBNAILS_TIMEOUT_MS } from '../utils/model-thumbnails';
import { expectModelLoaded, expectModelTurns } from '../utils/model-viewer';
import { cardOf, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { previewOf } from '../utils/preview';
import { sharexPost, withToken } from '../utils/uploads';

// The Thumbnail a 3D model gets when its owner opens it in the Preview, because no browser took one on upload.

test.describe.configure({ timeout: THUMBNAILS_TIMEOUT_MS * 2 });

/**
 * Collects what the page logs as an error or throws. Call it once only the test's own files are listed: Files first loads
 * the user's others too, and a quarantined one that another spec left there answers 404.
 */
function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.text()} ${message.location().url}`);
  });
  return errors;
}

/** Uploads one `cube.glb` per name, the last one newest, and lists them. */
async function listCubes(page: Page, request: APIRequestContext, names: string[]) {
  const prefix = uniquePrefix('pv-thumb');
  const cubes = [];
  for (const name of names) {
    cubes.push(...(await uploadOwnFiles(request, prefix, [corpusFile('cube.glb')], { titleFor: () => `${prefix} ${name}.glb` })));
  }
  await openOwnFiles(page, prefix, names.length);
  return cubes;
}

async function thumbnailKey(db: TestDb, id: string): Promise<string | null> {
  const [row] = await db.select({ key: file.thumbnailKey }).from(file).where(eq(file.id, id));
  return row!.key;
}

const openCard = (page: Page, title: string) => clickUntil(cardOf(page, title), previewOf(page, title));

/** Opens a 3D model's card and returns the pixels of the Thumbnail this takes. */
async function openForPicture(page: Page, request: APIRequestContext, stack: StackEnv, title: string) {
  await openCard(page, title);
  const inStrip = previewOf(page, title).getByRole('button', { name: `View ${title}` });
  await expect(inStrip.locator('img')).toBeVisible({ timeout: THUMBNAILS_TIMEOUT_MS });
  const bytes = await storedPicture(request, stack, inStrip.locator('img'));
  return sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

type Picture = Awaited<ReturnType<typeof openForPicture>>;

function expectSamePicture(picture: Picture, expected: Picture): void {
  expect(picture.info).toEqual(expected.info);
  let difference = 0;
  for (const [index, value] of picture.data.entries()) difference += Math.abs(value - expected.data[index]!);
  expect(difference / picture.data.length).toBeLessThan(1);
}

test('a 3D model from ShareX gets its Thumbnail when its owner opens it, once and without a reload', async ({
  workerPage,
  playwright,
  stack,
}) => {
  const title = `${uniquePrefix('pv-thumb-sharex')}.glb`;
  await withToken(workerPage, 'pv-thumb-token', async (key) => {
    const { status } = await sharexPost(
      playwright,
      stack.E2E_BASE_URL,
      { name: title, mimeType: 'application/octet-stream', buffer: readFileSync(corpusFile('cube.glb').path) },
      { bearer: key },
    );
    expect(status).toBe(200);
  });
  let sent = 0;
  workerPage.on('request', (request) => {
    if (isThumbnailCall(request)) sent++;
  });
  await openOwnFiles(workerPage, title, 1);
  await expect(cardOf(workerPage, title).locator('svg.lucide-box')).toBeVisible();

  await openCard(workerPage, title);
  const inStrip = previewOf(workerPage, title).getByRole('button', { name: `View ${title}` });
  await expect(inStrip.locator('img')).toBeVisible({ timeout: THUMBNAILS_TIMEOUT_MS });
  await workerPage.keyboard.press('Escape');
  await expect(previewOf(workerPage, title)).toBeHidden();
  await expectCardPicture(workerPage, title);
  expect(sent).toBe(1);

  await workerPage.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      document.documentElement.dataset.photographed = '';
      return original.apply(this, args);
    };
  });
  await openCard(workerPage, title);
  await expectModelLoaded(workerPage);
  // Longer than the first picture took from here.
  await workerPage.waitForTimeout(3_000);
  await expect(workerPage.locator('html')).not.toHaveAttribute('data-photographed');
  expect(sent).toBe(1);
});

test('the picture shows the default angle even if the User turns the 3D model meanwhile, and the drag goes on', async ({
  workerPage,
  workerRequest,
  request,
  stack,
}) => {
  const [untouched, turned] = await listCubes(workerPage, workerRequest, ['untouched', 'turned']);
  const expected = await openForPicture(workerPage, request, stack, untouched!.title);
  await workerPage.keyboard.press('Escape');

  // Grabs the 3D model before the app hears that it has loaded, and keeps dragging in every frame after.
  await workerPage.evaluate(() => {
    const grab = (event: Event) => {
      const viewer = event.target as HTMLElement;
      if (viewer.tagName !== 'MODEL-VIEWER') return;
      document.removeEventListener('load', grab, true);
      const input = viewer.shadowRoot!.querySelector('.userInput')!;
      let x = 0;
      const point = (type: string, buttons: number) =>
        input.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', buttons, clientX: x, clientY: x / 2 }));
      point('pointerdown', 1);
      let frames = 0;
      const drag = () => {
        x += 15;
        point('pointermove', 1);
        if (++frames < 20) requestAnimationFrame(drag);
        else {
          point('pointerup', 0);
          viewer.dataset.dragged = '';
        }
      };
      drag();
    };
    document.addEventListener('load', grab, true);
  });
  const picture = await openForPicture(workerPage, request, stack, turned!.title);

  await expect(workerPage.locator('model-viewer')).toHaveAttribute('data-dragged', '');
  expectSamePicture(picture, expected);

  const theta = () =>
    workerPage
      .locator('model-viewer')
      .evaluate((viewer) => (viewer as HTMLElement & { getCameraOrbit(): { theta: number } }).getCameraOrbit().theta);
  await expect.poll(async () => Math.abs(await theta())).toBeGreaterThan(0.1);
  await expectModelTurns(workerPage);
});

test('the picture shows the default angle on a device so slow that the viewer hints at turning meanwhile', async ({
  workerPage,
  workerRequest,
  request,
  stack,
}) => {
  const [quick, slow] = await listCubes(workerPage, workerRequest, ['quick', 'slow']);
  const expected = await openForPicture(workerPage, request, stack, quick!.title);
  await workerPage.keyboard.press('Escape');

  // The hint swings the camera. It starts right after loading instead of three seconds later, and frames come slowly.
  await workerPage.evaluate(() => {
    const slowDown = (event: Event) => {
      const viewer = event.target as HTMLElement & { interactionPromptThreshold: number };
      if (viewer.tagName !== 'MODEL-VIEWER') return;
      document.removeEventListener('load', slowDown, true);
      viewer.interactionPromptThreshold = 0;
      const nextFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => window.setTimeout(() => nextFrame(callback), 400);
    };
    document.addEventListener('load', slowDown, true);
  });
  const picture = await openForPicture(workerPage, request, stack, slow!.title);

  // The hint itself still comes, once the picture is taken.
  await expect(workerPage.locator('model-viewer .interaction-prompt')).toContainClass('visible', { timeout: THUMBNAILS_TIMEOUT_MS });
  expectSamePicture(picture, expected);
});

test('stepping on or closing right after a 3D model has loaded takes no picture of it', async ({ workerPage, workerRequest, db }) => {
  const [older, newer] = await listCubes(workerPage, workerRequest, ['older', 'newer']);
  const errors = pageErrors(workerPage);
  const pressOnLoad = (key: string) =>
    workerPage.evaluate((pressed) => {
      const press = (event: Event) => {
        if ((event.target as HTMLElement).tagName !== 'MODEL-VIEWER') return;
        document.removeEventListener('load', press, true);
        requestAnimationFrame(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, cancelable: true })));
      };
      document.addEventListener('load', press, true);
    }, key);

  await pressOnLoad('Escape');
  await cardOf(workerPage, newer!.title).click();
  await expect(workerPage.locator('model-viewer')).toBeVisible({ timeout: THUMBNAILS_TIMEOUT_MS });
  await expect(previewOf(workerPage, newer!.title)).toBeHidden({ timeout: THUMBNAILS_TIMEOUT_MS });

  await pressOnLoad('ArrowRight');
  await cardOf(workerPage, newer!.title).click();
  await expect(previewOf(workerPage, older!.title)).toBeVisible({ timeout: THUMBNAILS_TIMEOUT_MS });
  await expect.poll(() => thumbnailKey(db, older!.id), { timeout: THUMBNAILS_TIMEOUT_MS }).toContain(older!.id);

  expect(await thumbnailKey(db, newer!.id)).toBeNull();
  await expect(workerPage.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const [action, key] of [
  ['stepping on', 'ArrowRight'],
  ['closing', 'Escape'],
] as const) {
  test(`${action} while a 3D model still loads leaves it without a Thumbnail`, async ({ workerPage, workerRequest, db }) => {
    let sent = 0;
    workerPage.on('request', (request) => {
      if (isThumbnailCall(request)) sent++;
    });
    const [older, newer] = await listCubes(workerPage, workerRequest, ['older', 'newer']);
    const errors = pageErrors(workerPage);
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    await workerPage.route(/\.glb/, async (route) => {
      if (held++ === 0) await released;
      await route.continue();
    });

    await openCard(workerPage, newer!.title);
    await expect.poll(() => held, { timeout: THUMBNAILS_TIMEOUT_MS }).toBe(1);
    // The element itself, because it leaves the page before it has loaded.
    const removed = await workerPage.locator('model-viewer').elementHandle();
    await workerPage.keyboard.press(key);
    await expect(previewOf(workerPage, newer!.title)).toBeHidden();
    release();
    await expect
      .poll(() => removed!.evaluate((viewer) => (viewer as HTMLElement & { loaded: boolean }).loaded), { timeout: THUMBNAILS_TIMEOUT_MS })
      .toBe(true);

    // The next opening takes the older one's picture, after any the removed viewer could have taken.
    if (key === 'Escape') await openCard(workerPage, older!.title);
    await expect.poll(() => thumbnailKey(db, older!.id), { timeout: THUMBNAILS_TIMEOUT_MS }).toContain(older!.id);
    expect(await thumbnailKey(db, newer!.id)).toBeNull();
    expect(sent).toBe(1);
    await expect(workerPage.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('stepping on while the picture is sent leaves it on its own file', async ({ workerPage, workerRequest, db }) => {
  const prefix = uniquePrefix('pv-thumb-sent');
  const [notes, model] = await uploadOwnFiles(workerRequest, prefix, [corpusFile('notes.txt'), corpusFile('cube.glb')]);
  await openOwnFiles(workerPage, prefix, 2);
  const errors = pageErrors(workerPage);
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await workerPage.route('**/_serverFn/**', async (route) => {
    if (isThumbnailCall(route.request())) await released;
    await route.fallback();
  });

  const sending = workerPage.waitForRequest(isThumbnailCall, { timeout: THUMBNAILS_TIMEOUT_MS });
  await openCard(workerPage, model!.title);
  await sending;
  await workerPage.keyboard.press('ArrowRight');
  await expect(previewOf(workerPage, notes!.title)).toBeVisible();
  release();

  await expect(workerPage.getByRole('button', { name: `View ${model!.title}` }).locator('img')).toBeVisible();
  await expect(workerPage.getByRole('button', { name: `View ${notes!.title}` }).locator('img')).toHaveCount(0);
  expect(await thumbnailKey(db, model!.id)).toContain(model!.id);
  expect(await thumbnailKey(db, notes!.id)).toBeNull();
  await expect(workerPage.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a picture that cannot be sent leaves the icon, and the next opening tries again', async ({ workerPage, workerRequest }) => {
  const [cube] = await listCubes(workerPage, workerRequest, ['cube']);
  const allowCalls = await dropThumbnailCalls(workerPage);

  const refused = workerPage.waitForEvent('requestfailed', { predicate: isThumbnailCall, timeout: THUMBNAILS_TIMEOUT_MS });
  await openCard(workerPage, cube!.title);
  await refused;
  await workerPage.keyboard.press('Escape');
  await expect(previewOf(workerPage, cube!.title)).toBeHidden();
  await expect(cardOf(workerPage, cube!.title).locator('svg.lucide-box')).toBeVisible();
  await expect(workerPage.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);

  await allowCalls();
  await openCard(workerPage, cube!.title);
  await expectModelLoaded(workerPage);
  await workerPage.keyboard.press('Escape');
  await expectCardPicture(workerPage, cube!.title);
});

test('a viewer too small for a good picture takes none, and the next opening in a larger window does', async ({
  workerPage,
  workerRequest,
  db,
}) => {
  const [cube] = await listCubes(workerPage, workerRequest, ['cube']);
  const large = workerPage.viewportSize()!;
  let sent = 0;
  workerPage.on('request', (request) => {
    if (isThumbnailCall(request)) sent++;
  });

  await workerPage.setViewportSize({ width: 900, height: large.height });
  await openCard(workerPage, cube!.title);
  await expectModelLoaded(workerPage);
  // Longer than taking and sending a picture takes.
  await workerPage.waitForTimeout(3_000);
  expect(sent).toBe(0);
  expect(await thumbnailKey(db, cube!.id)).toBeNull();
  await workerPage.keyboard.press('Escape');
  await expect(previewOf(workerPage, cube!.title)).toBeHidden();
  await expect(cardOf(workerPage, cube!.title).locator('svg.lucide-box')).toBeVisible();

  await workerPage.setViewportSize(large);
  await openCard(workerPage, cube!.title);
  await expect.poll(() => thumbnailKey(db, cube!.id), { timeout: THUMBNAILS_TIMEOUT_MS }).toContain(cube!.id);
  await workerPage.keyboard.press('Escape');
  await expectCardPicture(workerPage, cube!.title);
});
