import type { ModelViewerElement } from '@google/model-viewer';
import type { QueryClient } from '@tanstack/react-query';
import { patchGalleryFiles } from '@/libs/gallery-cache';
import { setModelThumbnail } from '@/server/fns/files';

/** The lowest resolution `<model-viewer>` drops to on a slow device unless told otherwise; the property cannot be read. */
const DEFAULT_MINIMUM_RENDER_SCALE = 0.5;

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * A picture of the whole 3D model, from its front, on a transparent background. The viewer must have loaded and be
 * inside the viewport. While the tab is hidden this waits, because nothing is drawn then.
 */
export async function takeModelThumbnail(viewer: ModelViewerElement): Promise<Blob> {
  const { autoRotate } = viewer;
  const viewerClass = viewer.constructor as typeof ModelViewerElement;
  // A model that loads slowly is already turning when it appears.
  viewer.autoRotate = false;
  viewer.resetTurntableRotation();
  // `toBlob` cuts out the wrong part of the canvas while `<model-viewer>` draws at a reduced resolution.
  viewerClass.minimumRenderScale = 1;
  try {
    // One frame at the old resolution, one at the full, and one because this callback can run before the viewer's.
    for (let frame = 0; frame < 3; frame++) await nextFrame();
    return await viewer.toBlob({ mimeType: 'image/webp', idealAspect: true });
  } finally {
    viewerClass.minimumRenderScale = DEFAULT_MINIMUM_RENDER_SCALE;
    viewer.autoRotate = autoRotate;
  }
}

/** Sends the picture of a 3D model as its Thumbnail and shows it in the gallery. Never rejects: a failure is only logged. */
export async function saveModelThumbnail(queryClient: QueryClient, fileId: string, picture: Blob): Promise<void> {
  try {
    const data = new FormData();
    data.set('fileId', fileId);
    data.set('image', picture);
    const { thumbnailKey } = await setModelThumbnail({ data });
    if (thumbnailKey) patchGalleryFiles(queryClient, (file) => (file.id === fileId ? { ...file, thumbnailKey } : file));
  } catch (error) {
    console.error('Saving the Thumbnail of a 3D model failed', error);
  }
}
