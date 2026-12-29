import type { ModelViewerElement } from '@google/model-viewer';
import type { QueryClient } from '@tanstack/react-query';
import { patchGalleryFiles } from '@/libs/gallery-cache';
import { setModelThumbnail } from '@/server/fns/files';

/** The lowest resolution `<model-viewer>` drops to on a slow device unless told otherwise; the property cannot be read. */
const DEFAULT_MINIMUM_RENDER_SCALE = 0.5;

/** Pictures being taken right now: the render scale is shared by all viewers on the page. */
let takesInProgress = 0;

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** A viewer taken off the page still loads and answers, but with an empty picture or another viewer's. */
function assertOnPage(viewer: ModelViewerElement): void {
  if (!viewer.isConnected) throw new Error('The viewer was closed before its picture was taken');
}

/**
 * A picture of the whole 3D model, from its front, on a transparent background. The viewer must have loaded and be
 * inside the viewport; rejects when it is taken off the page meanwhile. While the tab is hidden this waits, because
 * nothing is drawn then. The User cannot move the 3D model until the picture is taken.
 */
export async function takeModelThumbnail(viewer: ModelViewerElement): Promise<Blob> {
  assertOnPage(viewer);
  const viewerClass = viewer.constructor as typeof ModelViewerElement;
  // A 3D model that loads slowly is already turning when it appears.
  viewer.autoRotate = false;
  // Swings the camera on its own three seconds after loading, which a slow device can reach before the picture.
  viewer.interactionPrompt = 'none';
  // Not `cameraControls`: switching that off during a drag leaves the 3D model stuck for every later one.
  viewer.inputSensitivity = 0;
  viewer.disableTap = true;
  // The User may have moved the camera already.
  for (const property of ['cameraOrbit', 'cameraTarget', 'fieldOfView']) viewer.requestUpdate(property);
  viewer.jumpCameraToGoal();
  // `toBlob` cuts out the wrong part of the canvas while `<model-viewer>` draws at a reduced resolution.
  viewerClass.minimumRenderScale = 1;
  takesInProgress++;
  try {
    // One frame at the old resolution, one at the full, and one because this callback can run before the viewer's.
    for (let frame = 0; frame < 3; frame++) {
      // Also draws the frame anew: viewers share a canvas, which can hold another one's 3D model.
      viewer.resetTurntableRotation();
      await nextFrame();
    }
    assertOnPage(viewer);
    const picture = await viewer.toBlob({ mimeType: 'image/webp', idealAspect: true });
    assertOnPage(viewer);
    return picture;
  } finally {
    takesInProgress--;
    if (takesInProgress === 0) viewerClass.minimumRenderScale = DEFAULT_MINIMUM_RENDER_SCALE;
    // The defaults of `<model-viewer>`, and the turning `ModelViewer` asks for, not what was read before:
    // a second call for the same viewer would read the held values.
    viewer.inputSensitivity = 1;
    viewer.disableTap = false;
    viewer.interactionPrompt = 'auto';
    viewer.autoRotate = true;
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
