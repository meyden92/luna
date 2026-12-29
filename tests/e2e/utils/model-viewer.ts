import { readFileSync } from 'node:fs';
import { expect, type FrameLocator, type Page } from '@playwright/test';
import { corpusFile } from '../fixtures/corpus';

/** The parts of the `<model-viewer>` element specs read. */
type ViewerElement = HTMLElement & { loaded: boolean; getCameraOrbit(): { theta: number } };

/** Its script (three.js, 1 MB) loads on demand, then WebGL starts up without a GPU. */
const LOAD_TIMEOUT_MS = 30_000;

/** Waits until the 3D model on the page is loaded and its spinner is gone. */
export async function expectModelLoaded(page: Page | FrameLocator): Promise<void> {
  const viewer = page.locator('model-viewer');
  await expect(viewer).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  await expect.poll(() => viewer.evaluate((element: ViewerElement) => element.loaded), { timeout: LOAD_TIMEOUT_MS }).toBe(true);
  await expect(page.getByRole('status', { name: 'Loading' })).toHaveCount(0);
}

/** Drags across the 3D model as a visitor would and checks that the camera went around it. */
export async function expectModelTurns(page: Page): Promise<void> {
  const viewer = page.locator('model-viewer');
  const angle = () => viewer.evaluate((element: ViewerElement) => element.getCameraOrbit().theta);
  const before = await angle();
  const box = (await viewer.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x + 100, middle.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await angle()) - before)).toBeGreaterThan(0.1);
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
    // Playwright adds the header to a response that lacks it, so it names another origin instead.
    apply: (page) =>
      page.route(/cube.*\.glb/, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': 'https://elsewhere.test' } });
      }),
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
