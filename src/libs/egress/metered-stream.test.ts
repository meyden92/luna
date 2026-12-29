import { describe, expect, test } from 'bun:test';
import { meteredStream } from './metered-stream';

/** An endless source that counts how many chunks were asked of it and notes when it is cancelled. */
function endlessSource() {
  const seen = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulled += 1;
        controller.enqueue(new Uint8Array(10));
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { seen, stream };
}

describe('meteredStream', () => {
  test('hands every byte on and reports their number once', async () => {
    const reports: number[] = [];
    const source = new Response('hello world').body!;
    const text = await new Response(meteredStream(source, async (bytes) => void reports.push(bytes))).text();

    expect(text).toBe('hello world');
    expect(reports).toEqual([11]);
  });

  test('reads the source only as fast as the client does', async () => {
    const { seen, stream } = endlessSource();
    const reader = meteredStream(stream, async () => undefined).getReader();
    await reader.read();
    await Bun.sleep(5);

    expect(seen.pulled).toBeLessThanOrEqual(2);
  });

  test('a client that leaves stops the source and is charged for what it took', async () => {
    const reports: number[] = [];
    const { seen, stream } = endlessSource();
    const reader = meteredStream(stream, async (bytes) => void reports.push(bytes)).getReader();
    await reader.read();
    await reader.cancel();

    expect(seen.cancelled).toBe(true);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toBeLessThanOrEqual(20);
  });

  test('a client that leaves while storage is still answering is charged once', async () => {
    const reports: number[] = [];
    const silent = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new Uint8Array(10)) });
    const reader = meteredStream(silent, async (bytes) => void reports.push(bytes)).getReader();
    await reader.read();
    await Bun.sleep(5);
    await reader.cancel();
    await Bun.sleep(5);

    expect(reports).toEqual([10]);
  });

  test('a failing report does not break the download', async () => {
    const text = await new Response(meteredStream(new Response('ok').body!, () => Promise.reject(new Error('database down')))).text();
    expect(text).toBe('ok');
  });
});
