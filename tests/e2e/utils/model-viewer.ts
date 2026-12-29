import { readFileSync } from 'node:fs';
import { expect, type FrameLocator, type Page } from '@playwright/test';
import { corpusFile } from '../fixtures/corpus';

/** The parts of the `<model-viewer>` element specs read. */
type ViewerElement = HTMLElement & { loaded: boolean; inputSensitivity: number; turnedByUser?: boolean };

/** Its script (three.js, 1 MB) loads on demand, then WebGL starts up without a GPU. */
const LOAD_TIMEOUT_MS = 30_000;

/** Waits until the 3D model on the page is loaded, its spinner is gone and it can be moved. */
export async function expectModelLoaded(page: Page | FrameLocator): Promise<void> {
  const viewer = page.locator('model-viewer');
  await expect(viewer).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  await expect.poll(() => viewer.evaluate((element: ViewerElement) => element.loaded), { timeout: LOAD_TIMEOUT_MS }).toBe(true);
  // `loaded` is true before the first frame is drawn, and the spinner stays until after it.
  await expect(page.getByRole('status', { name: 'Loading' })).toHaveCount(0, { timeout: LOAD_TIMEOUT_MS });
  // The 3D model holds still while the Preview takes its Thumbnail.
  await expect.poll(() => viewer.evaluate((element: ViewerElement) => element.inputSensitivity), { timeout: LOAD_TIMEOUT_MS }).toBe(1);
}

/** Checks that `act` turns the 3D model. The camera also moves by itself, so only a move it puts down to the user counts. */
export async function expectTurnedBy(page: Page, act: () => Promise<unknown>): Promise<void> {
  const viewer = page.locator('model-viewer');
  await viewer.evaluate((element: ViewerElement) => {
    element.turnedByUser = false;
    element.addEventListener('camera-change', (event) => {
      if ((event as CustomEvent<{ source: string }>).detail.source === 'user-interaction') element.turnedByUser = true;
    });
  });
  await act();
  await expect(viewer).toHaveJSProperty('turnedByUser', true);
}

/** Drags across the 3D model as a visitor would and checks that the camera went around it. */
export async function expectModelTurns(page: Page): Promise<void> {
  const box = (await page.locator('model-viewer').boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await expectTurnedBy(page, async () => {
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await page.mouse.move(middle.x + 100, middle.y, { steps: 5 });
    await page.mouse.up();
  });
}

/** Remembers the page's WebGL contexts, so `loseWebGl` can take them away. Call it before opening the file. */
export async function trackWebGl(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const contexts: WebGL2RenderingContext[] = [];
    Object.assign(window, { webGlContexts: contexts });
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context = Reflect.apply(original, this, args);
      if (context instanceof WebGL2RenderingContext) contexts.push(context);
      return context;
    } as typeof original;
  });
}

/** Loses every WebGL context as a GPU reset would and resolves once the viewer has been told; `restore` brings them back. */
export async function loseWebGl(page: Page, options: { restore: boolean }): Promise<void> {
  await page.locator('model-viewer').evaluate(async (element, restore) => {
    const { webGlContexts } = window as unknown as { webGlContexts: WebGL2RenderingContext[] };
    const extensions = webGlContexts.map((context) => context.getExtension('WEBGL_lose_context'));
    const told = new Promise((resolve) => element.addEventListener('error', resolve, { once: true }));
    for (const extension of extensions) extension?.loseContext();
    await told;
    if (restore) for (const extension of extensions) extension?.restoreContext();
  }, options.restore);
}

/** The ways a 3D model cannot be shown. `apply` sets one up on a page that has not opened the file yet. */
export const MODEL_FAILURES: { name: string; apply: (page: Page) => Promise<unknown> }[] = [
  {
    name: 'a corrupt 3D model',
    apply: (page) =>
      page.route(/cube.*\.glb/, (route) =>
        route.fulfill({
          contentType: 'model/gltf-binary',
          headers: { 'access-control-allow-origin': '*' },
          body: readFileSync(corpusFile('cube.glb').path).subarray(0, 200),
        }),
      ),
  },
  {
    name: 'a refused cross-origin request',
    // The header names another origin, because Playwright adds it to a response without one.
    apply: (page) =>
      page.route(/cube.*\.glb/, (route) =>
        route.fulfill({
          contentType: 'model/gltf-binary',
          headers: { 'access-control-allow-origin': 'https://elsewhere.test' },
          body: readFileSync(corpusFile('cube.glb').path),
        }),
      ),
  },
  {
    name: 'a browser without WebGL',
    apply: (page) =>
      page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
          return type.startsWith('webgl') ? null : Reflect.apply(original, this, [type, ...rest]);
        } as typeof original;
      }),
  },
];
