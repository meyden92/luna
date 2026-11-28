import { describe, expect, test } from 'bun:test';
import { applyAnalysis } from './apply-analysis';

const reply = { title: 'Red bicycle by a wall', keywords: ['bicycle', 'street'] };

describe('applyAnalysis: the title', () => {
  test('the first Analysis replaces the title, keeping the extension', () => {
    const result = applyAnalysis({ currentTitle: 'IMG_0042.JPG', currentTags: null, currentOriginalName: null, previous: null, reply });
    expect(result.title).toBe('Red bicycle by a wall.JPG');
    expect(result.setTitle).toBe('Red bicycle by a wall.JPG');
  });

  test('a title without an extension gets none', () => {
    const result = applyAnalysis({ currentTitle: 'screenshot', currentTags: null, currentOriginalName: null, previous: null, reply });
    expect(result.title).toBe('Red bicycle by a wall');
  });

  test('the new title goes through the upload filename sanitiser', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply: { ...reply, title: ' Before/after ' },
    });
    expect(result.title).toBe('Before_after.png');
  });

  test('a reply without a title leaves the title alone and sets none', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply: { ...reply, title: '  ' },
    });
    expect(result).toMatchObject({ title: 'a.png', setTitle: null, originalName: null });
  });

  test('a re-analysis replaces a title the previous Analysis set and the User left alone', () => {
    const result = applyAnalysis({
      currentTitle: 'Old guess.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
    });
    expect(result).toMatchObject({ title: 'Red bicycle by a wall.png', setTitle: 'Red bicycle by a wall.png' });
  });

  test('a re-analysis keeps a title the User changed since, and sets none', () => {
    const result = applyAnalysis({
      currentTitle: 'My bike.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
    });
    expect(result).toMatchObject({ title: 'My bike.png', setTitle: null });
  });

  test('a re-analysis after one that set no title keeps the title', () => {
    const result = applyAnalysis({
      currentTitle: 'My bike.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: null, setTags: [] },
      reply,
    });
    expect(result.title).toBe('My bike.png');
  });
});

describe('applyAnalysis: the Original name', () => {
  test('is the title the file had when its title was first replaced', () => {
    const result = applyAnalysis({ currentTitle: 'IMG_0042.JPG', currentTags: null, currentOriginalName: null, previous: null, reply });
    expect(result.originalName).toBe('IMG_0042.JPG');
  });

  test('is never overwritten by a later replacement', () => {
    const result = applyAnalysis({
      currentTitle: 'Old guess.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
    });
    expect(result.originalName).toBe('IMG_1.png');
  });

  test('stays as it was when the title is not replaced', () => {
    const kept = applyAnalysis({
      currentTitle: 'My bike.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
    });
    expect(kept.originalName).toBe('IMG_1.png');
  });
});

describe('applyAnalysis: the tags', () => {
  test('the first Analysis adds its keywords after the existing tags', () => {
    const result = applyAnalysis({ currentTitle: 'a.png', currentTags: 'web-upload', currentOriginalName: null, previous: null, reply });
    expect(result.tags).toBe('web-upload,bicycle,street');
    expect(result.setTags).toEqual(['bicycle', 'street']);
  });

  test('a keyword the file already had as a tag stays the User’s and is not recorded as set', () => {
    const result = applyAnalysis({ currentTitle: 'a.png', currentTags: 'street', currentOriginalName: null, previous: null, reply });
    expect(result.tags).toBe('street,bicycle');
    expect(result.setTags).toEqual(['bicycle']);
  });

  test('a re-analysis swaps out the keywords the previous Analysis set', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: 'web-upload,cat,sofa',
      currentOriginalName: null,
      previous: { setTitle: null, setTags: ['cat', 'sofa'] },
      reply,
    });
    expect(result.tags).toBe('web-upload,bicycle,street');
    expect(result.setTags).toEqual(['bicycle', 'street']);
  });

  test('a keyword the User removed since the previous Analysis is not added again', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: 'web-upload,bicycle',
      currentOriginalName: null,
      previous: { setTitle: null, setTags: ['bicycle', 'street'] },
      reply,
    });
    expect(result.tags).toBe('web-upload,bicycle');
    expect(result.setTags).toEqual(['bicycle']);
  });

  test('tags the User added since are kept', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: 'web-upload,cat,holiday',
      currentOriginalName: null,
      previous: { setTitle: null, setTags: ['cat'] },
      reply,
    });
    expect(result.tags).toBe('web-upload,holiday,bicycle,street');
  });
});
