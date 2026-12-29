import { describe, expect, test } from 'bun:test';
import { parseRenditionParamSegment } from './rendition-params';

const size = (segment: string) => {
  const { w, h } = parseRenditionParamSegment(segment).params;
  return { w, h };
};

describe('rendition parameters', () => {
  test('a size between two steps gets the next one up, so neighbouring sizes share a rendition', () => {
    expect(size('w=601')).toEqual({ w: 800, h: undefined });
    expect(size('w=799')).toEqual({ w: 800, h: undefined });
    expect(size('h=17')).toEqual({ w: undefined, h: 64 });
  });

  test('a box keeps its proportions', () => {
    expect(size('w=320,h=180')).toEqual({ w: 400, h: 225 });
    expect(size('w=180,h=320')).toEqual({ w: 225, h: 400 });
  });

  test('dpr only counts through the size it leads to', () => {
    expect(parseRenditionParamSegment('w=300,dpr=2')).toEqual(parseRenditionParamSegment('w=600'));
    expect(parseRenditionParamSegment('w=300,dpr=1.83')).toEqual(parseRenditionParamSegment('w=600'));
    expect(parseRenditionParamSegment('dpr=2.5')).toEqual(parseRenditionParamSegment(''));
    expect(size('w=4096,dpr=3')).toEqual({ w: 4096, h: undefined });
  });

  test('quality goes up to the next step', () => {
    expect(parseRenditionParamSegment('q=20').params.q).toBe(50);
    expect(parseRenditionParamSegment('q=76').params.q).toBe(95);
  });

  test('says whether the Accept header picked the format', () => {
    expect(parseRenditionParamSegment('w=100', 'image/webp')).toMatchObject({ negotiated: true, params: { fmt: 'webp' } });
    expect(parseRenditionParamSegment('w=100,fmt=png', 'image/webp')).toMatchObject({ negotiated: false, params: { fmt: 'png' } });
  });
});
