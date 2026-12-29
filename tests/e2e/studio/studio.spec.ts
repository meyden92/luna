import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { and, eq, inArray } from 'drizzle-orm';
import { generation, generationOutput } from '../../../src/db/schema/studio';
import { ACTIVE_GENERATION_STATUSES } from '../../../src/libs/studio/types';
import { corpusFile } from '../fixtures/corpus';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { fixtureUserId, workerRole } from '../fixtures/users';
import { MEDIA } from '../stack/fal-fake/catalog';
import type { StackEnv } from '../stack-env';
import { falRequestContaining, falRequests, falUploads, releaseFalRequest } from '../utils/fal-fake';
import { clickUntil } from '../utils/hydration';
import { expectCardPicture } from '../utils/model-thumbnails';
import { expectModelLoaded } from '../utils/model-viewer';
import { cardOf, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { previewOf } from '../utils/preview';
import { historyEntry, openStudio, type SeededModel, seedStudioModel } from '../utils/studio';

// The Studio screen as a User sees it, against the fake fal service. Each test
// seeds its own Categories and Models (they are global) and finds its history
// entries by the Model's unique name; the worker user runs every Generation.

const FINISH_TIMEOUT_MS = 30_000;

async function generate(page: Page, prompt: string) {
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Generate' }).click();
}

async function expectDone(page: Page, model: SeededModel) {
  await expect(historyEntry(page, model).getByText('Done')).toBeVisible({ timeout: FINISH_TIMEOUT_MS });
}

test('a User generates an image and sees it in the history, also at phone width', async ({ workerPage, db, stack, bucket }) => {
  const model = await seedStudioModel(db, stack, { label: 'Bilder', endpointId: 'fake/image' });
  const prompt = uniquePrefix('a lighthouse');

  await openStudio(workerPage, model);
  await expect(workerPage.getByRole('button', { name: model.categoryName })).toHaveAttribute('aria-pressed', 'true');
  await expect(workerPage.getByTestId('studio-estimate')).toHaveText('≈ 0.03 $');
  await expect(workerPage.getByTestId('studio-budget')).toHaveText(/ \$ spent, unlimited$/);
  await generate(workerPage, prompt);

  const entry = historyEntry(workerPage, model);
  await expect(entry).toContainText(prompt);
  await expectDone(workerPage, model);
  await expect(entry).toContainText('≈ 0.03 $');
  await expect(entry).toContainText('expires in 7 days');

  // The Output was copied from the fake into our storage, byte for byte.
  const [stored] = await db
    .select({
      s3Key: generationOutput.s3Key,
      mediaKind: generationOutput.mediaKind,
      contentType: generationOutput.contentType,
      width: generationOutput.width,
      height: generationOutput.height,
    })
    .from(generationOutput)
    .innerJoin(generation, eq(generation.id, generationOutput.generationId))
    .where(eq(generation.modelId, model.id));
  expect(stored).toMatchObject({ mediaKind: 'image', contentType: 'image/png', width: 128, height: 128 });
  const object = await bucket.client.send(new GetObjectCommand({ Bucket: bucket.name, Key: stored!.s3Key }));
  const fixture = Buffer.from(await (await fetch(`${stack.E2E_FAL_URL}/media/${MEDIA.image.name}`)).arrayBuffer());
  expect(Buffer.from(await object.Body!.transformToByteArray()).equals(fixture)).toBe(true);
  await expect(entry.getByRole('img', { name: 'Output 1' })).toBeVisible();
  await entry.getByRole('button', { name: 'Open Output 1 full size' }).click();
  await expect(workerPage.getByRole('dialog', { name: 'Output 1' }).getByRole('img')).toBeVisible();
  await workerPage.keyboard.press('Escape');

  // Below 768 px the history follows the form.
  await workerPage.setViewportSize({ width: 375, height: 812 });
  await openStudio(workerPage, model);
  const form = await workerPage.getByRole('button', { name: 'Generate' }).boundingBox();
  const history = await workerPage.getByRole('region', { name: 'History' }).boundingBox();
  expect(history!.y).toBeGreaterThan(form!.y);
  expect(history!.x).toBeLessThan(form!.x + form!.width);
  await generate(workerPage, `${prompt} again`);
  await expect(historyEntry(workerPage, model)).toContainText(`${prompt} again`);
  await expectDone(workerPage, model);
});

test('the History category filter shows a long Category name whole, clear of the checkmark, also at phone width', async ({
  workerPage,
  db,
  stack,
}) => {
  // Longer than the filter's own "All categories", and than a phone is wide, where the name has to wrap.
  const model = await seedStudioModel(db, stack, {
    label: 'A Category whose name is long enough to fill a phone',
    endpointId: 'fake/image',
  });
  const filter = workerPage.getByRole('combobox', { name: 'Filter by category' });
  const options = workerPage.getByRole('listbox');
  const option = options.getByRole('option', { name: model.categoryName });
  const name = option.getByText(model.categoryName);
  /** Opens the filter and returns the list's box. The list scales in, so boxes are final only once its transitions are over. */
  const openFilter = async () => {
    await filter.click();
    await options.evaluate(async (list) => {
      // The transitions start only when this goes, a few frames after the list is there.
      while (list.closest('[data-starting-style]')) await new Promise((resolve) => requestAnimationFrame(resolve));
      for (let element: Element | null = list; element; element = element.parentElement) {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
      }
    });
    return (await options.boundingBox())!;
  };

  for (const width of [1280, 375]) {
    await workerPage.setViewportSize({ width, height: 812 });
    await openStudio(workerPage, model);

    let list = await openFilter();
    let text = (await name.boundingBox())!;
    expect(text.x, `name inside the list at ${width} px`).toBeGreaterThanOrEqual(list.x);
    expect(text.x + text.width, `name inside the list at ${width} px`).toBeLessThanOrEqual(list.x + list.width);

    await option.click();
    list = await openFilter();
    await expect(option).toHaveAttribute('aria-selected', 'true');
    text = (await name.boundingBox())!;
    const checkmark = (await option.locator('svg').boundingBox())!;
    expect(text.x + text.width, `name left of the checkmark at ${width} px`).toBeLessThanOrEqual(checkmark.x);
    expect(checkmark.x + checkmark.width, `checkmark inside the list at ${width} px`).toBeLessThanOrEqual(list.x + list.width);
  }
});

test('Again draws a new seed, and Use settings fills the form, also after the Output expired', async ({ workerPage, db, stack }) => {
  const model = await seedStudioModel(db, stack, {
    label: 'Seeded',
    endpointId: 'fake/image',
    fields: (fields) => fields.map((field) => (field.name === 'seed' ? { ...field, mode: 'shown' } : field)),
  });
  const prompt = uniquePrefix('a red fox');

  await openStudio(workerPage, model);
  await workerPage.getByLabel('Seed', { exact: true }).fill('42');
  await generate(workerPage, prompt);
  await expectDone(workerPage, model);
  const [first] = await db.select({ id: generation.id }).from(generation).where(eq(generation.modelId, model.id));

  await historyEntry(workerPage, model).getByRole('button', { name: 'Again' }).click();
  await expect(workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name })).toHaveCount(2);
  await expectDone(workerPage, model);
  await expect.poll(async () => (await falRequests(stack)).filter((request) => request.input.prompt === prompt).length).toBe(2);
  const seeds = (await falRequests(stack)).filter((request) => request.input.prompt === prompt).map((request) => request.input.seed);
  expect(seeds).toContain(42);
  expect(seeds.find((seed) => seed !== 42)).toEqual(expect.any(Number));

  // The sweep's work, done directly: the first Generation's Output is gone.
  await db
    .update(generationOutput)
    .set({ expiredAt: new Date() })
    .where(inArray(generationOutput.generationId, [first!.id]));
  await openStudio(workerPage, model);
  const expired = workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name }).last();
  await expect(expired.getByText('Output expired').first()).toBeVisible();

  await workerPage.getByRole('textbox', { name: 'Prompt', exact: true }).fill('something else');
  await expired.getByRole('button', { name: 'Use settings' }).click();
  await expect(workerPage.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue(prompt);
  await expect(workerPage.getByLabel('Seed', { exact: true })).toHaveValue('42');

  await expired.getByRole('button', { name: 'Again' }).click();
  await expect(workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name })).toHaveCount(3);
});

test('Use settings brings the form back into view at phone width', async ({ workerPage, db, stack }) => {
  const model = await seedStudioModel(db, stack, { label: 'Handy', endpointId: 'fake/image' });
  const prompt = uniquePrefix('a tide pool');

  // Short enough that the history starts below the fold.
  await workerPage.setViewportSize({ width: 375, height: 500 });
  await openStudio(workerPage, model);
  await generate(workerPage, prompt);
  await expectDone(workerPage, model);

  const promptField = workerPage.getByRole('textbox', { name: 'Prompt', exact: true });
  await promptField.fill('something else');
  const useSettings = historyEntry(workerPage, model).getByRole('button', { name: 'Use settings' });
  await useSettings.scrollIntoViewIfNeeded();
  await expect(promptField).not.toBeInViewport();
  await useSettings.click();
  await expect(promptField).toHaveValue(prompt);
  await expect(promptField).toBeInViewport();
});

test('Continue with … offers only Categories that take images and attaches the Output to the video Model', async ({
  workerPage,
  db,
  stack,
}) => {
  const image = await seedStudioModel(db, stack, { label: 'Stills', endpointId: 'fake/image' });
  const video = await seedStudioModel(db, stack, { label: 'Animate', endpointId: 'fake/video', icon: 'Video' });
  const audio = await seedStudioModel(db, stack, { label: 'Sounds', endpointId: 'fake/audio', icon: 'AudioLines' });
  const prompt = uniquePrefix('a paper boat');

  await openStudio(workerPage, image);
  await generate(workerPage, prompt);
  await expectDone(workerPage, image);

  await historyEntry(workerPage, image).getByRole('button', { name: 'Continue with…' }).click();
  const menu = workerPage.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: video.categoryName })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: audio.categoryName })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: image.categoryName })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: video.categoryName }).click();

  await expect(workerPage).toHaveURL(new RegExp(`category=${video.categoryId}`));
  await expect(workerPage.getByRole('heading', { name: video.name })).toBeVisible();
  await expect(workerPage.getByText('Studio Output')).toBeVisible();
  await expect(workerPage.getByTestId('studio-estimate')).toHaveText('≈ 0.50 $');
  const videoPrompt = `${prompt} sails away`;
  await generate(workerPage, videoPrompt);
  await expectDone(workerPage, video);

  const request = await falRequestContaining(stack, videoPrompt);
  const upload = (await falUploads(stack)).find((entry) => entry.file_url === request.input.image_url);
  expect(upload).toMatchObject({ content_type: 'image/png' });
  await expect(historyEntry(workerPage, video).locator('video')).toHaveAttribute('src', /.+/);

  // The media kind filter narrows the history to videos.
  await workerPage.getByRole('group', { name: 'Filter by media kind' }).getByRole('button', { name: 'Video' }).click();
  await expect(workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: image.name })).toHaveCount(0);
  await expect(historyEntry(workerPage, video)).toBeVisible();
});

test('audio plays inline', async ({ workerPage, db, stack }) => {
  const audio = await seedStudioModel(db, stack, { label: 'Tones', endpointId: 'fake/audio', icon: 'AudioLines' });

  await openStudio(workerPage, audio);
  await generate(workerPage, uniquePrefix('a bell'));
  await expectDone(workerPage, audio);
  await expect(historyEntry(workerPage, audio).locator('audio')).toHaveAttribute('src', /.+/);
});

/** Generates a 3D model from a file picked from the User's Files. */
async function generateMesh(workerPage: Page, workerRequest: APIRequestContext, db: TestDb, stack: StackEnv): Promise<SeededModel> {
  const mesh = await seedStudioModel(db, stack, { label: 'Meshes', endpointId: 'fake/3d', icon: 'Box' });
  const prefix = uniquePrefix('studio-input');
  const [picked] = await uploadOwnFiles(workerRequest, prefix, [corpusFile('icon-small.png')]);

  await openStudio(workerPage, mesh);
  await workerPage.getByRole('button', { name: 'Choose…' }).click();
  const picker = workerPage.getByRole('dialog', { name: 'Choose files' });
  await picker.getByRole('button', { name: picked!.title }).click();
  await picker.getByRole('button', { name: 'Use 1 file' }).click();
  await expect(workerPage.getByText('From your Files', { exact: true })).toBeVisible();
  await workerPage.getByRole('button', { name: 'Generate' }).click();
  await expectDone(workerPage, mesh);
  return mesh;
}

test('a 3D model made from a picked file renders inline, and in the Preview once saved to Files, which gives it its Thumbnail', async ({
  workerPage,
  workerRequest,
  db,
  stack,
}) => {
  const mesh = await generateMesh(workerPage, workerRequest, db, stack);
  // The viewer follows "Done": its script (three.js, 1 MB) loads on demand, then WebGL starts up without a GPU.
  const entry = historyEntry(workerPage, mesh);
  await expect(entry.locator('model-viewer')).toBeVisible({ timeout: FINISH_TIMEOUT_MS });

  await entry.getByRole('button', { name: 'Save to Files' }).click();
  await expect(entry.getByRole('link', { name: 'Saved to Files' })).toBeVisible();
  await openOwnFiles(workerPage, mesh.name, 1);
  const title = `${mesh.name} 1.glb`;
  await clickUntil(cardOf(workerPage, title), previewOf(workerPage, title));
  await expectModelLoaded(workerPage);
  await workerPage.keyboard.press('Escape');
  await expectCardPicture(workerPage, title);
});

test('a [slow] Generation is cancelled, and the active limit is refused inline', async ({ workerPage, db, stack }, testInfo) => {
  const model = await seedStudioModel(db, stack, { label: 'Slow', endpointId: 'fake/image' });
  const prompt = `${uniquePrefix('slow')} [slow]`;

  // This test fills every slot itself, and the one before it on this worker may have left a Generation running.
  const userId = await fixtureUserId(db, workerRole(testInfo.parallelIndex));
  const active = () =>
    db
      .select({ id: generation.id })
      .from(generation)
      .where(and(eq(generation.userId, userId), inArray(generation.status, ACTIVE_GENERATION_STATUSES)));
  await expect.poll(async () => (await active()).length, { timeout: FINISH_TIMEOUT_MS }).toBe(0);

  try {
    await openStudio(workerPage, model);
    const entries = workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name });
    for (const n of [1, 2, 3]) {
      await generate(workerPage, `${prompt} ${n}`);
      // A prompt typed while the form locks for the one before is lost, and that one would be sent again.
      await expect(entries).toHaveCount(n);
    }

    await generate(workerPage, `${prompt} 4`);
    await expect(workerPage.getByRole('region', { name: 'Generate' }).getByRole('alert')).toHaveText(
      'You already have 3 Generations running. Wait for one to finish, or cancel one.',
    );

    for (const n of [1, 2, 3]) {
      const entry = entries.filter({ hasText: `${prompt} ${n}` });
      await expect(entry.getByText('Running')).toBeVisible({ timeout: FINISH_TIMEOUT_MS });
      await entry.getByRole('button', { name: 'Cancel' }).click();
      await expect(entry.getByText('Cancelled')).toBeVisible();
    }
    expect((await falRequests(stack)).filter((request) => String(request.input.prompt).startsWith(prompt)).every((r) => r.cancelled)).toBe(
      true,
    );
  } finally {
    // A [slow] request never finishes by itself: one left behind would hold a slot of this user for the rest of the run.
    const open = (await falRequests(stack)).filter(
      (request) => request.held && !request.cancelled && String(request.input.prompt).startsWith(prompt),
    );
    for (const request of open) await releaseFalRequest(stack, request.request_id);
  }
});

test('a [fail] Generation shows fal’s error and is retried', async ({ workerPage, db, stack }) => {
  const model = await seedStudioModel(db, stack, { label: 'Failing', endpointId: 'fake/image' });
  const prompt = `${uniquePrefix('broken')} [fail]`;

  await openStudio(workerPage, model);
  await generate(workerPage, prompt);
  const entry = historyEntry(workerPage, model);
  await expect(entry.getByText('Failed', { exact: true })).toBeVisible({ timeout: FINISH_TIMEOUT_MS });
  await expect(entry).toContainText('The fake failed this request');

  await entry.getByRole('button', { name: 'Retry' }).click();
  await expect(workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name })).toHaveCount(2);
  await expect.poll(async () => (await falRequests(stack)).filter((request) => request.input.prompt === prompt).length).toBe(2);
});

// fal reports a content-checker rejection only on the result URL; its status says COMPLETED without an error (#248).
test('a Generation fal’s content checker rejected shows as Failed with fal’s message', async ({ workerPage, db, stack }) => {
  const model = await seedStudioModel(db, stack, { label: 'Flagged', endpointId: 'fake/image' });

  await openStudio(workerPage, model);
  await generate(workerPage, `${uniquePrefix('flagged')} [flagged]`);
  const entry = historyEntry(workerPage, model);
  await expect(entry.getByText('Failed', { exact: true })).toBeVisible({ timeout: FINISH_TIMEOUT_MS });
  await expect(entry).toContainText('flagged by a content checker');
});

/** The model's only Output row, as stored. */
async function onlyOutput(db: TestDb, model: SeededModel) {
  const [row] = await db
    .select({ id: generationOutput.id, s3Key: generationOutput.s3Key, expiredAt: generationOutput.expiredAt })
    .from(generationOutput)
    .innerJoin(generation, eq(generation.id, generationOutput.generationId))
    .where(eq(generation.modelId, model.id));
  return row!;
}

test('a 3D model stays as it is when its Output gets a new address, and one that failed is loaded from there', async ({
  workerPage,
  workerRequest,
  db,
  stack,
}) => {
  test.slow();
  // The history also shows the 3D models of other tests, so requests are told apart by the object's key.
  const requested: string[] = [];
  workerPage.on('request', (request) => requested.push(decodeURIComponent(new URL(request.url()).pathname)));
  const requestsFor = (key: string) => requested.filter((path) => path.endsWith(`/${key}`)).length;
  // Moving the Output into Files gives it a new address.
  const saveToFiles = async (mesh: SeededModel) => {
    const { s3Key } = await onlyOutput(db, mesh);
    const entry = historyEntry(workerPage, mesh);
    await entry.getByRole('button', { name: 'Save to Files' }).click();
    await expect(entry.getByRole('link', { name: 'Saved to Files' })).toBeVisible();
    await expect.poll(async () => (await onlyOutput(db, mesh)).s3Key).not.toBe(s3Key);
    return { before: s3Key, after: (await onlyOutput(db, mesh)).s3Key };
  };

  const shown = await generateMesh(workerPage, workerRequest, db, stack);
  const viewer = historyEntry(workerPage, shown).locator('model-viewer');
  await expect(viewer).toHaveJSProperty('loaded', true, { timeout: FINISH_TIMEOUT_MS });
  const element = await viewer.elementHandle();
  const keys = await saveToFiles(shown);
  // Longer than a second viewer would take to ask for the 3D model.
  await workerPage.waitForTimeout(2_000);
  expect(await element!.evaluate((node) => node.isConnected)).toBe(true);
  expect(requestsFor(keys.before)).toBe(1);
  expect(requestsFor(keys.after)).toBe(0);

  await workerPage.route(/\.glb/, (route) => route.abort());
  const failed = await generateMesh(workerPage, workerRequest, db, stack);
  const entry = historyEntry(workerPage, failed);
  await expect(entry.getByText('This 3D model can’t be shown')).toBeVisible({ timeout: FINISH_TIMEOUT_MS });
  await workerPage.unroute(/\.glb/);
  await saveToFiles(failed);
  await expect(entry.locator('model-viewer')).toHaveJSProperty('loaded', true, { timeout: FINISH_TIMEOUT_MS });
  await expect(entry.getByText('This 3D model can’t be shown')).toHaveCount(0);
});

test('Save to Files moves the Output into Files', async ({ workerPage, db, stack, bucket }) => {
  const model = await seedStudioModel(db, stack, { label: 'Keeper', endpointId: 'fake/image' });

  await openStudio(workerPage, model);
  await generate(workerPage, uniquePrefix('a kept moon'));
  await expectDone(workerPage, model);
  const studioKey = (await onlyOutput(db, model)).s3Key;
  const entry = historyEntry(workerPage, model);
  await entry.getByRole('button', { name: 'Save to Files' }).click();
  await expect(workerPage.getByText('Saved to Files').first()).toBeVisible();
  await expect(entry.getByRole('link', { name: 'Saved to Files' })).toBeVisible();

  // Moved, not copied: the Output now points at the file's object, and its own is gone.
  await expect.poll(async () => (await onlyOutput(db, model)).s3Key).not.toBe(studioKey);
  await expect(bucket.client.send(new HeadObjectCommand({ Bucket: bucket.name, Key: studioKey }))).rejects.toThrow();

  await openOwnFiles(workerPage, model.name, 1);
  await expect(workerPage.getByRole('button', { name: `${model.name} 1.png`, exact: true })).toBeVisible();
});

test('Delete removes a Generation from the history and its Output from storage', async ({ workerPage, db, stack, bucket }) => {
  const model = await seedStudioModel(db, stack, { label: 'Discard', endpointId: 'fake/image' });

  await openStudio(workerPage, model);
  await generate(workerPage, uniquePrefix('a discarded idea'));
  await expectDone(workerPage, model);
  const output = await onlyOutput(db, model);

  await historyEntry(workerPage, model).getByRole('button', { name: 'Delete' }).click();
  await workerPage.getByRole('dialog', { name: 'Delete this Generation?' }).getByRole('button', { name: 'Confirm' }).click();
  await expect(workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name })).toHaveCount(0);
  await expect.poll(async () => (await onlyOutput(db, model)).expiredAt).not.toBeNull();
  await expect(bucket.client.send(new HeadObjectCommand({ Bucket: bucket.name, Key: output.s3Key }))).rejects.toThrow();
});

test('Again on a Generation whose upload fal deleted opens its settings to attach the file anew', async ({
  workerPage,
  db,
  stack,
  corpus,
}) => {
  const model = await seedStudioModel(db, stack, { label: 'Animate upload', endpointId: 'fake/video', icon: 'Video' });
  const prompt = uniquePrefix('a waving flag');

  await openStudio(workerPage, model);
  await workerPage.getByLabel('Image Url').setInputFiles(corpus.file('square-food.png').path);
  await generate(workerPage, prompt);
  await expectDone(workerPage, model);

  // fal keeps uploads for a day; here that day has passed.
  const [stored] = await db
    .select({ id: generation.id, formValues: generation.formValues })
    .from(generation)
    .where(eq(generation.modelId, model.id));
  const { id, formValues } = stored!;
  expect(formValues.image_url).toMatchObject({ source: 'url' });
  const expired = { ...(formValues.image_url as object), expiresAt: new Date(Date.now() - 1000).toISOString() };
  await db
    .update(generation)
    .set({ formValues: { ...formValues, image_url: expired } as typeof formValues })
    .where(eq(generation.id, id));

  await openStudio(workerPage, model);
  await workerPage.getByRole('textbox', { name: 'Prompt', exact: true }).fill('something else');
  await historyEntry(workerPage, model).getByRole('button', { name: 'Again' }).click();
  await expect(workerPage.getByText('A file uploaded for this Generation has expired. Attach it again.')).toBeVisible();
  await expect(workerPage.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue(prompt);
  await expect(workerPage.getByRole('region', { name: 'History' }).getByRole('article', { name: model.name })).toHaveCount(1);
});

test('a Generation finishing elsewhere raises a toast and the nav badge on /dashboard, cleared by viewing the history', async ({
  workerPage,
  db,
  stack,
}) => {
  const model = await seedStudioModel(db, stack, { label: 'Elsewhere', endpointId: 'fake/image' });
  const prompt = `${uniquePrefix('while away')} [slow]`;
  const studioLink = workerPage.getByRole('navigation').getByRole('link', { name: /^Studio/ });

  await openStudio(workerPage, model);
  await expect(studioLink).toHaveAccessibleName('Studio');
  await generate(workerPage, prompt);
  const request = await falRequestContaining(stack, prompt);
  await expect(historyEntry(workerPage, model).getByText('Running')).toBeVisible({ timeout: FINISH_TIMEOUT_MS });

  // The event stream connects after hydration; release only once the page opened it.
  const listening = workerPage.waitForRequest((sent) => sent.url().endsWith('/api/studio/events'));
  await workerPage.goto('/dashboard');
  await listening;
  await expect(studioLink).toHaveAccessibleName('Studio');
  await releaseFalRequest(stack, request.request_id);

  const toast = workerPage.locator('[data-sonner-toast]').filter({ hasText: 'Image ready' });
  await expect(toast).toContainText(model.name, { timeout: FINISH_TIMEOUT_MS });
  await expect(studioLink).toHaveAccessibleName(/^Studio\s*1 new$/);

  await toast.getByRole('button', { name: 'View' }).click();
  await expect(workerPage).toHaveURL(/\/studio/);
  await expect(studioLink).toHaveAccessibleName('Studio');
});
