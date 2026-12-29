import { ModelViewerElement } from '@google/model-viewer';
import type { ModelViewerGlobalConfig } from '@google/model-viewer/lib/features/loading';
import { useEffect, useEffectEvent, useLayoutEffect } from 'react';
import styles from './ModelViewer.module.css';

export interface ModelViewerProps {
  src: string;
  label: string;
  onLoad?: (viewer: ModelViewerElement) => void;
  onError?: () => void;
}

// Without WebGL 2 `<model-viewer>` stays blank and still reports `load`, so it has to be asked for up front.
const canRender3d = document.createElement('canvas').getContext('webgl2') !== null;

// `<model-viewer>` reads this global in the constructor of every element and falls back to a Google CDN, so setting the
// locations on the element class does not last.
Object.assign(self, {
  ModelViewerElement: {
    dracoDecoderLocation: '/model-viewer/draco/',
    ktx2TranscoderLocation: '/model-viewer/basis/',
    // The viewer bundles its Meshopt decoder but only uses it once a script from this location has loaded.
    meshoptDecoderLocation: 'data:text/javascript,',
  } satisfies ModelViewerGlobalConfig,
});

// A glTF can name textures and buffers on any host, and loading them would reveal the visitor to it.
const allowedOrigins = new Set([location.origin]);
if (canRender3d) {
  ModelViewerElement.mapURLs((url) => {
    const { origin, protocol } = new URL(url, location.href);
    return protocol === 'data:' || allowedOrigins.has(origin) ? url : 'data:,';
  });
}

/**
 * A 3D model the viewer can rotate, filling its parent. Touches `document` on import and brings three.js along:
 * import it lazily and only in the browser, or use `ModelContainer`.
 */
export default function ModelViewer({ src, label, onLoad, onError }: ModelViewerProps) {
  // In a layout effect, so the origin is allowed before the element starts to load.
  useLayoutEffect(() => {
    allowedOrigins.add(new URL(src, location.href).origin);
  }, [src]);

  const reportMissingWebGl = useEffectEvent(() => onError?.());
  useEffect(() => {
    if (!canRender3d) reportMissingWebGl();
  }, []);

  if (!canRender3d) return null;

  const handleError = (event: Event) => {
    const viewer = event.currentTarget as ModelViewerElement;
    // Once loaded, the viewer recovers from a lost WebGL context by itself.
    if (viewer.loaded && (event as CustomEvent<{ type: string }>).detail.type === 'webglcontextlost') return;
    onError?.();
  };

  return (
    <model-viewer
      class={styles.model}
      src={src}
      alt={label}
      camera-controls=""
      auto-rotate=""
      onload={(event) => onLoad?.(event.currentTarget as ModelViewerElement)}
      onerror={handleError}
    />
  );
}
