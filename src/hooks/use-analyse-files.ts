import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { analyseFiles } from '@/server/fns/files';

function summary({ queued, skipped, held }: { queued: number; skipped: number; held: number }): string {
  const skippedNote = skipped > 0 ? `, ${skipped} skipped (not ${skipped === 1 ? 'an image' : 'images'})` : '';
  const heldNote = held > 0 ? `, ${held} held by moderation` : '';
  if (queued === 0) return `Nothing to analyse${skippedNote}${heldNote}`;
  return `Analysing ${queued} ${queued === 1 ? 'image' : 'images'}${skippedNote}${heldNote}`;
}

/**
 * "Analyse" on request, shared by the Preview and the selection bar. The
 * Analyses land later through the file event stream, so this only reports what
 * was queued.
 */
export function useAnalyseFiles() {
  const { mutateAsync, isPending } = useMutation({
    mutationFn: (ids: string[]) => analyseFiles({ data: { ids } }),
    onSuccess: (result) => toast.success(summary(result)),
    onError: (error) => toast.error(error.message),
  });

  // Not mutate()'s per-call onSuccess, which is dropped once the caller unmounts; failure is reported by onError.
  const analyse = (ids: string[], onSuccess?: () => void) => {
    if (ids.length === 0) return;
    mutateAsync(ids).then(
      () => onSuccess?.(),
      () => {},
    );
  };

  return { analyse, isPending };
}
