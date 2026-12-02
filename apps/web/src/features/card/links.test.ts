import { describe, expect, it } from 'vitest';
import { isWebAddress } from './card-view';

describe('the links of a card', () => {
  it('draws an address as a link only for http and https', () => {
    expect(isWebAddress('https://example.com/spec')).toBe(true);
    expect(isWebAddress('http://example.com')).toBe(true);
    for (const url of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<b>x</b>',
      'vbscript:x',
      'file:///etc/passwd',
      '//example.com',
      'example.com',
      '',
    ]) {
      expect(isWebAddress(url), url).toBe(false);
    }
  });
});
