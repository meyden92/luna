import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { FileEvent } from '@/libs/file-events';
import { patchGalleryFiles, refreshSearchedGalleries } from '@/libs/gallery-cache';
import { queryKeys } from '@/libs/query-keys';

/**
 * Holds the User's file event stream while the Files screen is open, so a
 * change the server makes by itself, such as an Analysis landing, shows on the
 * cards and in an open Preview without a reload.
 */
export function FileEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const source = new EventSource('/api/files/events');

    // Events missed while disconnected are not replayed: catch up from the server.
    source.onopen = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.gallery.all });
    };

    source.onmessage = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as FileEvent;
      patchGalleryFiles(queryClient, (file) =>
        file.id === event.id
          ? { ...file, title: event.title, tags: event.tags, originalName: event.originalName, analysis: event.analysis }
          : file,
      );
      refreshSearchedGalleries(queryClient);
    };

    return () => source.close();
  }, [queryClient]);

  return null;
}
