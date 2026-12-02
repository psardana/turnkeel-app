import { describe, expect, it } from 'vitest';
import { RANK_MAX_LENGTH, compareRanks, isRank, rankBetween, spreadRanks } from './index.js';

/** A small random generator with a seed, so a failure can be run again. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('rank: one fractional-index order per project', () => {
  it('gives an empty project a first rank, and a rank after it', () => {
    const first = rankBetween(null, null);
    expect(isRank(first)).toBe(true);
    const second = rankBetween(first, null);
    expect(compareRanks(first, second)).toBeLessThan(0);
  });

  it('always finds room between two neighbours, before the first and after the last', () => {
    const next = random(7);
    const ranks = [rankBetween(null, null)];
    for (let round = 0; round < 2000; round += 1) {
      const index = Math.floor(next() * (ranks.length + 1));
      const low = index === 0 ? null : ranks[index - 1]!;
      const high = index === ranks.length ? null : ranks[index]!;
      const rank = rankBetween(low, high);
      expect(isRank(rank), rank).toBe(true);
      if (low !== null) expect(compareRanks(low, rank), `${low} < ${rank}`).toBeLessThan(0);
      if (high !== null) expect(compareRanks(rank, high), `${rank} < ${high}`).toBeLessThan(0);
      ranks.splice(index, 0, rank);
    }
    expect([...ranks].sort(compareRanks)).toEqual(ranks);
  });

  it('stays short when cards are only ever added at the end', () => {
    let last = rankBetween(null, null);
    for (let count = 0; count < 10_000; count += 1) {
      const next = rankBetween(last, null);
      expect(compareRanks(last, next)).toBeLessThan(0);
      last = next;
    }
    expect(last.length).toBeLessThanOrEqual(4);
  });

  it('keeps room when a card is moved to the top again and again', () => {
    let first = rankBetween(null, null);
    for (let count = 0; count < 500; count += 1) {
      const top = rankBetween(null, first);
      expect(compareRanks(top, first)).toBeLessThan(0);
      expect(isRank(top)).toBe(true);
      first = top;
    }
  });

  it('orders by character code: digits, then capitals, then small letters', () => {
    expect(compareRanks('9', 'A')).toBeLessThan(0);
    expect(compareRanks('Z', 'a')).toBeLessThan(0);
    expect(compareRanks('a', 'a1')).toBeLessThan(0);
  });

  it('refuses neighbours out of order, and a rank that ends in 0', () => {
    expect(() => rankBetween('b', 'a')).toThrow(RangeError);
    expect(() => rankBetween('a', 'a')).toThrow(RangeError);
    expect(() => rankBetween('a0', null)).toThrow(RangeError);
    expect(isRank('a0')).toBe(false);
  });
});

describe('spreadRanks: the order spread again', () => {
  it('gives short ranks in order, of one width, with room between each two', () => {
    for (const count of [1, 2, 30, 61, 62, 1000, 1921, 1922, 5000]) {
      const ranks = spreadRanks(count);
      expect(ranks).toHaveLength(count);
      expect(ranks.every(isRank), String(count)).toBe(true);
      expect(new Set(ranks.map((rank) => rank.length)).size).toBe(1);
      for (let index = 1; index < ranks.length; index += 1) {
        expect(compareRanks(ranks[index - 1]!, ranks[index]!), String(count)).toBe(-1);
        expect(() => rankBetween(ranks[index - 1]!, ranks[index]!)).not.toThrow();
      }
      expect(ranks[0]!.length).toBeLessThanOrEqual(count < 1922 ? 2 : 3);
    }
    expect(spreadRanks(0)).toEqual([]);
    expect(RANK_MAX_LENGTH).toBe(64);
  });
});
