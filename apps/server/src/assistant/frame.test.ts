import { describe, expect, it } from 'vitest';
import { cleanAnswer, frameItem } from './frame.js';

/* What an answer may hold when it reaches the page. */

describe('cleanAnswer', () => {
  it('drops every character that changes the direction of text', () => {
    const direction = ['‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩', '‎', '‏', '؜'];
    for (const char of direction) {
      expect(cleanAnswer(`a${char}b`), `U+${char.codePointAt(0)!.toString(16)}`).toBe('ab');
    }
  });

  it('drops format characters, the zero-width ones, U+FEFF and the soft hyphen among them', () => {
    for (const char of ['​', '‌', '‍', '⁠', '﻿', '­', '᠎']) {
      expect(cleanAnswer(`in${char}visible`), `U+${char.codePointAt(0)!.toString(16)}`).toBe(
        'invisible',
      );
    }
  });

  it('drops the whole tag block, U+E0000 to U+E007F', () => {
    const tags = Array.from({ length: 0x80 }, (_, i) => String.fromCodePoint(0xe0000 + i)).join('');
    expect(cleanAnswer(`hidden${tags}text`)).toBe('hiddentext');
    // Characters next to the block stay.
    expect(cleanAnswer('\u{E0080}')).toBe('\u{E0080}');
  });

  it('turns the line and paragraph separators into line breaks', () => {
    expect(cleanAnswer('one two three')).toBe('one\ntwo\nthree');
  });

  it('keeps line breaks, tabs and ordinary text, and drops other control characters', () => {
    expect(cleanAnswer('a\tb\r\nc\rd\u0007e\u009bf é 日本')).toBe('a\tb\nc\ndef é 日本');
  });
});

describe('frameItem', () => {
  it('the marker value is new for every call', () => {
    const input = { head: 'Card', entries: [] };
    const marker = (data: string) => /=== data ([0-9a-f]{32}) ===/.exec(data)?.[1];
    const first = marker(frameItem(input).data);
    const second = marker(frameItem(input).data);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
  });
});
