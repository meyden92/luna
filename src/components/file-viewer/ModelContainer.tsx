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

/** A 3D model filling its parent, which has to have a height: a spinner first, then the viewer or `fallback`. */
export default function ModelContainer(props: ModelContainerProps) {
  return (
    <LoadingModel
      key={props.src}
      {...props}
    />
  );
}

function LoadingModel({ src, label, fallback, onLoad, onError }: ModelContainerProps) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');

  if (status === 'failed') return fallback;

  return (
    <div className={styles.root}>
      {status === 'loading' && <Spinner className={styles.spinner} />}
      <ClientOnly>
        <Suspense>
          <ModelViewer
            src={src}
            label={label}
            onLoad={(viewer) => {
              setStatus('loaded');
              onLoad?.(viewer);
            }}
            onError={() => {
              setStatus('failed');
              onError?.();
            }}
          />
        </Suspense>
      </ClientOnly>
    </div>
  );
}
