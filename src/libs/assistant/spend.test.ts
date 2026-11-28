import { describe, expect, test } from 'bun:test';
import { assistantModel } from './models';
import { callCostUsd, spendingCapRefusal, spendingCapState, spendMonth } from './spend';

const haiku = assistantModel('claude-haiku-5-5');
const opus = assistantModel('claude-opus-5-5');
if (!(haiku && opus)) throw new Error('model list changed');

describe('callCostUsd', () => {
  test('prices input and output tokens separately per million', () => {
    expect(callCostUsd(haiku, 1_000_000, 1_000_000)).toBe(0.6);
    expect(callCostUsd(opus, 2_000, 500)).toBe(0.018);
  });

  test('keeps fractions of a cent up to the micro-dollar', () => {
    expect(callCostUsd(haiku, 1234, 321)).toBe(0.000284);
  });

  test('a call without tokens is free', () => {
    expect(callCostUsd(opus, 0, 0)).toBe(0);
  });
});

describe('spendingCapState', () => {
  test('no cap is never reached', () => {
    expect(spendingCapState(null, 1_000_000)).toEqual({ capUsd: null, spentUsd: 1_000_000, reached: false });
  });

  test('is reached exactly when the spend equals the cap, decimal sums included', () => {
    expect(spendingCapState(5, 4.999999).reached).toBe(false);
    expect(spendingCapState(5, 5).reached).toBe(true);
    expect(spendingCapState(5, 7.25).reached).toBe(true);
    expect(spendingCapState(0.09, 0.06 + 0.03).reached).toBe(true);
  });
});

describe('spendingCapRefusal', () => {
  test('refuses only once the cap is reached, naming it', () => {
    expect(spendingCapRefusal(spendingCapState(5, 1))).toBeNull();
    expect(spendingCapRefusal(spendingCapState(null, 99))).toBeNull();
    expect(spendingCapRefusal(spendingCapState(5, 5))).toContain('5');
  });
});

describe('spendMonth', () => {
  test('is the UTC calendar month, its last millisecond included and the next midnight excluded', () => {
    const november = spendMonth(new Date('2026-11-30T23:59:59.999Z'));
    expect(november.from.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(november.to.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    const december = spendMonth(new Date('2026-12-01T00:00:00.000Z'));
    expect(december.from.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(spendMonth(new Date('2026-12-31T12:00:00Z')).to.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});
