export const GLB_CONTENT_TYPE = 'model/gltf-binary';

const GLB_MAGIC = 0x46546c67; // "glTF", read as a little-endian uint32
const GLB_VERSION = 2;

/** True for a 3D model: a GLB, or the JSON form of glTF that a saved Output can have. */
export function isModel3d(contentType: string | null | undefined): boolean {
  return contentType?.toLowerCase().startsWith('model/gltf') ?? false;
}

/** True when the bytes begin like a binary glTF version 2; the first eight are enough to decide. */
export function isGlb(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, 8);
  return header.getUint32(0, true) === GLB_MAGIC && header.getUint32(4, true) === GLB_VERSION;
}
