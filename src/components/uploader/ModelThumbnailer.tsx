import type { ModelViewerElement } from '@google/model-viewer';
import { useQueryClient } from '@tanstack/react-query';
import { type ComponentType, useEffect, useRef, useState } from 'react';
import type { ModelViewerProps } from '@/components/file-viewer/ModelViewer';
import { useCallbackRef } from '@/hooks/use-callback-ref';
import { saveModelThumbnail, takeModelThumbnail } from '@/libs/model-thumbnail';
import styles from './ModelThumbnailer.module.css';

/** Enough for the largest upload on a slow device; a 3D model that hangs must not hold up the ones behind it. */
const TIMEOUT_MS = 60_000;

interface ModelThumbnailerProps {
  fileId: string;
  /** The uploaded file itself, so the 3D model is not downloaded again. */
  file: File;
  /** The Thumbnail is stored or given up on. Can be called more than once. */
  onDone: () => void;
}

/** Takes and stores the Thumbnail of one uploaded 3D model in a viewer nobody sees. */
export function ModelThumbnailer({ fileId, file, onDone }: ModelThumbnailerProps) {
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<{ Viewer: ComponentType<ModelViewerProps>; src: string } | null>(null);

  // A viewer that was given up on can still finish loading.
  const gaveUp = useRef(false);
  const giveUp = useCallbackRef((reason: unknown) => {
    if (gaveUp.current) return;
    gaveUp.current = true;
    console.error('Taking the Thumbnail of a 3D model failed', reason);
    onDone();
  });

  useEffect(() => {
    const src = URL.createObjectURL(file);
    let mounted = true;
    // Not `lazy`: a script that fails to load would replace the whole app with an error page.
    import('@/components/file-viewer/ModelViewer').then(({ default: Viewer }) => {
      if (mounted) setStage({ Viewer, src });
    }, giveUp);
    return () => {
      mounted = false;
      URL.revokeObjectURL(src);
    };
  }, [file, giveUp]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A hidden tab loads and draws no 3D model, so its time does not count.
    const restart = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(() => giveUp('timeout'), TIMEOUT_MS);
    };
    restart();
    document.addEventListener('visibilitychange', restart);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', restart);
    };
  }, [giveUp]);

  const handleLoad = async (viewer: ModelViewerElement) => {
    try {
      const picture = await takeModelThumbnail(viewer);
      if (gaveUp.current) return;
      await saveModelThumbnail(queryClient, fileId, picture);
      onDone();
    } catch (error) {
      giveUp(error);
    }
  };

  return (
    <div
      className={styles.root}
      inert
    >
      {stage && (
        <stage.Viewer
          src={stage.src}
          label={file.name}
          onLoad={handleLoad}
          onError={() => giveUp('the 3D model cannot be shown')}
        />
      )}
    </div>
  );
}
