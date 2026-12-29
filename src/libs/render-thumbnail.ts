import sharp from 'sharp';

/** Covers the largest gallery card on a display with twice the pixel density. */
const THUMBNAIL_LONG_EDGE_PX = 800;

/** An image, or the picture taken of a 3D model, upright, at most 800 px on the long edge, as WebP; an animation as its first frame. */
export async function renderThumbnail(original: Uint8Array): Promise<Buffer> {
  return sharp(original, { animated: false })
    .autoOrient()
    .resize({ width: THUMBNAIL_LONG_EDGE_PX, height: THUMBNAIL_LONG_EDGE_PX, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}
