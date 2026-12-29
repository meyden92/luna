import '@google/model-viewer';
import type { ModelViewerElement } from '@google/model-viewer';
import { useEffect } from 'react';
import styles from './ModelViewer.module.css';

export interface ModelViewerProps {
  src: string;
  label: string;
  onLoad?: (viewer: ModelViewerElement) => void;
  onError?: () => void;
}

// Without WebGL 2 `<model-viewer>` stays blank and still reports `load`, so it has to be asked for up front.
const canRender3d = document.createElement('canvas').getContext('webgl2') !== null;

/**
 * A 3D model the viewer can rotate, filling its parent. Touches `document` on import and brings three.js along:
 * import it lazily and only in the browser, or use `ModelContainer`.
 */
export default function ModelViewer({ src, label, onLoad, onError }: ModelViewerProps) {
  useEffect(() => {
    if (!canRender3d) onError?.();
  }, [onError]);

  if (!canRender3d) return null;

  return (
    <model-viewer
      class={styles.model}
      src={src}
      alt={label}
      camera-controls=""
      auto-rotate=""
      onload={(event) => onLoad?.(event.currentTarget as ModelViewerElement)}
      onerror={() => onError?.()}
    />
  );
}
