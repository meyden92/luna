/** ShareX sends its form arguments before the file, but a text upload repeats its whole text in one that can precede the Token. */
const HEAD_BYTES = 1024 * 1024;

/**
 * Reads the `token` field from the first MiB of a multipart request, so the request can be refused before its file
 * is read. `body` is the complete body, the part already read included; it replaces `request.body`, which is spent.
 */
export async function peekMultipartToken(request: Request): Promise<{ token: string | null; body: ReadableStream<Uint8Array> | null }> {
  const boundary = request.headers.get('content-type')?.match(/;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!request.body || !boundary) return { token: null, body: request.body };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const head = chunks.shift();
      if (head) return controller.enqueue(head);
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { token: findTokenField(Buffer.concat(chunks).toString('latin1'), (boundary[1] ?? boundary[2])!), body };
}

function findTokenField(head: string, boundary: string): string | null {
  for (const part of head.split(`--${boundary}\r\n`).slice(1)) {
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) continue;
    if (!/^content-disposition:[^\r\n]*;\s*name="?token"?\s*(?:;|$)/im.test(part.slice(0, headerEnd))) continue;
    const valueEnd = part.indexOf('\r\n', headerEnd + 4);
    return valueEnd === -1 ? null : part.slice(headerEnd + 4, valueEnd) || null;
  }
  return null;
}
