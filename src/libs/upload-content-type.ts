import { GLB_CONTENT_TYPE, isGlb } from '@/libs/model-3d';

const TS_PACKET_BYTES = 188;
const TS_SYNC_BYTE = 0x47;
const TS_PACKETS_TO_CHECK = 5;
const TYPESCRIPT_EXTENSIONS = ['.ts', '.mts', '.cts'];
/** What clients declare for a GLB: most know no type for it. */
const DECLARED_FOR_GLB = ['', 'application/octet-stream', GLB_CONTENT_TYPE];

/** Whether a file declared as this bare, lower-case media type can be uploaded in the web app. */
export function isAllowedUploadContentType(contentType: string): boolean {
  return (
    contentType.startsWith('image/') ||
    contentType.startsWith('video/') ||
    contentType.startsWith('audio/') ||
    contentType.startsWith('text/') ||
    contentType.startsWith('application/vnd.') ||
    [
      'application/gzip',
      'application/json',
      'application/octet-stream',
      'application/pdf',
      'application/x-7z-compressed',
      'application/x-rar-compressed',
      'application/x-tar',
      'application/x-zip-compressed',
      'application/xml',
      'application/zip',
      GLB_CONTENT_TYPE,
    ].includes(contentType)
  );
}

/** True when every one of the first few 188-byte packets starts with the sync byte (and at least one full packet exists). */
function isMpegTransportStream(bytes: Uint8Array): boolean {
  if (bytes.byteLength < TS_PACKET_BYTES) return false;
  const packets = Math.min(TS_PACKETS_TO_CHECK, Math.floor(bytes.byteLength / TS_PACKET_BYTES));
  for (let i = 0; i < packets; i++) {
    if (bytes[i * TS_PACKET_BYTES] !== TS_SYNC_BYTE) return false;
  }
  return true;
}

/**
 * Corrects the declared type of an upload from its bytes. Browsers and ShareX label every `.ts` file
 * `video/mp2t`, so TypeScript source would otherwise be stored (and previewed) as video. A `video/mp2t`
 * upload stays video only if it really is an MPEG transport stream; otherwise it becomes `text/plain`
 * for TypeScript files and `application/octet-stream` for anything else. A GLB declared as one, as
 * `application/octet-stream` or as nothing becomes `model/gltf-binary`; a file that only claims to be one
 * becomes `application/octet-stream`. Other types pass through.
 * Both upload routes call this once, before the type is used for scrubbing, moderation or storage.
 */
export function resolveUploadContentType(declared: string, fileName: string, bytes: Uint8Array): string {
  if (DECLARED_FOR_GLB.includes(declared) && isGlb(bytes)) return GLB_CONTENT_TYPE;
  if (declared === GLB_CONTENT_TYPE) return 'application/octet-stream';
  if (declared !== 'video/mp2t' || isMpegTransportStream(bytes)) return declared;
  const lowerName = fileName.toLowerCase();
  return TYPESCRIPT_EXTENSIONS.some((ext) => lowerName.endsWith(ext)) ? 'text/plain' : 'application/octet-stream';
}
