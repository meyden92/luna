import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { Download, ExternalLink, FolderOpen, Lock, Pencil, SearchX, Trash2, Unlock, Upload } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { assistantStatusQueryOptions } from '@/components/assistant/assistant-status';
import { ConfirmDeleteDialog } from '@/components/dashboard/ConfirmDeleteDialog';
import { FileCard } from '@/components/dashboard/FileCard';
import { FileEvents } from '@/components/dashboard/FileEvents';
import { FileGroups } from '@/components/dashboard/FileGroups';
import { FilesToolbar } from '@/components/dashboard/FilesToolbar';
import FolderSidebar from '@/components/dashboard/FolderSidebar';
import { GallerySkeleton } from '@/components/dashboard/GallerySkeleton';
import MoveToFolderMenu from '@/components/dashboard/MoveToFolderMenu';
import { Preview, type PreviewFile } from '@/components/dashboard/preview/Preview';
import { SelectionBar } from '@/components/dashboard/SelectionBar';
import { FormSharesListDialog } from '@/components/form-share/FormSharesListDialog';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useFolders } from '@/contexts/FoldersContext';
import { useUploadSheet } from '@/contexts/upload-sheet';
import { useBulkSelection } from '@/hooks/stores/use-bulk-selection';
import { toGalleryFilters, useGalleryFilters } from '@/hooks/stores/use-gallery-filters';
import { sizeMetrics, useGalleryView } from '@/hooks/stores/use-gallery-view';
import { useAnalyseFiles } from '@/hooks/use-analyse-files';
import { galleryQueryOptions, useGallery } from '@/hooks/use-gallery';
import { useMoveFiles } from '@/hooks/use-move-files';
import { deleteGalleryFiles, patchGalleryFiles, refreshGalleryTotals, snapshotGalleryCaches } from '@/libs/gallery-cache';
import { copyImageToClipboard } from '@/libs/image-clipboard';
import { morphIntoPreview, morphOutOfPreview } from '@/libs/preview-morph';
import { queryKeys } from '@/libs/query-keys';
import { getCDNImage } from '@/libs/utils';
import { buildViewUrl } from '@/libs/view-link';
import { startViewTransition } from '@/libs/view-transition';
import { deleteFiles, getGalleryCount, restoreOriginalName, setFilePrivacy, updateFile } from '@/server/fns/files';
import type { GalleryFile } from '@/types/project';
import styles from './dashboard.module.css';

/** `?file=<id>` opens that file in the Preview, so a file can be linked to. */
const filesSearchSchema = z.object({ file: z.string().optional() });

export const Route = createFileRoute('/_dashboard/dashboard')({
  validateSearch: filesSearchSchema,
  head: () => ({ meta: [{ title: 'Files | LunaShare' }] }),
  loader: async ({ context }) => {
    // Newest first, no folder and no filter: the state the screen opens in.
    await context.queryClient.ensureInfiniteQueryData(
      galleryQueryOptions(toGalleryFilters({ scope: '*', query: '', type: 'all', analysis: 'all', sort: 'newest' })),
    );
  },
  component: FilesPage,
});

/** The scope's name, which is also the page title. */
function scopeTitle(scope: string | null, folders: readonly { id: string; name: string }[]): string {
  if (scope === '*') return 'All files';
  if (scope === null) return 'Not in a folder';
  return folders.find((folder) => folder.id === scope)?.name ?? 'Folder';
}

/** Where the Preview goes when its file is deleted: the next file that stays, else the previous one, else nowhere. */
function survivorNear(files: readonly { id: string }[], fileId: string, deleted: readonly string[]): string | null {
  const gone = new Set(deleted);
  const index = files.findIndex((file) => file.id === fileId);
  const next = files.slice(index + 1).find((file) => !gone.has(file.id));
  const previous = files.slice(0, Math.max(index, 0)).findLast((file) => !gone.has(file.id));
  return (next ?? previous)?.id ?? null;
}

/** The file's page in the app, which is what "Copy link" copies. */
const linkFor = (file: { id: string; contentType: string }) => buildViewUrl(window.location.origin, file);

/*
 * Copies the file's link. `navigator.clipboard` directly rather than
 * `useClipboard`, whose `copy` is new every render and would break the cards' memo.
 */
async function copyLink(file: GalleryFile) {
  try {
    await navigator.clipboard.writeText(linkFor(file));
    toast.success('Link copied');
  } catch {
    toast.error('Could not copy the link');
  }
}

/** Copies the image itself, or the link for a file that is not an image. */
async function copyImage(file: GalleryFile) {
  // A non-image has no image to put on the clipboard, so the link stands in.
  if (!file.contentType.startsWith('image/')) {
    await copyLink(file);
    return;
  }
  try {
    await copyImageToClipboard(file.id);
    toast.success('Image copied to clipboard');
  } catch {
    toast.error('Could not copy the image');
  }
}

function FilesPage() {
  const queryClient = useQueryClient();
  const upload = useUploadSheet();
  const { moveFilesTo } = useMoveFiles();
  const { session } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const { file: linkedFileId } = Route.useSearch();
  const { folders } = useFolders();
  const ownerId = session?.user?.id ?? '';

  const { scope, query, type, analysis, sort, setQuery, setType, setAnalysis, setSort, clear } = useGalleryFilters();
  const { data: assistant } = useQuery(assistantStatusQueryOptions);
  const { analyse } = useAnalyseFiles();
  const { layout, size, setLayout, setSize } = useGalleryView();
  const { selectedFiles, toggleFile, selectFiles, deselectFiles, clearSelection } = useBulkSelection();

  const [previewId, setPreviewId] = React.useState<string | null>(linkedFileId ?? null);
  // The file the card menu's "Rename" opened, whose name field takes focus.
  const [renameId, setRenameId] = React.useState<string | null>(null);
  const [confirmDeleteIds, setConfirmDeleteIds] = React.useState<string[] | null>(null);
  const [formSharesOpen, setFormSharesOpen] = React.useState(false);

  // The persisted layout and size are read on the client only, so the server and
  // the first client render agree (see use-gallery-view).
  React.useEffect(() => {
    void useGalleryView.persist.rehydrate();
  }, []);

  const filters = React.useMemo(() => toGalleryFilters({ scope, query, type, analysis, sort }), [scope, query, type, analysis, sort]);
  const { filteredFiles, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage } = useGallery(filters);

  // A linked file can sit beyond the first page: keep fetching until it has loaded.
  React.useEffect(() => {
    if (!previewId || !hasNextPage || isFetchingNextPage) return;
    if (!filteredFiles.some((file) => file.id === previewId)) void fetchNextPage();
  }, [previewId, filteredFiles, hasNextPage, isFetchingNextPage, fetchNextPage]);

  /*
   * The total, from the server. Counting the loaded pages instead is what made
   * the head read "30+" beside a sidebar total of 4256.
   */
  const { data: total } = useQuery({
    queryKey: queryKeys.gallery.count(filters),
    queryFn: () => getGalleryCount({ data: filters }),
    staleTime: 60 * 1000,
  });

  // Keep the upload sheet's default folder in step with where the owner is.
  React.useEffect(() => {
    upload.setDefaultFolderId(typeof scope === 'string' && scope !== '*' ? scope : null);
  }, [scope, upload]);

  // A selection only means anything within one scope, so changing scope drops it
  // — but arriving at one does not, or a linked file would clear on open.
  const lastScope = React.useRef(scope);
  React.useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    clearSelection();
  }, [scope, clearSelection]);

  // Escape belongs to the Preview or the delete dialog while either is open: it closes that, not the selection.
  const layerOpen = previewId !== null || confirmDeleteIds !== null;
  React.useEffect(() => {
    const clearOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !layerOpen && selectedFiles.size > 0) clearSelection();
    };
    window.addEventListener('keydown', clearOnEscape);
    return () => window.removeEventListener('keydown', clearOnEscape);
  }, [layerOpen, selectedFiles.size, clearSelection]);

  /*
   * Optimistic: the cards go when the dialog closes, and come back selected as they were if the server refuses.
   * They glide only when nothing covers them: a card's view-transition group paints above the Preview.
   */
  const { mutate: removeFiles } = useMutation({
    mutationFn: ({ fileIds }: { fileIds: string[]; glide: boolean }) => deleteFiles({ data: { fileIds } }),
    onMutate: ({ fileIds, glide }) => {
      const restoreGalleries = snapshotGalleryCaches(queryClient);
      const wereSelected = fileIds.filter((id) => selectedFiles.has(id));
      const remove = () => deleteGalleryFiles(queryClient, new Set(fileIds));
      if (glide) startViewTransition(remove, 'gallery');
      else remove();
      deselectFiles(fileIds);
      return { restoreGalleries, wereSelected };
    },
    onSuccess: (_result, { fileIds }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.folders.all });
      refreshGalleryTotals(queryClient);
      toast.success(fileIds.length === 1 ? 'File deleted' : `${fileIds.length} files deleted`);
    },
    onError: (error, _fileIds, context) => {
      if (context) {
        context.restoreGalleries();
        selectFiles(context.wereSelected);
      }
      toast.error(error.message);
    },
  });

  const { mutate: setVisibility } = useMutation({
    mutationFn: (input: { fileId: string; isPrivate: boolean }) => setFilePrivacy({ data: input }),
    onSuccess: (result) => {
      patchGalleryFiles(queryClient, (file) => (file.id === result.id ? { ...file, private: result.isPrivate } : file));
      toast.success(result.isPrivate ? 'Made private' : 'Made public');
    },
    onError: (error) => toast.error(error.message),
  });

  /*
   * Optimistic, because the Preview's Name and Tags fields read from the cache:
   * two tags added in quick succession must each build on the last. A failure
   * refetches, which also puts a rejected name back in its field.
   */
  const { mutate: editFile } = useMutation({
    mutationFn: (input: { id: string; title?: string; tags?: string[] }) => updateFile({ data: input }),
    onMutate: ({ id, title, tags }) => {
      patchGalleryFiles(queryClient, (file) =>
        file.id === id ? { ...file, title: title ?? file.title, tags: tags ? tags.join(',') : file.tags } : file,
      );
    },
    onError: (error) => {
      toast.error(error.message);
      void queryClient.invalidateQueries({ queryKey: queryKeys.gallery.all });
    },
  });

  // Optimistic like the rename, whose field it refills.
  const { mutate: restoreName } = useMutation({
    mutationFn: (id: string) => restoreOriginalName({ data: { id } }),
    onMutate: (id) => {
      // A refetch that overlaps the restore, such as the catch-up when the event stream opens, brings the old name
      // back. One already running is cancelled here; one that starts later is corrected by the refetch in onSettled.
      void queryClient.cancelQueries({ queryKey: queryKeys.gallery.all });
      patchGalleryFiles(queryClient, (file) =>
        file.id === id && file.originalName ? { ...file, title: file.originalName, originalName: null } : file,
      );
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.gallery.all }),
  });

  const directUrlFor = React.useCallback((file: GalleryFile) => getCDNImage(`/${ownerId}/${file.url}`), [ownerId]);

  // Stable, like every handler FileCard gets, so its memo holds.
  const openPreview = React.useCallback((fileId: string) => morphIntoPreview(fileId, () => setPreviewId(fileId)), []);
  const closePreview = () => {
    const closing = previewId;
    if (!closing) return;
    setRenameId(null);
    morphOutOfPreview(closing, () => setPreviewId(null));
    // A file opened from a link leaves the param behind; closing should clear it.
    if (linkedFileId) navigate({ search: {}, replace: true });
  };

  // The ⋯ menu of one card, built only when that menu opens.
  const renderMenu = React.useCallback(
    (file: GalleryFile) => (
      <>
        <DropdownMenuItem onClick={() => window.open(directUrlFor(file), '_blank', 'noopener')}>
          <ExternalLink size={14} />
          Open direct link
        </DropdownMenuItem>
        <DropdownMenuItem
          render={
            <a
              href={`/api/download?id=${encodeURIComponent(file.id)}`}
              download={file.title ?? undefined}
            >
              <Download size={14} />
              Download
            </a>
          }
        />
        <DropdownMenuItem
          onClick={() => {
            setRenameId(file.id);
            openPreview(file.id);
          }}
        >
          <Pencil size={14} />
          Rename
        </DropdownMenuItem>
        <MoveToFolderMenu
          asDropdown
          fileIds={[file.id]}
        />
        <DropdownMenuItem onClick={() => setVisibility({ fileId: file.id, isPrivate: !file.private })}>
          {file.private ? <Unlock size={14} /> : <Lock size={14} />}
          {file.private ? 'Make public' : 'Make private'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setConfirmDeleteIds([file.id])}>
          <Trash2 size={14} />
          Delete
        </DropdownMenuItem>
      </>
    ),
    [directUrlFor, setVisibility, openPreview],
  );

  /* Filters and sorts glide rather than cut, so cards keep their identity. */
  const withGalleryTransition = (update: () => void) => startViewTransition(update, 'gallery');

  const selectedIds = React.useMemo(() => [...selectedFiles], [selectedFiles]);
  // A selected file the current filter hides has no content type here, so its link goes out without an extension.
  const selectedLinks = React.useMemo(() => {
    const contentTypes = new Map(filteredFiles.map((file) => [file.id, file.contentType]));
    return selectedIds.map((id) => linkFor({ id, contentType: contentTypes.get(id) ?? '' }));
  }, [selectedIds, filteredFiles]);
  const selecting = selectedFiles.size > 0;
  const { rowHeight, gridCellMinWidth } = sizeMetrics(size);
  const title = scopeTitle(scope, folders);

  const previewFiles = React.useMemo<PreviewFile[]>(
    () =>
      filteredFiles.map((file) => ({
        id: file.id,
        name: file.title ?? 'Untitled',
        size: file.size,
        mimeType: file.contentType,
        width: file.metadata?.width ?? null,
        height: file.metadata?.height ?? null,
        createdAt: file.createdAt,
        isPrivate: file.private,
        folderId: file.folderId,
        tags: file.tags ? file.tags.split(',').filter(Boolean) : [],
        url: file.url,
        ownerId: file.ownerId,
        originalName: file.originalName,
        analysis: file.analysis,
      })),
    [filteredFiles],
  );

  const isFiltered = query.trim() !== '' || type !== 'all' || analysis !== 'all';
  const showEmpty = !isFetching && filteredFiles.length === 0;

  return (
    <div className={styles.root}>
      <FileEvents />
      <FolderSidebar onFormSharesOpen={() => setFormSharesOpen(true)} />

      <div className={styles.main}>
        <header className={styles.head}>
          <h1 className={styles.title}>{title}</h1>
          <p className={styles.count}>
            {total ?? filteredFiles.length} {(total ?? filteredFiles.length) === 1 ? 'file' : 'files'}
            {query.trim() !== '' && ` matching “${query.trim()}”`}
          </p>
        </header>

        <FilesToolbar
          query={query}
          onQueryChange={setQuery}
          type={type}
          onTypeChange={(next) => withGalleryTransition(() => setType(next))}
          showAnalysis={Boolean(assistant?.enabled)}
          analysis={analysis}
          onAnalysisChange={(next) => withGalleryTransition(() => setAnalysis(next))}
          sort={sort}
          onSortChange={(next) => withGalleryTransition(() => setSort(next))}
          layout={layout}
          onLayoutChange={(next) => withGalleryTransition(() => setLayout(next))}
          size={size}
          onSizeChange={setSize}
        />

        {showEmpty ? (
          <Empty className={styles.empty}>
            <EmptyHeader>
              <EmptyMedia variant="icon">{isFiltered ? <SearchX /> : <FolderOpen />}</EmptyMedia>
              <EmptyTitle>{isFiltered ? 'No files match' : 'This folder is empty'}</EmptyTitle>
              <EmptyDescription>
                {isFiltered ? 'Try a different name or file type.' : 'Drag files onto this folder in the sidebar, or upload new ones.'}
              </EmptyDescription>
            </EmptyHeader>
            {isFiltered ? (
              <Button
                variant="outline"
                onClick={() => withGalleryTransition(clear)}
              >
                Clear filters
              </Button>
            ) : (
              <Button onClick={() => upload.open()}>
                <Upload data-icon="inline-start" />
                Upload
              </Button>
            )}
          </Empty>
        ) : filteredFiles.length === 0 ? (
          <GallerySkeleton />
        ) : (
          <FileGroups
            files={filteredFiles}
            layout={layout}
            rowHeight={rowHeight}
            gridCellMinWidth={gridCellMinWidth}
            stickyHeaders
            selectedIds={selectedFiles}
            onSelectGroup={(ids, selectAll) => (selectAll ? selectFiles(ids) : deselectFiles(ids))}
            sentinel={
              hasNextPage ? (
                <LoadMore
                  onReach={fetchNextPage}
                  busy={isFetchingNextPage}
                />
              ) : null
            }
            renderCard={(file) => (
              <FileCard
                file={file}
                selected={selectedFiles.has(file.id)}
                selecting={selecting}
                iconOnlyActions={false}
                dragIds={selectedFiles.has(file.id) ? selectedIds : undefined}
                onOpen={openPreview}
                onToggleSelect={toggleFile}
                onCopyImage={copyImage}
                onCopyLink={copyLink}
                renderMenu={renderMenu}
              />
            )}
          />
        )}
      </div>

      {selecting && (
        <SelectionBar
          fileIds={selectedIds}
          links={selectedLinks}
          onClear={clearSelection}
          onDelete={() => setConfirmDeleteIds(selectedIds)}
          onAnalyse={() => analyse(selectedIds, clearSelection)}
        />
      )}

      <Preview
        fileId={previewId}
        files={previewFiles}
        onClose={closePreview}
        onNavigate={(fileId) => {
          setRenameId(null);
          setPreviewId(fileId);
        }}
        onDelete={(fileId) => setConfirmDeleteIds([fileId])}
        selectedIds={selectedFiles}
        onToggleSelect={toggleFile}
        onMoveToFolder={(fileId, folderId) => moveFilesTo([fileId], folderId)}
        onVisibilityChange={(fileId, isPrivate) => setVisibility({ fileId, isPrivate })}
        onRename={(fileId, title) => editFile({ id: fileId, title })}
        onTagsChange={(fileId, tags) => editFile({ id: fileId, tags })}
        onRestoreOriginalName={restoreName}
        onAnalyse={(fileId) => analyse([fileId])}
        renameFileId={renameId}
        onLoadMore={hasNextPage ? fetchNextPage : undefined}
        loadingMore={isFetchingNextPage}
      />

      <ConfirmDeleteDialog
        open={confirmDeleteIds !== null}
        onOpenChange={(open) => !open && setConfirmDeleteIds(null)}
        title={confirmDeleteIds && confirmDeleteIds.length > 1 ? `Delete ${confirmDeleteIds.length} files?` : 'Delete this file?'}
        description="Anyone with the link will lose access. This can’t be undone."
        onConfirm={() => {
          if (confirmDeleteIds) {
            if (previewId && confirmDeleteIds.includes(previewId)) {
              setRenameId(null);
              setPreviewId(survivorNear(previewFiles, previewId, confirmDeleteIds));
            }
            removeFiles({ fileIds: confirmDeleteIds, glide: previewId === null });
          }
          setConfirmDeleteIds(null);
        }}
      />

      <FormSharesListDialog
        open={formSharesOpen}
        onOpenChange={setFormSharesOpen}
      />
    </div>
  );
}

/**
 * Pulls the next page in as it scrolls into view, so there is no "load more" button.
 *
 * An observer only reports when the sentinel's visibility changes, so one that is
 * still in range after a page lands would never ask for the next. It is therefore
 * set up again whenever a fetch ends: a new observer reports the current state first.
 */
function LoadMore({ onReach, busy }: { onReach: () => void; busy: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const element = ref.current;
    if (!element || busy) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) onReach();
      },
      // Start fetching a screen early, so the gallery rarely runs dry.
      { rootMargin: '600px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [onReach, busy]);

  return (
    <div
      ref={ref}
      className={styles.loadMore}
      aria-hidden={!busy}
    >
      {busy && <GallerySkeleton />}
    </div>
  );
}

export default FilesPage;
