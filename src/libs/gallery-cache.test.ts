import { describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { GalleryFile } from '@/types/project';
import { deleteGalleryFiles, type GalleryPage, insertGalleryFile, patchGalleryFiles, refreshSearchedGalleries } from './gallery-cache';
import { type GalleryFilters, queryKeys } from './query-keys';

describe('refreshSearchedGalleries', () => {
  test('marks the searched and not-analysed lists and counts stale and leaves the others fresh', () => {
    const queryClient = new QueryClient();
    const searched = { search: 'harbour' };
    const unanalysed = { analysis: 'missing' as const };
    const plain = { fileType: 'image' as const };
    const keys = [
      queryKeys.gallery.list(searched),
      queryKeys.gallery.count(searched),
      queryKeys.gallery.count(unanalysed),
      queryKeys.gallery.list(plain),
      queryKeys.gallery.count(plain),
      queryKeys.gallery.list({}),
    ];
    for (const key of keys) queryClient.setQueryData(key, []);

    refreshSearchedGalleries(queryClient);

    const stale = keys.map((key) => queryClient.getQueryState(key)?.isInvalidated);
    expect(stale).toEqual([true, true, true, false, false, false]);
  });
});

describe('patchGalleryFiles', () => {
  const image = (id: string) => ({ id, contentType: 'image/jpeg', analysis: null }) as unknown as GalleryFile;
  const analysed = { description: 'A harbour.', text: '' };
  const page = (files: GalleryFile[]): { pages: GalleryPage[]; pageParams: unknown[] } => ({
    pages: [{ files, nextCursor: null }],
    pageParams: [undefined],
  });
  const idsIn = (queryClient: QueryClient, key: readonly unknown[]) =>
    queryClient.getQueryData<{ pages: GalleryPage[] }>(key)?.pages.flatMap((p) => p.files.map((f) => f.id));

  test('a file that gets an Analysis leaves the "Not analysed" view and stays in the others', () => {
    const queryClient = new QueryClient();
    const unanalysedKey = queryKeys.gallery.list({ analysis: 'missing' });
    const allKey = queryKeys.gallery.list({});
    queryClient.setQueryData(unanalysedKey, page([image('a'), image('b')]));
    queryClient.setQueryData(allKey, page([image('a'), image('b')]));

    patchGalleryFiles(queryClient, (file) => (file.id === 'a' ? { ...file, analysis: analysed } : file));

    expect(idsIn(queryClient, unanalysedKey)).toEqual(['b']);
    expect(idsIn(queryClient, allKey)).toEqual(['a', 'b']);
  });
});

describe('insertGalleryFile', () => {
  const uploaded = (contentType: string) =>
    ({ id: 'new', title: 'new', contentType, size: 1, createdAt: new Date() }) as unknown as GalleryFile;

  /** Whether an uploaded file of this type joins a cached list with these filters. */
  const joins = (contentType: string, filters: GalleryFilters) => {
    const queryClient = new QueryClient();
    const key = queryKeys.gallery.list(filters);
    queryClient.setQueryData(key, { pages: [{ files: [], nextCursor: null }], pageParams: [undefined] });
    insertGalleryFile(queryClient, uploaded(contentType));
    return queryClient.getQueryData<{ pages: GalleryPage[] }>(key)?.pages[0]?.files.length === 1;
  };

  const kinds = ['image', 'video', 'audio', 'model3d', 'file'] as const;
  test.each([
    ['image/png', 'image'],
    ['model/gltf-binary', 'model3d'],
    ['model/gltf+json', 'model3d'],
    ['model/stl', 'file'],
    ['application/pdf', 'file'],
  ] as const)('an uploaded %s belongs to the "%s" filter alone', (contentType, kind) => {
    expect(kinds.filter((fileType) => joins(contentType, { fileType }))).toEqual([kind]);
    expect(kinds.filter((fileType) => !joins(contentType, { fileType, fileTypeOperator: 'is not' }))).toEqual([kind]);
  });
});

describe('deleteGalleryFiles', () => {
  test('a gallery fetch already in flight cannot bring a removed file back', async () => {
    const queryClient = new QueryClient();
    const key = queryKeys.gallery.list({});
    const withFile = { pages: [{ files: [{ id: 'a' } as GalleryFile], nextCursor: null }], pageParams: [undefined] };
    queryClient.setQueryData(key, withFile);
    // A refetch the server answered before the delete reached it.
    const inFlight = queryClient
      .fetchQuery({ queryKey: key, staleTime: 0, queryFn: () => new Promise((resolve) => setTimeout(() => resolve(withFile), 20)) })
      .catch(() => undefined);

    deleteGalleryFiles(queryClient, new Set(['a']));
    await inFlight;

    expect(queryClient.getQueryData<{ pages: GalleryPage[] }>(key)?.pages[0]?.files).toEqual([]);
  });

  test('a count refetched before the list is updated still arrives', async () => {
    const queryClient = new QueryClient();
    const key = queryKeys.gallery.count({});
    queryClient.setQueryData(key, 2);
    let answer = (_count: number) => {};
    const refetched = queryClient
      .fetchQuery({ queryKey: key, queryFn: () => new Promise<number>((resolve) => (answer = resolve)) })
      .catch(() => {});

    deleteGalleryFiles(queryClient, new Set(['a']));
    answer(1);
    await refetched;

    expect(queryClient.getQueryData<number>(key)).toBe(1);
  });
});
