/**
 * The order of a project's cards (`rank`): one fractional-index string per
 * card, compared character by character. Between any two ranks there is always room for
 * another, so a card is put between two neighbours without touching any other card.
 *
 * The digits are 0-9, A-Z and a-z, in that order, which is the order of their character
 * codes, so a plain comparison of two strings (`<`, or `COLLATE "C"` in SQL) orders ranks.
 * A rank never ends in 0: between `a` and `a0` there would be nothing.
 */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const FIRST = DIGITS[Math.floor(BASE / 2)]!;

/**
 * How many digits `rankAfter` counts in. A card appended after the last one takes the
 * next number at this width, so a project can append this many cards, 62 to the power
 * of four, before ranks grow longer.
 */
const APPEND_WIDTH = 4;

const rankPattern = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

/** True when `value` is a rank: digits of the alphabet, not ending in 0. */
export function isRank(value: string): boolean {
  return rankPattern.test(value);
}

/** Orders two ranks. Ranks are compared by character code, never by locale. */
export function compareRanks(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const digitOf = (char: string | undefined): number =>
  char === undefined ? 0 : DIGITS.indexOf(char);

/**
 * A rank between `low` and `high`. `low` is '' for "before everything", `high` is null
 * for "after everything". Requires `low < high`.
 */
function midpoint(low: string, high: string | null): string {
  if (high !== null) {
    // Take the common prefix, reading a missing digit of `low` as 0.
    let n = 0;
    while ((low[n] ?? DIGITS[0]) === high[n]) n += 1;
    if (n > 0) return high.slice(0, n) + midpoint(low.slice(n), high.slice(n));
  }
  const digitLow = low === '' ? 0 : digitOf(low[0]);
  const digitHigh = high === null ? BASE : digitOf(high[0]);
  if (digitHigh - digitLow > 1) return DIGITS[Math.round((digitLow + digitHigh) / 2)]!;
  // The first digits are neighbours: keep `low`'s, or take `high`'s when it has more after it.
  if (high !== null && high.length > 1) return high.slice(0, 1);
  return DIGITS[digitLow]! + midpoint(low.slice(1), null);
}

/** The first rank after `low`, counting at a fixed width so that appending stays short. */
function after(low: string): string {
  const digits = Array.from({ length: APPEND_WIDTH }, (_, index) => digitOf(low[index]));
  for (let index = APPEND_WIDTH - 1; index >= 0; index -= 1) {
    if (digits[index]! < BASE - 1) {
      digits[index]! += 1;
      const next = digits
        .slice(0, index + 1)
        .map((digit) => DIGITS[digit])
        .join('');
      // A rank never ends in 0, and `next` is greater than `low` in its first digits.
      return next.replace(/0+$/, '') || midpoint(low, null);
    }
    digits[index] = 0;
  }
  // Every digit of the width is the last one: grow longer.
  return midpoint(low, null);
}

/**
 * A rank strictly between two neighbours. `low` null
 * means before everything and `high` null after everything; both null gives the first
 * rank of an empty project. Throws when the two are not in order, which a caller
 * avoids by not asking for a place between two cards of the same rank.
 */
export function rankBetween(low: string | null, high: string | null): string {
  if (low !== null && !isRank(low)) throw new RangeError(`Not a rank: ${low}`);
  if (high !== null && !isRank(high)) throw new RangeError(`Not a rank: ${high}`);
  if (low === null && high === null) return FIRST;
  if (high === null) return after(low ?? '');
  if (low !== null && compareRanks(low, high) >= 0) {
    throw new RangeError(`No rank between ${low} and ${high}: they are not in order.`);
  }
  return midpoint(low ?? '', high);
}

/**
 * The longest rank a card is given. A place found between two neighbours that would be
 * longer, or two neighbours with the same rank, make the project's order be spread
 * again (`spreadRanks`) before the card is placed.
 */
export const RANK_MAX_LENGTH = 64;

/** The rank of the number `value` written in `width` digits. */
function digitsOf(value: number, width: number): string {
  let text = '';
  let rest = value;
  for (let index = 0; index < width; index += 1) {
    text = DIGITS[rest % BASE]! + text;
    rest = Math.floor(rest / BASE);
  }
  return text;
}

/**
 * `count` ranks in order, spread evenly over the shortest width that leaves room of at
 * least one rank between two neighbours. None ends in 0, and all have the same width,
 * so they order as their numbers do. A thousand cards take two digits, and a project
 * would need more than 7 million to take five.
 */
export function spreadRanks(count: number): string[] {
  if (count <= 0) return [];
  let width = 1;
  while (Math.floor(BASE ** width / (count + 1)) < 2) width += 1;
  const step = Math.floor(BASE ** width / (count + 1));
  return Array.from({ length: count }, (_, index) => {
    let value = (index + 1) * step;
    // A rank never ends in 0. The step is at least 2, so the next one is still above.
    if (value % BASE === 0) value += 1;
    return digitsOf(value, width);
  });
}
