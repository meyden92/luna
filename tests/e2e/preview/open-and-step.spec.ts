import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { corpusFile } from '../fixtures/corpus';
import { test } from '../fixtures/test';
import { fileCards } from '../utils/files-screen';
import { clickUntil } from '../utils/hydration';
import { expectModelLoaded, expectModelTurns } from '../utils/model-viewer';
import { cardOf, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { galleryFileIds, previewCounter, previewOf } from '../utils/preview';

// Opening the Preview and walking through the gallery user's files, newest first.

const PAGE_SIZE = 30;

test('clicking a card opens the Preview on that file, Esc closes it', async ({ galleryPage, gallery }) => {
  const title = gallery.groups.flatMap((g) => g.files)[2]!.title;
  await galleryPage.goto('/dashboard');

  await clickUntil(cardOf(galleryPage, title), previewOf(galleryPage, title));
  await expect(previewOf(galleryPage, title).getByRole('heading', { level: 2, name: title })).toBeVisible();

  await galleryPage.keyboard.press('Escape');
  await expect(previewOf(galleryPage, title)).toBeHidden();
  await expect(cardOf(galleryPage, title)).toBeVisible();
});

test('the card menu opens without opening the Preview', async ({ galleryPage, gallery }) => {
  const title = gallery.groups.flatMap((g) => g.files)[0]!.title;
  await galleryPage.goto('/dashboard');
  const card = cardOf(galleryPage, title);
  await card.hover();
  await clickUntil(card.getByRole('button', { name: 'More actions' }), galleryPage.getByRole('menuitem', { name: 'Download' }));

  await expect(galleryPage.getByRole('dialog')).toHaveCount(0);
});

test('/dashboard?file=<id> opens that file directly, and closing clears the link', async ({ galleryPage, gallery, db }) => {
  const title = gallery.groups.flatMap((g) => g.files)[4]!.title;
  const id = (await galleryFileIds(db)).get(title)!;
  await galleryPage.goto(`/dashboard?file=${id}`);

  await expect(previewOf(galleryPage, title)).toBeVisible();
  await expect(previewCounter(galleryPage)).toContainText('5 /');

  await galleryPage.getByRole('button', { name: 'Close (Esc)' }).click();
  await expect(previewOf(galleryPage, title)).toBeHidden();
  await expect(galleryPage).not.toHaveURL(/file=/);
  await expect(fileCards(galleryPage).first()).toBeVisible();
});

test('a linked file that is not on the first page opens too', async ({ galleryPage, gallery, db }) => {
  const title = gallery.groups.flatMap((g) => g.files)[PAGE_SIZE * 2 + 3]!.title;
  const id = (await galleryFileIds(db)).get(title)!;
  await galleryPage.goto(`/dashboard?file=${id}`);

  await expect(previewOf(galleryPage, title)).toBeVisible();
});

test('next and previous walk the newest-first order, by button and by key, across the page boundary', async ({
  galleryPage,
  gallery,
  db,
}) => {
  const order = gallery.groups.flatMap((g) => g.files).map((f) => f.title);
  const id = (await galleryFileIds(db)).get(order[PAGE_SIZE - 3]!)!;
  await galleryPage.goto(`/dashboard?file=${id}`);
  await expect(previewOf(galleryPage, order[PAGE_SIZE - 3]!)).toBeVisible();
  // Standing within five files of the end of page one fetches page two.
  await expect(previewCounter(galleryPage)).toHaveText(`${PAGE_SIZE - 2} / ${PAGE_SIZE * 2}`);

  await galleryPage.getByRole('button', { name: 'Next file' }).click();
  await expect(previewOf(galleryPage, order[PAGE_SIZE - 2]!)).toBeVisible();
  await galleryPage.keyboard.press('ArrowRight');
  await expect(previewOf(galleryPage, order[PAGE_SIZE - 1]!)).toBeVisible();
  await expect(previewCounter(galleryPage)).toHaveText(`${PAGE_SIZE} / ${PAGE_SIZE * 2}`);

  // Item 30 to item 31.
  await galleryPage.keyboard.press('ArrowRight');
  await expect(previewOf(galleryPage, order[PAGE_SIZE]!)).toBeVisible();
  await expect(previewCounter(galleryPage)).toHaveText(`${PAGE_SIZE + 1} / ${PAGE_SIZE * 2}`);

  await galleryPage.getByRole('button', { name: 'Previous file' }).click();
  await expect(previewOf(galleryPage, order[PAGE_SIZE - 1]!)).toBeVisible();
  await galleryPage.keyboard.press('ArrowLeft');
  await expect(previewOf(galleryPage, order[PAGE_SIZE - 2]!)).toBeVisible();
});

test('the first file has no previous button and the last loaded file has no next until more loads', async ({
  galleryPage,
  gallery,
  db,
}) => {
  const order = gallery.groups.flatMap((g) => g.files).map((f) => f.title);
  const id = (await galleryFileIds(db)).get(order[0]!)!;
  await galleryPage.goto(`/dashboard?file=${id}`);

  await expect(previewOf(galleryPage, order[0]!)).toBeVisible();
  await expect(galleryPage.getByRole('button', { name: 'Previous file' })).toHaveCount(0);
  await expect(galleryPage.getByRole('button', { name: 'Next file' })).toBeVisible();
  await galleryPage.keyboard.press('ArrowLeft');
  await expect(previewOf(galleryPage, order[0]!)).toBeVisible();
});

test('closing returns to the list where it was', async ({ galleryPage, gallery }) => {
  const order = gallery.groups.flatMap((g) => g.files).map((f) => f.title);
  const title = order[PAGE_SIZE - 4]!;
  await galleryPage.goto('/dashboard');
  await expect(fileCards(galleryPage)).toHaveCount(PAGE_SIZE);
  await cardOf(galleryPage, title).scrollIntoViewIfNeeded();
  await clickUntil(cardOf(galleryPage, title), previewOf(galleryPage, title));
  // Read under the open Preview: a click Playwright has to retry re-aligns the card first, which scrolls the list.
  const scrollBefore = await galleryPage.evaluate(() => window.scrollY);
  expect(scrollBefore).toBeGreaterThan(0);

  await galleryPage.keyboard.press('ArrowRight');
  await galleryPage.keyboard.press('Escape');
  await expect(galleryPage.getByRole('dialog')).toHaveCount(0);

  await expect.poll(() => galleryPage.evaluate(() => window.scrollY)).toBeGreaterThan(scrollBefore * 0.9);
  await expect(cardOf(galleryPage, title)).toBeInViewport();
});

test.describe('a 3D model on the stage', () => {
  /** Opens the Preview on a 3D model of the User's own, between a newer and an older file. */
  async function openModelBetween(page: Page, request: APIRequestContext) {
    const prefix = uniquePrefix('pv-3d');
    const [older, model] = await uploadOwnFiles(request, prefix, [
      corpusFile('notes.txt'),
      corpusFile('cube.glb'),
      corpusFile('data.json'),
    ]);
    await openOwnFiles(page, prefix, 3);
    await clickUntil(cardOf(page, model!.title), previewOf(page, model!.title));
    await expectModelLoaded(page);
    return { older: previewOf(page, older!.title), model: previewOf(page, model!.title), card: cardOf(page, model!.title) };
  }

  /** The middle of the 3D model, and a point on the stage left of it, clear of the controls. */
  async function pointsOnStage(page: Page) {
    const box = (await page.locator('model-viewer').boundingBox())!;
    return {
      onModel: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      beside: { x: box.x - 20, y: box.y + box.height / 4 },
    };
  }

  const fieldOfView = (page: Page) =>
    page.locator('model-viewer').evaluate((viewer: HTMLElement & { getFieldOfView(): number }) => viewer.getFieldOfView());

  /** Checks that `act` turns the 3D model. The camera also moves by itself, so only a move put down to the user counts. */
  async function expectTurnedBy(page: Page, act: () => Promise<unknown>) {
    const viewer = page.locator('model-viewer');
    await viewer.evaluate((element) => {
      delete element.dataset.turnedByUser;
      element.addEventListener('camera-change', (event) => {
        if ((event as CustomEvent<{ source: string }>).detail.source === 'user-interaction') element.dataset.turnedByUser = '';
      });
    });
    await act();
    await expect(viewer).toHaveAttribute('data-turned-by-user', '');
  }
  // `toBeFocused` looks inside the element's shadow root, so it never holds for the element itself.
  const modelHasFocus = (page: Page) => page.evaluate(() => document.activeElement?.tagName === 'MODEL-VIEWER');

  test('the wheel zooms the 3D model and steps beside it', async ({ workerPage, workerRequest }) => {
    const { older, model } = await openModelBetween(workerPage, workerRequest);
    const { onModel, beside } = await pointsOnStage(workerPage);
    const before = await fieldOfView(workerPage);

    await workerPage.mouse.move(onModel.x, onModel.y);
    await workerPage.mouse.wheel(0, -300);
    await expect.poll(() => fieldOfView(workerPage)).toBeLessThan(before - 1);
    await expect(model).toBeVisible();

    await workerPage.mouse.move(beside.x, beside.y);
    await workerPage.mouse.wheel(0, 300);
    await expect(older).toBeVisible();
  });

  test('arrow keys turn the 3D model while it has focus and step otherwise', async ({ workerPage, workerRequest }) => {
    const { older, model } = await openModelBetween(workerPage, workerRequest);
    const { onModel } = await pointsOnStage(workerPage);

    await workerPage.mouse.click(onModel.x, onModel.y);
    await expectTurnedBy(workerPage, () => workerPage.keyboard.press('ArrowRight'));
    await expect(model).toBeVisible();

    // The Preview's other keys work from the 3D model too.
    await workerPage.keyboard.press('x');
    const select = model.getByRole('button', { name: 'Select file' });
    await expect(select).toHaveAttribute('aria-pressed', 'true');

    await select.click();
    await workerPage.keyboard.press('ArrowRight');
    await expect(older).toBeVisible();
  });

  test('Escape closes with and without focus on the 3D model', async ({ workerPage, workerRequest }) => {
    const { model, card } = await openModelBetween(workerPage, workerRequest);
    await workerPage.keyboard.press('Escape');
    await expect(model).toBeHidden();

    await card.click();
    await expectModelLoaded(workerPage);
    // The locator waits for the opening animation, which takes clicks away from the page.
    await workerPage.locator('model-viewer').click();
    await expect.poll(() => modelHasFocus(workerPage)).toBe(true);
    await workerPage.keyboard.press('Escape');
    await expect(model).toBeHidden();
  });

  test('a click or a drag on the 3D model keeps the Preview open, a click beside it closes', async ({ workerPage, workerRequest }) => {
    const { model } = await openModelBetween(workerPage, workerRequest);
    const { onModel, beside } = await pointsOnStage(workerPage);

    await workerPage.mouse.click(onModel.x, onModel.y);
    await expectModelTurns(workerPage);
    // Let go beside the model.
    await workerPage.mouse.move(onModel.x, onModel.y);
    await workerPage.mouse.down();
    await workerPage.mouse.move(beside.x, beside.y, { steps: 5 });
    await workerPage.mouse.up();
    await expect(model).toBeVisible();

    await workerPage.mouse.click(beside.x, beside.y);
    await expect(model).toBeHidden();
  });

  test('Tab stays in the Preview from the 3D model', async ({ workerPage, workerRequest }) => {
    const { model } = await openModelBetween(workerPage, workerRequest);
    const { onModel } = await pointsOnStage(workerPage);

    await workerPage.mouse.click(onModel.x, onModel.y);
    await expect.poll(() => modelHasFocus(workerPage)).toBe(true);
    await workerPage.keyboard.press('Shift+Tab');
    await expect.poll(() => modelHasFocus(workerPage)).toBe(false);
    expect(await model.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
  });

  test('stepping on or closing while a 3D model loads shows the right file and no error', async ({ workerPage, workerRequest }) => {
    const errors: string[] = [];
    workerPage.on('pageerror', (error) => errors.push(error.message));
    const prefix = uniquePrefix('pv-3d-loading');
    const cube = corpusFile('cube.glb');
    const titles = ['first', 'second'].map((name) => `${prefix} ${name}.glb`);
    for (const title of titles) await uploadOwnFiles(workerRequest, prefix, [cube], { titleFor: () => title });
    const [older, newer] = titles.map((title) => previewOf(workerPage, title));

    // The first request for a 3D model hangs until released; later ones answer.
    const held: (() => Promise<void>)[] = [];
    let hold = true;
    await workerPage.route(/\.glb/, async (route) => {
      if (hold) held.push(() => route.continue().catch(() => undefined));
      else await route.continue();
    });
    const releaseHeld = () => Promise.all(held.splice(0).map((release) => release()));

    await openOwnFiles(workerPage, prefix, 2);
    await clickUntil(cardOf(workerPage, titles[1]!), newer!);
    await expect.poll(() => held.length, { timeout: 30_000 }).toBeGreaterThan(0);
    hold = false;
    await workerPage.keyboard.press('ArrowRight');
    await expect(older!).toBeVisible();
    await releaseHeld();
    await expectModelLoaded(workerPage);
    await expect(workerPage.locator('model-viewer')).toHaveJSProperty('alt', titles[0]!);

    hold = true;
    await workerPage.keyboard.press('ArrowLeft');
    await expect(newer!).toBeVisible();
    await expect(workerPage.locator('model-viewer')).toHaveJSProperty('alt', titles[1]!);
    await workerPage.keyboard.press('Escape');
    await expect(newer!).toBeHidden();
    await releaseHeld();
    await expect(cardOf(workerPage, titles[1]!)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test.describe('by touch', () => {
    test.use({ hasTouch: true });

    /** One finger moving 200 px to the left. Playwright's touchscreen only taps. */
    async function swipeLeft(page: Page, from: { x: number; y: number }) {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      await touch('touchStart', [from]);
      for (let moved = 20; moved <= 200; moved += 20) await touch('touchMove', [{ x: from.x - moved, y: from.y }]);
      await touch('touchEnd', []);
      await cdp.detach();
    }

    test('a swipe turns the 3D model and steps beside it', async ({ workerPage, workerRequest }) => {
      const { older, model } = await openModelBetween(workerPage, workerRequest);
      const { onModel } = await pointsOnStage(workerPage);

      await expectTurnedBy(workerPage, () => swipeLeft(workerPage, onModel));
      await expect(model).toBeVisible();

      // The strip of stage above the 3D model.
      const box = (await workerPage.locator('model-viewer').boundingBox())!;
      await swipeLeft(workerPage, { x: onModel.x, y: box.y / 2 });
      await expect(older).toBeVisible();
    });
  });
});
