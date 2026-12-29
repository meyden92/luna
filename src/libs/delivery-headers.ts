// Browsers run script in HTML, SVG and XML documents, so only types that cannot carry any are shown in place.
const INLINE_TYPES = /^(?:image\/(?!svg)[\w.+-]+|video\/[\w.+-]+|audio\/[\w.+-]+|text\/plain|application\/(?:pdf|json))$/;

/**
 * Headers that keep an uploaded file from running as a page of the app's own origin.
 * `contentType` comes from the uploader and is not trusted. `<img>`, `<video>` and `<audio>` ignore all three.
 */
export function deliverySecurityHeaders(contentType: string): Record<string, string> {
  const mediaType = contentType.split(';')[0]!.trim().toLowerCase();
  return {
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': INLINE_TYPES.test(mediaType) ? 'inline' : 'attachment',
    // A sandboxed document cannot show a PDF, nor send the cookies its player needs for a private video. The match on
    // the whole value keeps a crafted type such as `application/pdf;,text/html` in the sandbox.
    ...(INLINE_TYPES.test(contentType) ? {} : { 'Content-Security-Policy': 'sandbox' }),
  };
}
