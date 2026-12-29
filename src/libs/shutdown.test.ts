import { describe, expect, test } from 'bun:test';
import { drainWork, trackWork } from './shutdown';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('drainWork', () => {
  test('waits for running work and for the work it starts', async () => {
    const finished: string[] = [];
    trackWork(
      sleep(20).then(() => {
        finished.push('analysis');
        trackWork(sleep(20).then(() => finished.push('automation')));
      }),
    );

    expect(await drainWork(2000)).toBe(0);
    expect(finished).toEqual(['analysis', 'automation']);
  });

  test('does not wait longer for work that failed', async () => {
    trackWork(Promise.reject(new Error('failed'))).catch(() => undefined);

    expect(await drainWork(2000)).toBe(0);
  });

  test('gives up at the time limit and reports what is still running', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    trackWork(promise);

    expect(await drainWork(20)).toBe(1);

    resolve();
    expect(await drainWork(2000)).toBe(0);
  });
});
