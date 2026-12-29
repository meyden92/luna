import { describe, expect, test } from 'bun:test';
import { peekMultipartToken } from './multipart-token';

function multipart(...fields: [string, string | File][]): Request {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  return new Request('http://localhost/upload', { method: 'POST', body: form });
}

describe('peekMultipartToken', () => {
  test('finds the token ahead of a large file and hands back the complete body', async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(65_536));
    const file = new File([bytes, bytes, bytes, bytes], 'shot.png', { type: 'image/png' });
    const request = multipart(['filename', 'shot.png'], ['token', 'abc-123'], ['file', file]);

    const { token, body } = await peekMultipartToken(request);
    expect(token).toBe('abc-123');

    const form = await new Response(body, { headers: { 'content-type': request.headers.get('content-type')! } }).formData();
    expect(form.get('token')).toBe('abc-123');
    expect(Buffer.from(await (form.get('file') as File).arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))).toBe(true);
  });

  test('finds the token behind the text of a large text upload', async () => {
    const text = 'x'.repeat(500_000);
    const request = multipart(['filename', 'log.txt'], ['text', text], ['token', 'abc-123'], ['file', new File([text], 'log.txt')]);
    expect((await peekMultipartToken(request)).token).toBe('abc-123');
  });

  test('stops reading an endless body that never names a token', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 16_384;
        controller.enqueue(new Uint8Array(16_384));
      },
    });
    const request = new Request('http://localhost/upload', {
      method: 'POST',
      body: endless,
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
    });

    expect((await peekMultipartToken(request)).token).toBeNull();
    expect(sent).toBeLessThan(2 * 1024 * 1024);
  });

  test('a field that only contains or resembles a token is not one', async () => {
    const request = multipart(['text', 'name="token"\r\n\r\nfake'], ['mytoken', 'fake'], ['token', '']);
    expect((await peekMultipartToken(request)).token).toBeNull();
  });
});
