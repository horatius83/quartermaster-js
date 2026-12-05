import { describe, expect, it } from 'vitest';
import { coinParts, coins, coinsFromParts, isNumeric, numberFormat, parsePrice, roundHalfAway } from '../src/lib/money.js';

describe('coins', () => {
  it.each([
    [0, '0 gp'],
    [1, '1 cp'],
    [10, '1 sp'],
    [100, '1 gp'],
    [1234, '12 gp 3 sp 4 cp'],
    [150_000, '1,500 gp'],
    [-250, '−2 gp 5 sp'],
    [2_147_483_647, '21,474,836 gp 4 sp 7 cp'],
  ])('writes %i cp as %s', (cp, text) => {
    expect(coins(cp)).toBe(text);
  });
});

describe('coin parts', () => {
  it('splits copper into gp, sp and cp', () => {
    expect(coinParts(1234)).toEqual({ gp: 12, sp: 3, cp: 4 });
  });

  it('adds parts back up, ignoring negatives', () => {
    expect(coinsFromParts(12, 3, 4)).toBe(1234);
    expect(coinsFromParts(-5, 2, -1)).toBe(20);
  });
});

describe('parsePrice', () => {
  it.each([
    ['15 gp', 1500],
    ['5sp', 50],
    ['1 gp 5 sp', 150],
    ['2.5 gp', 250],
    ['12', 1200],
    ['0.05', 5],
    ['3 c', 3],
    ['  7 GP ', 700],
    ['1,500 gp', 150_000],
    ['1,234,567 gp', 123_456_700],
    ['1,500.5 gp', 150_050],
    ['10 gp, 5 sp', 1050],
  ])('reads %j as %i cp', (text, cp) => {
    expect(parsePrice(text)).toBe(cp);
  });

  it.each(['', '   ', 'free', 'gp', '1,500'])('refuses %j', (text) => {
    // A bare "1,500" could as well be a decimal comma.
    expect(parsePrice(text)).toBeNull();
  });

  it('only takes commas before three digits and a coin as grouping', () => {
    // "1,50 gp" isn't grouped, so only "50 gp" is read.
    expect(parsePrice('1,50 gp')).toBe(5000);
  });

  it('adds up every coin it finds, unless asked for the whole text', () => {
    expect(parsePrice('12 gp (was 15 gp)')).toBe(2700);
    expect(parsePrice('12 gp (was 15 gp)', true)).toBeNull();
    expect(parsePrice('1 gp 5 sp', true)).toBe(150);
    expect(parsePrice('1,500 gp', true)).toBe(150_000);
  });

  it('refuses a number too big to be one', () => {
    expect(parsePrice('1e400')).toBeNull();
  });
});

describe('number helpers', () => {
  it('formats thousands like number_format', () => {
    expect(numberFormat(0)).toBe('0');
    expect(numberFormat(999)).toBe('999');
    expect(numberFormat(1000)).toBe('1,000');
    expect(numberFormat(-1234567)).toBe('-1,234,567');
  });

  it('knows numeric text like is_numeric', () => {
    for (const yes of ['1', '-1', '+2.5', '.5', '5.', '1e3', ' 7 ']) expect(isNumeric(yes), yes).toBe(true);
    for (const no of ['', 'abc', '1,000', '1 gp', '0x1A', '.']) expect(isNumeric(no), no).toBe(false);
  });

  it('rounds halves away from zero like round()', () => {
    expect(roundHalfAway(2.5)).toBe(3);
    expect(roundHalfAway(-2.5)).toBe(-3);
    expect(roundHalfAway(-2.4)).toBe(-2);
  });
});
