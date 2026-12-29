import { describe, expect, test } from 'bun:test';
import { drainWork, trackedWorkCount, trackWork } from './shutdown';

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

    await drainWork();
    expect(finished).toEqual(['analysis', 'automation']);
  });

  test('does not wait longer for work that failed', async () => {
    trackWork(Promise.reject(new Error('failed'))).catch(() => undefined);

    await drainWork();
    expect(trackedWorkCount()).toBe(0);
  });
});
