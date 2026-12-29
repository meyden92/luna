import { expect, test } from 'bun:test';
import { withFileLock } from './file-lock';

test('changes to one file take turns, even after a failed one, while other files go ahead', async () => {
  const log: string[] = [];
  const change =
    (name: string, ms: number, fails = false) =>
    async () => {
      log.push(`${name} starts`);
      await Bun.sleep(ms);
      log.push(`${name} ends`);
      if (fails) throw new Error(name);
    };

  await Promise.allSettled([
    withFileLock('a', change('first', 20, true)),
    withFileLock('a', change('second', 1)),
    withFileLock('b', change('other', 1)),
  ]);

  expect(log).toEqual(['first starts', 'other starts', 'other ends', 'first ends', 'second starts', 'second ends']);
});
