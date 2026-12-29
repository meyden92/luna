/** The glTF document and the binary buffer of a GLB that `packGlb` made. */
export function unpackGlb(glb: Uint8Array) {
  const jsonLength = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  return { gltf, binary: glb.subarray(28 + jsonLength) };
}

/** Packs a glTF document and its one binary buffer into a GLB. `binary` must be a multiple of 4 bytes long. */
export function packGlb(gltf: object, binary: Uint8Array): Uint8Array<ArrayBuffer> {
  // Chunks are 4-byte aligned: JSON is padded with spaces.
  const text = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonChunk = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  jsonChunk.set(text);
  const total = 12 + 8 + jsonChunk.length + 8 + binary.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.length, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonChunk, 20);
  const binStart = 20 + jsonChunk.length;
  view.setUint32(binStart, binary.length, true);
  view.setUint32(binStart + 4, 0x004e4942, true); // "BIN"
  out.set(binary, binStart + 8);
  return out;
}
