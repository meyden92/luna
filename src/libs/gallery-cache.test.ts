import { describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { refreshSearchedGalleries } from './gallery-cache';
import { queryKeys } from './query-keys';

describe('refreshSearchedGalleries', () => {
  test('marks the searched lists and counts stale and leaves the others fresh', () => {
    const queryClient = new QueryClient();
    const searched = { search: 'harbour' };
    const plain = { fileType: 'image' as const };
    const keys = [
      queryKeys.gallery.list(searched),
      queryKeys.gallery.count(searched),
      queryKeys.gallery.list(plain),
      queryKeys.gallery.count(plain),
      queryKeys.gallery.list({}),
    ];
    for (const key of keys) queryClient.setQueryData(key, []);

    refreshSearchedGalleries(queryClient);

    const stale = keys.map((key) => queryClient.getQueryState(key)?.isInvalidated);
    expect(stale).toEqual([true, true, false, false, false]);
  });
});
