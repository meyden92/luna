import { describe, expect, test } from 'bun:test';
import sharp from 'sharp';
import { renderThumbnail } from './render-thumbnail';

const image = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: 'teal' } });

describe('renderThumbnail', () => {
  test('fits a large image into 800 px as WebP', async () => {
    const metadata = await sharp(await renderThumbnail(await image(3000, 1500).png().toBuffer())).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 800, height: 400 });
  });

  test('never enlarges', async () => {
    const metadata = await sharp(await renderThumbnail(await image(40, 30).png().toBuffer())).metadata();
    expect(metadata).toMatchObject({ width: 40, height: 30 });
  });

  test('turns a photo upright by its EXIF orientation', async () => {
    const sideways = await image(400, 200).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const metadata = await sharp(await renderThumbnail(sideways)).metadata();
    expect(metadata).toMatchObject({ width: 200, height: 400 });
  });
});
