import { describe, expect, test } from 'bun:test';
import { republishObjects, withdrawObjects } from './deleted-file-access';

/** Storage holding the objects of files (file id -> private), which refuses changes to those in `failing`. */
function storage(objects: Record<string, boolean>, failing: string[] = []) {
  const setAccess = async (id: string, isPrivate: boolean): Promise<void> => {
    if (!(id in objects)) throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
    if (failing.includes(id)) throw new Error('storage unavailable');
    objects[id] = isPrivate;
  };
  return { objects, setAccess };
}

const shared = { id: 'shared', private: false };
const onlyMe = { id: 'onlyMe', private: true };

describe('deleted file access', () => {
  test('deleting takes every object offline and restoring brings back only what was public', async () => {
    const { objects, setAccess } = storage({ shared: false, onlyMe: true });

    await withdrawObjects([shared, onlyMe], setAccess);
    expect(objects).toEqual({ shared: true, onlyMe: true });

    await republishObjects([shared, onlyMe], setAccess);
    expect(objects).toEqual({ shared: false, onlyMe: true });
  });

  test('a file whose object is gone does not stop the others', async () => {
    const { objects, setAccess } = storage({ shared: false });
    await withdrawObjects([onlyMe, shared], setAccess);
    expect(objects).toEqual({ shared: true });
  });

  test('a storage failure is reported and leaves the files as they were', async () => {
    const other = { id: 'other', private: false };
    const { objects, setAccess } = storage({ shared: false, other: false }, ['other']);
    await expect(withdrawObjects([shared, other], setAccess)).rejects.toThrow('storage unavailable');
    expect(objects).toEqual({ shared: false, other: false });
  });
});
