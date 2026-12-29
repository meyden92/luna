import { ClientOnly } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { Spinner } from '@/components/ui/spinner';
import styles from './ModelContainer.module.css';
import type { ModelViewerProps } from './ModelViewer';

const ModelViewer = lazy(() => import('./ModelViewer'));

interface ModelContainerProps extends ModelViewerProps {
  /** Shown instead of the viewer when the 3D model cannot be loaded or drawn. */
  fallback: ReactNode;
}

/**
 * A 3D model filling its parent, which has to have a height: a spinner first, then the viewer or `fallback`.
 * Give it a `key` per file: a new `src` counts as a new address of the same 3D model, such as a newly signed one,
 * and is only loaded if the one before failed.
 */
export default function ModelContainer({ src, label, fallback, onLoad, onError }: ModelContainerProps) {
  const [shown, setShown] = useState<{ src: string; status: 'loading' | 'loaded' | 'failed' }>({ src, status: 'loading' });
  if (shown.status === 'failed' && shown.src !== src) setShown({ src, status: 'loading' });

  if (shown.status === 'failed') return fallback;

  return (
    <div className={styles.root}>
      {shown.status === 'loading' && <Spinner className={styles.spinner} />}
      <ClientOnly>
        <Suspense>
          <ModelViewer
            key={shown.src}
            src={shown.src}
            label={label}
            onLoad={(viewer) => {
              setShown({ src: shown.src, status: 'loaded' });
              onLoad?.(viewer);
            }}
            onError={() => {
              setShown({ src: shown.src, status: 'failed' });
              onError?.();
            }}
          />
        </Suspense>
      </ClientOnly>
    </div>
  );
}
