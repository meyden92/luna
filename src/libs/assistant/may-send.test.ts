import { describe, expect, test } from 'bun:test';
import { assistantMaySend } from './may-send';

const allowed = { userSwitch: true, tokenAllows: true, privateAtUpload: false, explicit: false };

describe('assistantMaySend', () => {
  test('sends an image only when the switch is on, the Token allows it and it was not private at upload', () => {
    expect(assistantMaySend(allowed)).toBe(true);
    expect(assistantMaySend({ ...allowed, userSwitch: false })).toBe(false);
    expect(assistantMaySend({ ...allowed, tokenAllows: false })).toBe(false);
    expect(assistantMaySend({ ...allowed, privateAtUpload: true })).toBe(false);
  });

  test("the User's explicit request overrides all three", () => {
    expect(assistantMaySend({ userSwitch: false, tokenAllows: false, privateAtUpload: true, explicit: true })).toBe(true);
  });
});
