import type { GetObjectCommandOutput } from '@aws-sdk/client-s3';
import { createLogger } from '@/libs/logger';

const log = createLogger('egress');

/**
 * Passes `source` through and reports the bytes the client took, once: when it
 * ends, fails or the client leaves. The stream closes only after `report`
 * settles, so a finished download is a recorded one; a failing report is logged.
 */
export function meteredStream(source: ReadableStream<Uint8Array>, report: (bytes: number) => Promise<void>): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let bytes = 0;
  let cancelled = false;
  let finished: Promise<void> | undefined;
  const finish = () => {
    finished ??= report(bytes).catch((error) => log.error('Recording a delivery failed', { error }));
    return finished;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) {
          bytes += value.byteLength;
          controller.enqueue(value);
          return;
        }
      } catch (error) {
        await finish();
        controller.error(error);
        return;
      }
      await finish();
      if (!cancelled) controller.close();
    },
    async cancel(reason) {
      cancelled = true;
      const reported = finish();
      await reader.cancel(reason);
      await reported;
    },
  });
}

/** Larger bodies are streamed, which costs them their `Content-Length`: Bun drops the header from streamed responses. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

/** The body of a stored object for a response, reporting the bytes delivered. */
export async function meteredBody(object: GetObjectCommandOutput, report: (bytes: number) => Promise<void>): Promise<BodyInit> {
  if (object.ContentLength === undefined || object.ContentLength > MAX_BUFFERED_BYTES) {
    return meteredStream(object.Body!.transformToWebStream(), report);
  }
  const bytes = await object.Body!.transformToByteArray();
  await report(bytes.byteLength);
  return Buffer.from(bytes);
}
