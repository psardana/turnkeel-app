import { describe, expect, it } from 'vitest';
import { rowCount } from './listing-count';

describe('a listing row’s count', () => {
  it('reads "34 / 30" against the limit, and says how many over', () => {
    expect(rowCount('Turnkeel Clipper', 75)).toEqual({
      text: '16 / 75',
      over: null,
      label: '16 of 75 characters',
    });
    expect(rowCount('a'.repeat(34), 30)).toEqual({
      text: '34 / 30',
      over: '4 over',
      label: '34 characters, 4 over the limit of 30',
    });
  });

  it('is exactly at the limit without being over it', () => {
    expect(rowCount('abc', 3).over).toBeNull();
  });

  it('counts a character outside the Basic Multilingual Plane once, as a store does', () => {
    expect(rowCount('👍👍', 1).text).toBe('2 / 1');
  });

  it('with no limit says only how many characters', () => {
    expect(rowCount('Größe', null)).toEqual({
      text: '5 characters',
      over: null,
      label: '5 characters',
    });
  });
});
