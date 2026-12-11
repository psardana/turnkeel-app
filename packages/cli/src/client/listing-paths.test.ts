import { describe, expect, it } from 'vitest';
import { filesNamedIn } from './listing-paths.js';

describe('the files a listing file names, as the CLI reads them', () => {
  it('takes the file fields of each row with their lines, and nothing from the front matter, an intro or a value', () => {
    const text = [
      '---',
      'id: store',
      'file: front.png',
      '---',
      '- file: intro.png',
      '## Group',
      '- file: group-intro.png',
      '### Row',
      '- id: row',
      '',
      '- file: a.png',
      '- file: b.pdf',
      '',
      'The value',
      '- file: in-the-value.png',
      '### Next',
      '- id: next',
      '- file: c.mp4',
    ].join('\n');
    expect(filesNamedIn(text)).toEqual([
      { path: 'a.png', line: 11 },
      { path: 'b.pdf', line: 12 },
      { path: 'c.mp4', line: 18 },
    ]);
  });

  it('reads a file with Windows line ends the same', () => {
    expect(filesNamedIn('## G\r\n### R\r\n- id: r\r\n- file: x.png\r\n')).toEqual([
      { path: 'x.png', line: 4 },
    ]);
  });
});
