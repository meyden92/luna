import { expect } from '@playwright/test';
import { CORPUS } from '../fixtures/corpus';
import { test } from '../fixtures/test';
import { isThumbnailCall, THUMBNAILS_TIMEOUT_MS } from '../utils/model-thumbnails';
import { expectModelLoaded, expectModelTurns, MODEL_FAILURES } from '../utils/model-viewer';
import { galleryFileIds, previewOf } from '../utils/preview';
import { servedFile } from '../utils/served-files';

// What the Preview shows for each kind of file, using the gallery user's first copy of every corpus file.
// Images go on the stage, videos and audio play there, a 3D model can be turned; every other kind gets its extension.
// Anything but an image has the panel's Copy link as the primary action.

const MAX_TYPE_LABEL = 5;

const shownAs = (entry: (typeof CORPUS)[number]) =>
  entry.mimeType.startsWith('image/')
    ? 'an image'
    : entry.kind === 'video'
      ? 'a video player'
      : entry.kind === 'audio'
        ? 'an audio player'
        : entry.mimeType.startsWith('model/')
          ? 'a 3D model'
          : 'a file card';

for (const entry of CORPUS) {
  test(`${entry.name} is previewed as ${shownAs(entry)}`, async ({ galleryPage, db }) => {
    const id = (await galleryFileIds(db)).get(entry.name)!;
    await galleryPage.goto(`/dashboard?file=${id}`);
    const preview = previewOf(galleryPage, entry.name);
    await expect(preview).toBeVisible();
    const panel = preview.getByRole('complementary');
    await expect(panel.getByRole('heading', { level: 2, name: entry.name })).toBeVisible();

    if (entry.mimeType.startsWith('image/')) {
      // The browser decoded the stored object at its real size.
      // The filmstrip repeats the thumbnail with the same name; the stage image comes first.
      const image = preview.getByRole('img', { name: entry.name, exact: true }).first();
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      if (entry.dimensions) {
        await expect(image).toHaveJSProperty('naturalWidth', entry.dimensions.width);
        await expect(image).toHaveJSProperty('naturalHeight', entry.dimensions.height);
        await expect(panel.getByText(`${entry.dimensions.width} × ${entry.dimensions.height}`, { exact: true })).toBeVisible();
      }
      await expect(preview.getByText('Failed to load image')).toBeHidden();
      await expect(panel.getByRole('button', { name: /^Copy image/ })).toBeVisible();
      await expect(panel.getByRole('button', { name: /^Copy link/ })).toContainText('⇧⌘C');
    } else {
      // Copy link is the only copy action.
      const type = (await panel.locator('dt:text-is("Type") + dd').textContent())!;
      // The label is the extension in capitals; a name without one falls back to the MIME subtype.
      if (entry.name.includes('.')) expect(type).toBe(entry.name.split('.').pop()!.toUpperCase().slice(0, MAX_TYPE_LABEL));
      await expect(panel.getByRole('button', { name: /^Copy link/ })).toContainText('⌘C');
      await expect(panel.getByRole('button', { name: /^Copy image/ })).toHaveCount(0);

      if (entry.kind === 'video') {
        // The browser decoded the stored object: its frame has the clip's real size.
        const video = preview.locator('video');
        await expect(video).toHaveAttribute('controls', '');
        await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(entry.dimensions!.width);
        await expect(preview.locator('audio, iframe, object')).toHaveCount(0);
      } else if (entry.kind === 'audio') {
        // The browser decoded the stored object: it knows how long the track is.
        const audio = preview.locator('audio');
        await expect(audio).toHaveAttribute('controls', '');
        await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.duration || 0)).toBeGreaterThan(0);
        await expect(preview.getByText(`.${type.toLowerCase()}`, { exact: true })).toBeVisible();
        await expect(preview.locator('video, iframe, object')).toHaveCount(0);
      } else if (entry.mimeType.startsWith('model/')) {
        await expectModelLoaded(galleryPage);
        await expect(preview.getByText(`.${type.toLowerCase()}`, { exact: true })).toHaveCount(0);
        await expect(preview.locator('video, audio, iframe, object')).toHaveCount(0);
      } else {
        // Nothing to play: the stage names the file type.
        await expect(preview.getByText(`.${type.toLowerCase()}`, { exact: true })).toBeVisible();
        await expect(preview.locator('video, audio, iframe, object')).toHaveCount(0);
      }
    }

    await expect(panel.getByRole('link', { name: 'Open direct link' })).toHaveAttribute('target', '_blank');
    await expect(panel.getByRole('link', { name: 'Download' })).toHaveAttribute('download', entry.name);
  });
}

for (const visibility of ['public', 'private'] as const) {
  test(`a ${visibility} 3D model can be turned`, async ({ galleryPage, gallery, db }) => {
    const cube = await servedFile(gallery, db, 'cube.glb', { private: visibility === 'private' });
    const notStored = galleryPage.waitForEvent('requestfailed', { predicate: isThumbnailCall, timeout: THUMBNAILS_TIMEOUT_MS });
    await galleryPage.goto(`/dashboard?file=${cube.id}`);
    await expect(previewOf(galleryPage, cube.title)).toBeVisible();

    await expectModelLoaded(galleryPage);
    await expectModelTurns(galleryPage);
    // The dataset is read-only, so the `galleryPage` fixture drops the Thumbnail.
    await notStored;
  });
}

for (const failure of MODEL_FAILURES) {
  test(`${failure.name} leaves the icon, the extension and the download`, async ({ galleryPage, gallery, db }) => {
    const cube = await servedFile(gallery, db, 'cube.glb', { private: false });
    await failure.apply(galleryPage);
    await galleryPage.goto(`/dashboard?file=${cube.id}`);

    const preview = previewOf(galleryPage, cube.title);
    const extension = preview.getByText('.glb', { exact: true });
    await expect(extension).toBeVisible({ timeout: 30_000 });
    await expect(extension.locator('..').locator('svg')).toBeVisible();
    await expect(preview.locator('model-viewer')).toHaveCount(0);
    await expect(preview.getByRole('status', { name: 'Loading' })).toHaveCount(0);
    await expect(preview.getByRole('link', { name: 'Download' })).toHaveAttribute('download', cube.title);

    await extension.click();
    await expect(preview).toBeVisible();
    // Beside the card, where the 3D model would have been.
    const card = (await extension.locator('..').boundingBox())!;
    await galleryPage.mouse.click(card.x + card.width / 2, card.y - 20);
    await expect(preview).toBeHidden();
  });
}
