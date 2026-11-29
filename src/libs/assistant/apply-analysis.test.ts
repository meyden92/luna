import { describe, expect, test } from 'bun:test';
import { applyAnalysis, isMeaninglessFileName } from './apply-analysis';

const reply = { title: 'Red bicycle by a wall', keywords: ['bicycle', 'street'] };

describe('applyAnalysis: the title', () => {
  test('the first Analysis replaces a meaningless title, keeping the extension', () => {
    const result = applyAnalysis({
      currentTitle: 'Screenshot 2026-11-29 at 00.46.34.JPG',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: true,
    });
    expect(result.title).toBe('Red bicycle by a wall.JPG');
    expect(result.setTitle).toBe('Red bicycle by a wall.JPG');
  });

  test('a title without an extension gets none', () => {
    const result = applyAnalysis({
      currentTitle: 'screenshot',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: true,
    });
    expect(result.title).toBe('Red bicycle by a wall');
  });

  test('the new title goes through the upload filename sanitiser', () => {
    const result = applyAnalysis({
      currentTitle: 'image.png',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply: { ...reply, title: ' Before/after ' },
      replaceTitles: true,
    });
    expect(result.title).toBe('Before_after.png');
  });

  test('a reply without a title leaves the title alone and sets none', () => {
    const result = applyAnalysis({
      currentTitle: 'image.png',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply: { ...reply, title: '  ' },
      replaceTitles: true,
    });
    expect(result).toMatchObject({ title: 'image.png', setTitle: null, originalName: null });
  });

  test('the first Analysis keeps a title that says something, and sets none', () => {
    const result = applyAnalysis({
      currentTitle: 'IMG_0774.jpeg',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: true,
    });
    expect(result).toMatchObject({ title: 'IMG_0774.jpeg', setTitle: null, originalName: null });
  });

  test('with titles off, the first Analysis keeps even a meaningless title but still adds its keywords', () => {
    const result = applyAnalysis({
      currentTitle: 'Screenshot.png',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: false,
    });
    expect(result).toMatchObject({ title: 'Screenshot.png', setTitle: null, originalName: null, setTags: ['bicycle', 'street'] });
  });

  test('with titles off, a re-analysis keeps the title the previous Analysis set', () => {
    const result = applyAnalysis({
      currentTitle: 'Old guess.png',
      currentTags: null,
      currentOriginalName: 'image.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
      replaceTitles: false,
    });
    expect(result).toMatchObject({ title: 'Old guess.png', setTitle: null, originalName: 'image.png' });
  });

  test('a re-analysis replaces a title the previous Analysis set and the User left alone', () => {
    const result = applyAnalysis({
      currentTitle: 'Old guess.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
      replaceTitles: true,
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
      replaceTitles: true,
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
      replaceTitles: true,
    });
    expect(result.title).toBe('My bike.png');
  });
});

describe('applyAnalysis: the Original name', () => {
  test('is the title the file had when its title was first replaced', () => {
    const result = applyAnalysis({
      currentTitle: 'Bildschirmfoto 2026-11-12 um 00.57.19.png',
      currentTags: null,
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: true,
    });
    expect(result.originalName).toBe('Bildschirmfoto 2026-11-12 um 00.57.19.png');
  });

  test('is never overwritten by a later replacement', () => {
    const result = applyAnalysis({
      currentTitle: 'Old guess.png',
      currentTags: null,
      currentOriginalName: 'IMG_1.png',
      previous: { setTitle: 'Old guess.png', setTags: [] },
      reply,
      replaceTitles: true,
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
      replaceTitles: true,
    });
    expect(kept.originalName).toBe('IMG_1.png');
  });
});

describe('applyAnalysis: the tags', () => {
  test('the first Analysis adds its keywords after the existing tags', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: 'web-upload',
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: true,
    });
    expect(result.tags).toBe('web-upload,bicycle,street');
    expect(result.setTags).toEqual(['bicycle', 'street']);
  });

  test('a keyword the file already had as a tag stays the User’s and is not recorded as set', () => {
    const result = applyAnalysis({
      currentTitle: 'a.png',
      currentTags: 'street',
      currentOriginalName: null,
      previous: null,
      reply,
      replaceTitles: true,
    });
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
      replaceTitles: true,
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
      replaceTitles: true,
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
      replaceTitles: true,
    });
    expect(result.tags).toBe('web-upload,holiday,bicycle,street');
  });
});

describe('isMeaninglessFileName', () => {
  test('a name that says something is kept', () => {
    for (const name of [
      'Dramatic Red 1.png',
      'IMG_0774.jpeg',
      'eso64_2026-11-29_00-46-34.png',
      'chrome_6fHk2LmQ9a.png',
      'Screenshot_von_Max.png',
    ]) {
      expect(isMeaninglessFileName(name), name).toBe(false);
    }
  });

  test('a screenshot or image name with only dates and numbers, a bare date, a hash or a UUID says nothing', () => {
    for (const name of [
      'Bildschirmfoto 2026-11-12 um 00.57.19.png',
      'Screenshot.png',
      'Screenshot (3).png',
      'Screenshot 2026-11-29 at 00.46.34.png',
      'image.png',
      '20261129_004634.jpg',
      '3f2b8c1e-9d4a-4f6b-8e2a-1c5d7b9e0f13.webp',
    ]) {
      expect(isMeaninglessFileName(name), name).toBe(true);
    }
  });
});
