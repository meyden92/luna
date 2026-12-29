import { describe, expect, test } from 'bun:test';
import { isGlb, isModel3d } from './model-3d';

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('isModel3d', () => {
  test('recognises binary and JSON glTF whatever the case', () => {
    expect(isModel3d('model/gltf-binary')).toBe(true);
    expect(isModel3d('model/gltf+json')).toBe(true);
    expect(isModel3d('Model/GLTF-Binary')).toBe(true);
  });

  test('refuses other types and a missing one', () => {
    for (const type of ['model/stl', 'application/octet-stream', 'image/png', '', null, undefined]) {
      expect(isModel3d(type)).toBe(false);
    }
  });
});

describe('isGlb', () => {
  test('recognises the header of a version 2 GLB', () => {
    expect(isGlb(bytes(0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0))).toBe(true);
  });

  test('refuses another version, read as a little-endian number', () => {
    expect(isGlb(bytes(0x67, 0x6c, 0x54, 0x46, 1, 0, 0, 0))).toBe(false);
    expect(isGlb(bytes(0x67, 0x6c, 0x54, 0x46, 0, 0, 0, 2))).toBe(false);
    expect(isGlb(bytes(0x67, 0x6c, 0x54, 0x46, 2, 1, 0, 0))).toBe(false);
  });

  test('refuses other bytes and a header cut short', () => {
    expect(isGlb(bytes(0x67, 0x6c, 0x54, 0x47, 2, 0, 0, 0))).toBe(false);
    expect(isGlb(bytes(0x67, 0x6c, 0x54, 0x46, 2, 0, 0))).toBe(false);
    expect(isGlb(bytes())).toBe(false);
  });

  test('reads a view into a larger buffer from its own start', () => {
    expect(isGlb(bytes(9, 9, 9, 0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0).subarray(3))).toBe(true);
  });
});
