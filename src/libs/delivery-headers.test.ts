import { describe, expect, test } from 'bun:test';
import { deliverySecurityHeaders } from './delivery-headers';

describe('deliverySecurityHeaders', () => {
  test.each([
    'text/html',
    'TEXT/HTML; charset=utf-8',
    'image/svg+xml',
    'image/SVG+xml;charset=utf-8',
    'application/xhtml+xml',
    'text/xml',
    'image/png,text/html',
    'application/octet-stream',
    '',
  ])('%p is downloaded and sandboxed', (contentType) => {
    expect(deliverySecurityHeaders(contentType)).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': 'sandbox',
    });
  });

  test.each(['image/png', 'video/mp4', 'audio/mpeg', 'text/plain;charset=utf-8'])('%p is shown in place, sandboxed', (contentType) => {
    expect(deliverySecurityHeaders(contentType)).toMatchObject({
      'Content-Disposition': 'inline',
      'Content-Security-Policy': 'sandbox',
    });
  });

  test('a PDF is shown in place without the sandbox, a type only starting like one is not', () => {
    expect(deliverySecurityHeaders('application/pdf')).toEqual({ 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
    expect(deliverySecurityHeaders('application/pdf;,text/html')).toHaveProperty('Content-Security-Policy', 'sandbox');
  });
});
