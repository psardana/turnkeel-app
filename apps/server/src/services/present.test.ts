import { describe, expect, it } from 'vitest';
import { cleanName } from './present.js';

describe('cleanName, the name in a `by` label', () => {
  it('drops control characters, line breaks, brackets and quotation marks, and cuts at 40', () => {
    expect(cleanName('Dana\n(admin) "x"')).toBe('Dana admin x');
    expect(cleanName('x'.repeat(50))).toHaveLength(40);
  });

  it('drops format characters: direction controls, zero-width characters, the byte order mark', () => {
    expect(cleanName('Mia‮ nimda')).toBe('Mia nimda');
    expect(cleanName('Mi​a⁦ Member⁩﻿')).toBe('Mia Member');
    expect(cleanName('Ann Lee')).toBe('Ann Lee');
  });
});
