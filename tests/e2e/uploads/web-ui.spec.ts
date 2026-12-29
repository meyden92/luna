import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import type { CorpusEntry } from '../fixtures/corpus';
import { test } from '../fixtures/test';
import { fileCards, scopeRow } from '../utils/files-screen';
import { clickUntil } from '../utils/hydration';
import {
  cubeVariant,
  expectCardPicture,
  glbPart,
  isThumbnailCall,
  THUMBNAILS_TIMEOUT_MS,
  uploadThroughSheet,
} from '../utils/model-thumbnails';
import { MODEL_FAILURES } from '../utils/model-viewer';
import { cardOf, createFolderThroughSidebar, folderIdOf, uniquePrefix } from '../utils/own-files';
import { previewOf } from '../utils/preview';
import { sizeLabel, storedFile, uploadFileInput } from '../utils/uploads';

// Uploading through the Upload sheet as the worker user: one file and several, into the
// no-folder Scope and a folder, public and private. Each file is checked where a user sees
// it (card, Preview) and in the bucket.

/** The corpus file as the picker hands it over, under a title no other test uses. */
const asPicked = (prefix: string, entry: CorpusEntry) => ({
  name: `${prefix} ${entry.name}`,
  mimeType: entry.mimeType,
  buffer: readFileSync(entry.path),
});

/** Opens the sheet from the nav's Upload button. */
async function openSheet(page: Page) {
  await page.goto('/dashboard');
  const heading = page.getByRole('heading', { name: 'Upload files' });
  await clickUntil(page.getByRole('button', { name: 'Upload', exact: true }).first(), heading);
  return page.getByRole('dialog', { name: 'Upload files' });
}

/** Narrows the Files screen to a spec's own files, like a user typing in the search box. */
async function search(page: Page, prefix: string, count: number) {
  await page.getByLabel('Search files').fill(prefix);
  await expect(fileCards(page)).toHaveCount(count);
}

/** Opens a file's Preview and returns its details panel. */
async function openPreview(page: Page, title: string) {
  await cardOf(page, title).click();
  const preview = previewOf(page, title);
  await expect(preview).toBeVisible();
  return preview.getByRole('complementary');
}

const detail = (panel: ReturnType<Page['locator']>, label: string) => panel.locator(`dt:text-is("${label}") + dd`);

test('one file uploaded from the sheet appears in Files with its size and dimensions, and its bytes are in the bucket', async ({
  workerPage,
  corpus,
  db,
  bucket,
}) => {
  const entry = corpus.file('landscape-photo.jpg');
  const prefix = uniquePrefix('web-one');
  const title = `${prefix} ${entry.name}`;
  await workerPage.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const sheet = await openSheet(workerPage);

  await uploadFileInput(workerPage).setInputFiles(asPicked(prefix, entry));
  await expect(sheet.getByText(title, { exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Upload 1 file' })).toBeEnabled();
  await sheet.getByRole('button', { name: 'Upload 1 file' }).click();

  await expect(workerPage.getByText('Uploaded · link copied')).toBeVisible();
  await expect(sheet).toBeHidden();
  await search(workerPage, prefix, 1);
  const panel = await openPreview(workerPage, title);
  await expect(detail(panel, 'Type')).toHaveText('JPG');
  await expect(detail(panel, 'Size')).toHaveText(sizeLabel(entry.size));
  await expect(detail(panel, 'Dimensions')).toHaveText(`${entry.dimensions!.width} × ${entry.dimensions!.height}`);

  const stored = await storedFile(db, bucket, title);
  expect(stored.bytes.equals(readFileSync(entry.path))).toBe(true);
  expect(stored.size).toBe(entry.size);
  expect(stored.contentType).toBe('image/jpeg');
  expect(stored.folderId).toBeNull();
  expect(stored.private).toBe(false);
  // The copied link is the file's view page, with the extension Discord needs to inline an image.
  const origin = new URL(workerPage.url()).origin;
  expect(await workerPage.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}/view/${stored.id}.jpg`);
});

test('several files at once land in the open folder, each of its kind', async ({ workerPage, corpus, db, bucket }) => {
  const prefix = uniquePrefix('web-many');
  const folder = `${prefix}-box`;
  const entries = [corpus.file('transparent-logo.png'), corpus.file('clip.mp4'), corpus.file('tone.mp3'), corpus.file('document.pdf')];
  await workerPage.goto('/dashboard');
  await createFolderThroughSidebar(workerPage, folder);
  await clickUntil(scopeRow(workerPage, folder), workerPage.getByRole('heading', { level: 1, name: folder }));

  // The sheet opens on the Scope the Files screen is showing.
  await workerPage.getByRole('button', { name: 'Upload', exact: true }).first().click();
  const sheet = workerPage.getByRole('dialog', { name: 'Upload files' });
  await expect(sheet.getByRole('combobox', { name: 'Folder' })).toHaveText(new RegExp(folder));
  await uploadFileInput(workerPage).setInputFiles(entries.map((entry) => asPicked(prefix, entry)));
  await sheet.getByRole('button', { name: 'Upload 4 files' }).click();

  await expect(workerPage.getByText('Uploaded 4 files')).toBeVisible();
  await expect(sheet).toBeHidden();
  await search(workerPage, prefix, 4);
  await expect(scopeRow(workerPage, folder)).toHaveAccessibleName(`${folder} 4`);

  for (const entry of entries) {
    const title = `${prefix} ${entry.name}`;
    const panel = await openPreview(workerPage, title);
    await expect(detail(panel, 'Size')).toHaveText(sizeLabel(entry.size));
    if (entry.dimensions && entry.kind === 'image') {
      await expect(detail(panel, 'Dimensions')).toHaveText(`${entry.dimensions.width} × ${entry.dimensions.height}`);
    }
    await workerPage.keyboard.press('Escape');
    await expect(previewOf(workerPage, title)).toBeHidden();

    const stored = await storedFile(db, bucket, title);
    expect(stored.bytes.equals(readFileSync(entry.path)), `${entry.name} bytes`).toBe(true);
    expect(stored.contentType).toBe(entry.mimeType);
    expect(stored.folderId).toBe(await folderIdOf(db, folder));
  }

  // The type filters tell the kinds apart.
  for (const [button, entry] of [
    ['Images', entries[0]],
    ['Video', entries[1]],
    ['Audio', entries[2]],
    ['Documents', entries[3]],
  ] as const) {
    await workerPage.getByRole('button', { name: button, exact: true }).click();
    await expect(fileCards(workerPage)).toHaveCount(1);
    await expect(cardOf(workerPage, `${prefix} ${entry!.name}`)).toBeVisible();
  }
});

test('files uploaded to Not in a folder stay out of folders', async ({ workerPage, corpus, db, bucket }) => {
  const prefix = uniquePrefix('web-root');
  const folder = `${prefix}-box`;
  await workerPage.goto('/dashboard');
  await createFolderThroughSidebar(workerPage, folder);

  await workerPage.getByRole('button', { name: 'Upload', exact: true }).first().click();
  const sheet = workerPage.getByRole('dialog', { name: 'Upload files' });
  const select = sheet.getByRole('combobox', { name: 'Folder' });
  await expect(select).toHaveText(/Not in a folder/);
  await uploadFileInput(workerPage).setInputFiles([asPicked(prefix, corpus.file('notes.txt')), asPicked(prefix, corpus.file('readme.md'))]);
  await sheet.getByRole('button', { name: 'Upload 2 files' }).click();

  await expect(workerPage.getByText('Uploaded 2 files')).toBeVisible();
  await search(workerPage, prefix, 2);
  await expect(scopeRow(workerPage, folder)).toHaveAccessibleName(`${folder} 0`);
  for (const name of ['notes.txt', 'readme.md']) {
    expect((await storedFile(db, bucket, `${prefix} ${name}`)).folderId, name).toBeNull();
  }
});

test('Only me uploads private, Anyone with the link uploads public', async ({ workerPage, corpus, db, bucket }) => {
  const prefix = uniquePrefix('web-vis');
  const entry = corpus.file('notes.txt');
  const privateTitle = `${prefix}-private ${entry.name}`;
  const publicTitle = `${prefix}-public ${entry.name}`;

  let sheet = await openSheet(workerPage);
  await expect(sheet.getByRole('button', { name: 'Anyone with the link' })).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: 'Only me' }).click();
  await expect(sheet.getByRole('button', { name: 'Only me' })).toHaveAttribute('aria-pressed', 'true');
  await uploadFileInput(workerPage).setInputFiles({ ...asPicked('', entry), name: privateTitle });
  await sheet.getByRole('button', { name: 'Upload 1 file' }).click();
  await expect(workerPage.getByText(/^Uploaded/)).toBeVisible();
  await expect(sheet).toBeHidden();

  // The sheet keeps the last choice; switching back to public is what a user would do.
  await workerPage.getByRole('button', { name: 'Upload', exact: true }).first().click();
  sheet = workerPage.getByRole('dialog', { name: 'Upload files' });
  await sheet.getByRole('button', { name: 'Anyone with the link' }).click();
  await uploadFileInput(workerPage).setInputFiles({ ...asPicked('', entry), name: publicTitle });
  await sheet.getByRole('button', { name: 'Upload 1 file' }).click();
  await expect(sheet).toBeHidden();

  await search(workerPage, prefix, 2);
  await expect(cardOf(workerPage, privateTitle).getByTitle('Private')).toBeVisible();
  await expect(cardOf(workerPage, publicTitle).getByTitle('Private')).toHaveCount(0);
  expect((await storedFile(db, bucket, privateTitle)).private).toBe(true);
  expect((await storedFile(db, bucket, publicTitle)).private).toBe(false);
});

test.describe('Thumbnails of uploaded 3D models', () => {
  test.describe.configure({ timeout: THUMBNAILS_TIMEOUT_MS * 2 });

  test('every 3D model of a batch shows its Thumbnail, framed whole, without a reload', async ({ workerPage, request, stack }) => {
    const prefix = uniquePrefix('glb-batch');
    const models = [
      // Padded, which makes it one of the User's largest files.
      glbPart(`${prefix} cube.glb`, cubeVariant({}, [0, 0, 0], 8 * 1024 * 1024)),
      glbPart(`${prefix} tiny.glb`, cubeVariant({ scale: [1e-5, 1e-5, 1e-5] })),
      glbPart(`${prefix} huge.glb`, cubeVariant({ scale: [1e5, 1e5, 1e5] })),
      glbPart(`${prefix} flat.glb`, cubeVariant({ scale: [4, 0.1, 4] })),
      glbPart(`${prefix} animated.glb`, cubeVariant({}, [50, 0, 0])),
    ];
    const warnings: string[] = [];
    workerPage.on('console', (message) => {
      if (/WebGL.*context|context.*lost/i.test(message.text())) warnings.push(message.text());
    });

    await uploadThroughSheet(workerPage, models);
    await search(workerPage, prefix, models.length);

    for (const { name } of models) {
      const picture = await expectCardPicture(workerPage, name);
      // The browser reaches the storage under a name that only it resolves.
      const { pathname } = new URL(await picture.evaluate((element) => (element as HTMLImageElement).src));
      const bytes = await (await request.get(`${stack.E2E_S3_ENDPOINT}${pathname}`)).body();
      const { data, info } = await sharp(bytes).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
      expect(Math.max(info.width, info.height), `${name} long edge`).toBe(800);
      const drawn = { left: info.width, right: -1, top: info.height, bottom: -1 };
      for (const [index, alpha] of data.entries()) {
        if (alpha < 128) continue;
        const [x, y] = [index % info.width, Math.floor(index / info.width)];
        drawn.left = Math.min(drawn.left, x);
        drawn.right = Math.max(drawn.right, x);
        drawn.top = Math.min(drawn.top, y);
        drawn.bottom = Math.max(drawn.bottom, y);
      }
      // Empty all round, so nothing is cut off, and large enough to recognise.
      expect(Math.min(drawn.left, drawn.top), `${name} margin`).toBeGreaterThan(0);
      expect(drawn.right, `${name} right edge`).toBeLessThan(info.width - 1);
      expect(drawn.bottom, `${name} bottom edge`).toBeLessThan(info.height - 1);
      expect(drawn.right - drawn.left, `${name} width`).toBeGreaterThan(info.width / 2);
    }
    expect(warnings).toEqual([]);
    await expect(workerPage.locator('model-viewer')).toHaveCount(0);

    // The filmstrip and the largest-files panel read the same key.
    await cardOf(workerPage, models[0]!.name).click();
    await expect(
      previewOf(workerPage, models[0]!.name)
        .getByRole('button', { name: `View ${models[0]!.name}` })
        .locator('img'),
    ).toBeVisible();
    await workerPage.goto('/settings/storage');
    await expect(workerPage.getByRole('row').filter({ hasText: models[0]!.name }).locator('img')).toBeVisible();
  });

  test('a 3D model that cannot be shown keeps its icon and does not hold up the next one', async ({ workerPage, corpus }) => {
    const prefix = uniquePrefix('glb-broken');
    const broken = glbPart(`${prefix} broken.glb`, readFileSync(corpus.file('cube.glb').path).subarray(0, 200));
    const good = glbPart(`${prefix} good.glb`);

    await uploadThroughSheet(workerPage, [broken, good]);
    await search(workerPage, prefix, 2);

    await expectCardPicture(workerPage, good.name);
    await expect(cardOf(workerPage, broken.name).locator('svg.lucide-box')).toBeVisible();
  });

  test('a 3D model given up on after a minute gets no Thumbnail when it loads after all', async ({ workerPage }) => {
    // The viewer reads the local file with `fetch`; the answer to the first one waits for `releaseModel`.
    await workerPage.addInitScript(() => {
      const original = window.fetch;
      let held = false;
      const holdFirst = async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await original(input, init);
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith('blob:') && !held) {
          held = true;
          await new Promise<void>((resolve) => Object.assign(window, { releaseModel: resolve }));
        }
        return response;
      };
      window.fetch = Object.assign(holdFirst, original);
    });
    await workerPage.clock.install();
    const sent: string[] = [];
    workerPage.on('request', (request) => {
      if (isThumbnailCall(request)) sent.push(request.url());
    });
    const prefix = uniquePrefix('glb-late');
    const late = glbPart(`${prefix} late.glb`);
    const next = glbPart(`${prefix} next.glb`);

    await uploadThroughSheet(workerPage, [late, next]);
    await search(workerPage, prefix, 2);
    await workerPage.waitForFunction(() => 'releaseModel' in window, undefined, { timeout: THUMBNAILS_TIMEOUT_MS });
    const viewer = await workerPage.locator('model-viewer').elementHandle();
    await workerPage.clock.fastForward(60_000);
    await expectCardPicture(workerPage, next.name);
    expect(sent).toHaveLength(1);

    await viewer!.evaluate(async (element) => {
      const loaded = new Promise((resolve) => element.addEventListener('load', resolve));
      (window as unknown as { releaseModel: () => void }).releaseModel();
      await loaded;
    });
    // Longer than taking and sending a picture needs.
    await workerPage.waitForTimeout(3_000);
    expect(sent).toHaveLength(1);
    await expect(cardOf(workerPage, late.name).locator('svg.lucide-box')).toBeVisible();
  });

  test('without WebGL the upload succeeds, the icon stays and the 3D model is not requested as a picture', async ({ workerPage }) => {
    await MODEL_FAILURES.find(({ name }) => name === 'a browser without WebGL')!.apply(workerPage);
    const requested: string[] = [];
    workerPage.on('request', (request) => {
      if (request.resourceType() === 'image') requested.push(request.url());
    });
    const failures: string[] = [];
    workerPage.on('console', (message) => {
      if (message.text().includes('Taking the Thumbnail of a 3D model failed')) failures.push(message.text());
    });
    const prefix = uniquePrefix('glb-flat');
    const models = [glbPart(`${prefix} one.glb`), glbPart(`${prefix} two.glb`)];

    await uploadThroughSheet(workerPage, models);
    await search(workerPage, prefix, models.length);

    await expect.poll(() => failures.length, { timeout: THUMBNAILS_TIMEOUT_MS }).toBeGreaterThanOrEqual(models.length);
    await expect(workerPage.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
    for (const { name } of models) {
      await expect(cardOf(workerPage, name).locator('svg.lucide-box')).toBeVisible();
      await expect(cardOf(workerPage, name).locator('img')).toHaveCount(0);
    }
    expect(requested.filter((url) => url.includes('.glb'))).toEqual([]);
  });
});
