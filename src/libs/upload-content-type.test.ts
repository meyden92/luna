import { describe, expect, test } from 'bun:test';
import { isAllowedUploadContentType, resolveUploadContentType } from './upload-content-type';

/** Builds `packets` 188-byte MPEG-TS packets, each starting with the 0x47 sync byte. */
function transportStream(packets: number): Uint8Array {
  const bytes = new Uint8Array(packets * 188);
  for (let i = 0; i < packets; i++) bytes[i * 188] = 0x47;
  return bytes;
}

const typescriptSource = new TextEncoder().encode(`${'export const answer: number = 42;\n'.repeat(20)}`);

const glb = Uint8Array.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);

test.each([
  ['image/avif', true],
  ['application/vnd.oasis.opendocument.text', true],
  ['application/octet-stream', true],
  ['model/gltf-binary', true],
  ['model/gltf+json', false],
  ['application/x-msdownload', false],
])('a file declared as %s can be uploaded: %p', (contentType, allowed) => {
  expect(isAllowedUploadContentType(contentType)).toBe(allowed);
});

describe('resolveUploadContentType', () => {
  test('keeps video/mp2t for a real MPEG transport stream', () => {
    expect(resolveUploadContentType('video/mp2t', 'clip.ts', transportStream(10))).toBe('video/mp2t');
  });

  test('stores TypeScript source declared as video/mp2t as text/plain', () => {
    expect(resolveUploadContentType('video/mp2t', 'index.ts', typescriptSource)).toBe('text/plain');
  });

  test('treats a short file as not a transport stream', () => {
    expect(resolveUploadContentType('video/mp2t', 'tiny.ts', new TextEncoder().encode('G'))).toBe('text/plain');
  });

  test('a stream whose later packets lose sync is not video', () => {
    const broken = transportStream(10);
    broken[188 * 3] = 0;
    expect(resolveUploadContentType('video/mp2t', 'x.ts', broken)).toBe('text/plain');
  });

  test('non-TypeScript extension without stream bytes falls back to octet-stream', () => {
    expect(resolveUploadContentType('video/mp2t', 'blob.bin', typescriptSource)).toBe('application/octet-stream');
  });

  test('leaves other content types untouched', () => {
    expect(resolveUploadContentType('image/png', 'a.png', typescriptSource)).toBe('image/png');
  });

  test('stores a GLB as a 3D model when the client declares it, no type or a generic one', () => {
    for (const declared of ['model/gltf-binary', 'application/octet-stream', '']) {
      expect(resolveUploadContentType(declared, 'cube.glb', glb)).toBe('model/gltf-binary');
    }
  });

  test('recognises a GLB whatever its name', () => {
    for (const fileName of ['CUBE.GLB', 'cube']) {
      expect(resolveUploadContentType('application/octet-stream', fileName, glb)).toBe('model/gltf-binary');
    }
  });

  test('a file that only claims to be a GLB falls back to octet-stream', () => {
    expect(resolveUploadContentType('model/gltf-binary', 'fake.glb', typescriptSource)).toBe('application/octet-stream');
  });

  test('keeps any other declared type of a GLB', () => {
    expect(resolveUploadContentType('text/plain', 'cube.glb', glb)).toBe('text/plain');
  });

  test('leaves a generic upload that is no GLB as it is', () => {
    expect(resolveUploadContentType('application/octet-stream', 'cube.glb', typescriptSource)).toBe('application/octet-stream');
  });
});
