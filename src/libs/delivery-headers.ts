// Browsers run script in HTML, SVG and XML documents, so only types that cannot carry any are shown in place.
const INLINE_TYPES = /^(?:image\/(?!svg)[\w.+-]+|video\/[\w.+-]+|audio\/[\w.+-]+|text\/plain|application\/pdf)$/;

/**
 * Headers that keep an uploaded file from running as a page of the app's own origin.
 * `contentType` comes from the uploader and is not trusted. `<img>`, `<video>` and `<audio>` ignore all three.
 */
export function deliverySecurityHeaders(contentType: string): Record<string, string> {
  const mediaType = contentType.split(';')[0]!.trim().toLowerCase();
  return {
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': INLINE_TYPES.test(mediaType) ? 'inline' : 'attachment',
    // Chrome's PDF viewer does not load in a sandboxed document. The exact match keeps a crafted type such as
    // `application/pdf;,text/html` in the sandbox.
    ...(contentType === 'application/pdf' ? {} : { 'Content-Security-Policy': 'sandbox' }),
  };
}
