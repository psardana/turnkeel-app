import { describe, expect, it } from 'vitest';
import { characterCount, parseListingFiles, type ParsedListing } from './listing-file.js';

/** An example listing file. */
const example = `---
id: chrome-web-store
title: Chrome Web Store
store: chrome
---

Fill these in on the developer dashboard. Nothing here uploads anything.

| Fact | Value |
|---|---|
| Category | Productivity |

## Store listing

Shown to everyone who finds the extension in the store.

### Name
- id: name
- limit: 75

Turnkeel Clipper

### Summary
- id: summary
- limit: 132
- locale: de
- where: Store listing tab, Description
- link: https://chrome.google.com/webstore/devconsole
- note: The store cuts the summary off in search results, so the first words matter.

Speichern Sie jede Seite mit einem Klick.
`;

function parseOne(text: string, path = '.turnkeel/listings/chrome.md'): ParsedListing {
  const result = parseListingFiles([{ path, text }]);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  const [listing] = result.listings;
  if (!listing) throw new Error('no listing');
  return listing;
}

function problemsOf(text: string): { line: number; message: string }[] {
  const result = parseListingFiles([{ path: '.turnkeel/listings/x.md', text }]);
  if (result.ok) throw new Error('expected problems');
  for (const problem of result.problems) expect(problem.file).toBe('.turnkeel/listings/x.md');
  return result.problems.map(({ line, message }) => ({ line, message }));
}

const head = '---\nid: x\ntitle: X\nstore: other\n---\n\n## Group\n\n';

describe('parseListingFiles', () => {
  it('reads the example: the front matter, the intro, a group with its intro, and the rows in file order', () => {
    const listing = parseOne(example);
    expect(listing).toMatchObject({
      key: 'chrome-web-store',
      title: 'Chrome Web Store',
      store: 'chrome',
      sourceFile: '.turnkeel/listings/chrome.md',
    });
    expect(listing.intro).toBe(
      'Fill these in on the developer dashboard. Nothing here uploads anything.\n\n| Fact | Value |\n|---|---|\n| Category | Productivity |',
    );
    expect(listing.groups).toEqual([
      { title: 'Store listing', intro: 'Shown to everyone who finds the extension in the store.' },
    ]);
    expect(listing.rows.map((row) => [row.n, row.key, row.label, row.group])).toEqual([
      [1, 'name', 'Name', 'Store listing'],
      [2, 'summary', 'Summary', 'Store listing'],
    ]);
  });

  it('reads every field of a row: id, limit, locale, where, do, when, link, note and file', () => {
    const listing = parseOne(`${head}### Upload the screenshots
- id: shots
- limit: 30
- locale: de-CH
- where: Store listing tab
- do: Drag the five files in
- when: After the build is approved
- link: https://example.com/console
- note: The store **crops** wide pictures.
- file: assets/store/shot-1.png
- file: assets/store/shot-2.png

Erste Zeile
`);
    expect(listing.rows[0]).toEqual({
      key: 'shots',
      n: 1,
      group: 'Group',
      label: 'Upload the screenshots',
      value: 'Erste Zeile',
      limit: 30,
      locale: 'de-CH',
      where: 'Store listing tab',
      do: 'Drag the five files in',
      when: 'After the build is approved',
      link: 'https://example.com/console',
      note: 'The store **crops** wide pictures.',
      files: ['assets/store/shot-1.png', 'assets/store/shot-2.png'],
      fileLines: { 'assets/store/shot-1.png': 18, 'assets/store/shot-2.png': 19 },
      line: 9,
    });
  });

  it('leaves out what a row does not set', () => {
    const [row] = parseOne(`${head}### Name\n- id: name\n\nOnly a value\n`).rows;
    expect(row).toMatchObject({
      limit: null,
      locale: null,
      where: null,
      do: null,
      when: null,
      link: null,
      note: null,
      files: [],
    });
  });

  it('copies the value exactly: inner blank lines, Markdown, spaces and list marks stay; blank lines at its ends go', () => {
    const value = '  Indented first line\n\n- a dash that is text\n## not a heading here?\nlast  ';
    const [row] = parseOne(`${head}### Description\n- id: description\n\n\n${value}\n\n\n`).rows;
    // A `##` inside a value is a new group, so the value stops before it.
    expect(row?.value).toBe('  Indented first line\n\n- a dash that is text');
    const [kept] = parseOne(
      `${head}### Description\n- id: description\n\nLine one\n\n#### A small heading\n  - item\nTail  \n`,
    ).rows;
    expect(kept?.value).toBe('Line one\n\n#### A small heading\n  - item\nTail  ');
  });

  it('allows a row with nothing to paste, as a step', () => {
    const [row] = parseOne(
      `${head}### Accept the agreement\n- id: agree\n- do: Press Accept\n`,
    ).rows;
    expect(row?.value).toBe('');
    expect(row?.do).toBe('Press Accept');
  });

  it('keeps several groups with their own intros, and numbers the rows across them', () => {
    const listing = parseOne(`---
id: steps
title: Store steps
store: appstore
---

## Before you start

- A paid developer account

### Agree
- id: agree

## Privacy

| Data | Collected |
|---|---|
| Email | No |

### Answer
- id: answer
`);
    expect(listing.intro).toBeNull();
    expect(listing.groups).toEqual([
      { title: 'Before you start', intro: '- A paid developer account' },
      { title: 'Privacy', intro: '| Data | Collected |\n|---|---|\n| Email | No |' },
    ]);
    expect(listing.rows.map((row) => [row.n, row.group])).toEqual([
      [1, 'Before you start'],
      [2, 'Privacy'],
    ]);
  });

  it('takes every store', () => {
    for (const store of ['appstore', 'play', 'chrome', 'firefox', 'social', 'other']) {
      expect(parseOne(`---\nid: x\ntitle: X\nstore: ${store}\n---\n`).store).toBe(store);
    }
  });

  it('keeps the listing ids unique over all the files', () => {
    const result = parseListingFiles([
      { path: 'a.md', text: '---\nid: same\ntitle: A\nstore: other\n---\n' },
      { path: 'b.md', text: '---\nid: SAME\ntitle: B\nstore: other\n---\n' },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatchObject({ file: 'b.md', line: 1 });
  });

  describe('fails with the file and line', () => {
    it.each([
      ['no front matter', '## Group\n', 1, /starts with front matter/],
      ['front matter not closed', '---\nid: x\n', 1, /not closed/],
      ['no id', '---\ntitle: X\nstore: other\n---\n', 1, /no id/],
      ['no title', '---\nid: x\nstore: other\n---\n', 1, /no title/],
      ['an unknown store', '---\nid: x\ntitle: X\nstore: shop\n---\n', 4, /store is one of/],
      [
        'an unknown front matter field',
        '---\nid: x\ntitle: X\nstore: other\nowner: me\n---\n',
        5,
        /no field "owner"/,
      ],
      [
        'a row before any group',
        '---\nid: x\ntitle: X\nstore: other\n---\n### Name\n- id: n\n',
        6,
        /under a group/,
      ],
      ['a row with no id', `${head}### Name\n- limit: 5\n`, 9, /no id/],
      ['a row id used twice', `${head}### A\n- id: a\n### B\n- id: A\n`, 11, /used twice/],
      ['an unknown row field', `${head}### A\n- id: a\n- colour: red\n`, 11, /no such field/],
      ['a field given twice', `${head}### A\n- id: a\n- limit: 5\n- limit: 6\n`, 12, /given twice/],
      ['a limit that is no number', `${head}### A\n- id: a\n- limit: thirty\n`, 11, /whole number/],
      ['a limit of 0', `${head}### A\n- id: a\n- limit: 0\n`, 11, /whole number/],
      [
        'a locale that is no language tag',
        `${head}### A\n- id: a\n- locale: German!\n`,
        11,
        /language tag/,
      ],
      [
        'a link that is not http',
        `${head}### A\n- id: a\n- link: ftp://x.example\n`,
        11,
        /http or https/,
      ],
      [
        'a file that climbs out',
        `${head}### A\n- id: a\n- file: ../secret.png\n`,
        11,
        /relative path/,
      ],
      ['an absolute file', `${head}### A\n- id: a\n- file: /etc/passwd\n`, 11, /relative path/],
      ['a hidden file', `${head}### A\n- id: a\n- file: .env\n`, 11, /hidden/],
      ['a file in a hidden folder', `${head}### A\n- id: a\n- file: .git/config\n`, 11, /hidden/],
      [
        'a file in a hidden folder further in',
        `${head}### A\n- id: a\n- file: a/.ssh/id.png\n`,
        11,
        /hidden/,
      ],
      [
        'a file that is no image, video or PDF',
        `${head}### A\n- id: a\n- file: keys/id_rsa\n`,
        11,
        /not an image, a video or a PDF/,
      ],
      ['a text file', `${head}### A\n- id: a\n- file: notes.txt\n`, 11, /not an image/],
      [
        'a file named twice',
        `${head}### A\n- id: a\n- file: a.png\n- file: a.png\n`,
        12,
        /named twice/,
      ],
      ['an empty where', `${head}### A\n- id: a\n- where:\n`, 11, /where is one line/],
      ['two groups of one heading', `${head}## group\n`, 9, /used once/],
      ['an id with spaces', `${head}### A\n- id: a b\n`, 10, /single hyphens/],
    ])('%s', (_name, text, line, message) => {
      const problems = problemsOf(text);
      expect(problems.some((one) => one.line === line && message.test(one.message))).toBe(true);
    });

    it('a value with a control character', () => {
      expect(problemsOf(`${head}### A\n- id: a\n\nbad\u0007bell\n`)[0]?.message).toMatch(
        /control characters/,
      );
    });

    it('a title with a direction control', () => {
      expect(problemsOf('---\nid: x\ntitle: X\u202Eevil\nstore: other\n---\n')[0]?.message).toMatch(
        /one line/,
      );
    });
  });
});

describe('characterCount', () => {
  it('counts code points, as a store counts characters', () => {
    expect(characterCount('Turnkeel Clipper')).toBe(16);
    expect(characterCount('Größe')).toBe(5);
    expect(characterCount('👍 ok')).toBe(4);
    expect(characterCount('')).toBe(0);
  });
});
