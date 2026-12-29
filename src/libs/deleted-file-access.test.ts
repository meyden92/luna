import { describe, expect, test } from 'bun:test';
import { republishObjects, withdrawObjects } from './deleted-file-access';

/** Storage holding `objects` (key -> private), which refuses changes to the keys in `failing`. */
function storage(objects: Record<string, boolean>, failing: string[] = []) {
  const setPrivacy = async (key: string, isPrivate: boolean): Promise<void> => {
    if (!(key in objects)) throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
    if (failing.includes(key)) throw new Error('storage unavailable');
    objects[key] = isPrivate;
  };
  return { objects, setPrivacy };
}

const shared = { ownerId: 'u', url: 'my%20shot.png', private: false };
const onlyMe = { ownerId: 'u', url: 'secret.png', private: true };

describe('deleted file access', () => {
  test('deleting takes every object offline and restoring brings back only what was public', async () => {
    const { objects, setPrivacy } = storage({ 'u/my shot.png': false, 'u/secret.png': true });

    await withdrawObjects([shared, onlyMe], setPrivacy);
    expect(objects).toEqual({ 'u/my shot.png': true, 'u/secret.png': true });

    await republishObjects([shared, onlyMe], setPrivacy);
    expect(objects).toEqual({ 'u/my shot.png': false, 'u/secret.png': true });
  });

  test('a file whose object is gone does not stop the others', async () => {
    const { objects, setPrivacy } = storage({ 'u/my shot.png': false });
    await withdrawObjects([onlyMe, shared], setPrivacy);
    expect(objects).toEqual({ 'u/my shot.png': true });
  });

  test('a storage failure is reported and leaves the files as they were', async () => {
    const other = { ownerId: 'u', url: 'b.png', private: false };
    const { objects, setPrivacy } = storage({ 'u/my shot.png': false, 'u/b.png': false }, ['u/b.png']);
    await expect(withdrawObjects([shared, other], setPrivacy)).rejects.toThrow('storage unavailable');
    expect(objects).toEqual({ 'u/my shot.png': false, 'u/b.png': false });
  });
});
