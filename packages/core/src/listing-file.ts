import {
  listingFileType,
  listingFileTypes,
  listingStores,
  type ListingStore,
} from '@turnkeel/protocol';

/*
 * The parser of listing files, `.turnkeel/listings/*.md`. The CLI sends the
 * text and the server parses it here, as it does gate files ("The CLI does
 * not parse what core parses"). A file with a problem fails with the file and the line,
 * and nothing of the sync is applied.
 *
 * - Front matter: `id` (required), `title` (required) and `store` (required).
 * - Markdown between the front matter and the first `##` is the listing's intro.
 * - `##` is a group. Markdown between a `##` and its first `###` is the group's intro.
 * - `###` is a row: its heading is the label, the list under it holds its fields, and the
 *   text after the list is the value, copied exactly.
 * - A row before any group, a repeated id, an unknown field and a value that is not
 *   allowed fail.
 */

/** One row as its file defines it. */
export interface ParsedListingRow {
  readonly key: string;
  /** Its place in the listing, from 1. */
  readonly n: number;
  readonly group: string;
  readonly label: string;
  readonly value: string;
  readonly limit: number | null;
  readonly locale: string | null;
  readonly where: string | null;
  readonly do: string | null;
  readonly when: string | null;
  readonly link: string | null;
  readonly note: string | null;
  /** Paths in the repository, in the order the file names them. */
  readonly files: readonly string[];
  /** The line of each path's `- file:` field, for messages. */
  readonly fileLines: Readonly<Record<string, number>>;
  /** The line of its `###` heading, for messages. */
  readonly line: number;
}

/** One listing as its file defines it. */
export interface ParsedListing {
  readonly key: string;
  readonly title: string;
  readonly store: ListingStore;
  readonly intro: string | null;
  readonly groups: readonly { readonly title: string; readonly intro: string | null }[];
  readonly rows: readonly ParsedListingRow[];
  readonly sourceFile: string;
}

export interface ListingFileProblem {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export type ListingFilesResult =
  | { readonly ok: true; readonly listings: readonly ParsedListing[] }
  | { readonly ok: false; readonly problems: readonly ListingFileProblem[] };

export const LISTING_TITLE_MAX = 140;
export const LISTING_FIELD_MAX = 500;
export const LISTING_VALUE_MAX = 20_000;
export const LISTING_INTRO_MAX = 20_000;
export const LISTING_ROWS_MAX = 500;

const rowFieldNames = ['id', 'limit', 'locale', 'where', 'do', 'when', 'link', 'note', 'file'];
const frontMatterNames = ['id', 'title', 'store'];
const idPattern = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const localePattern = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const pathPattern = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;
/** Control characters, the characters that change the direction of text, and the separators. */
const refusedInLine =
  // eslint-disable-next-line no-control-regex -- the control characters are what it finds
  /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\u2028\u2029]/;
/** Control characters other than tabs and line breaks. */
// eslint-disable-next-line no-control-regex -- the control characters are what it finds
const refusedInText = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const fieldLine = /^-\s+([A-Za-z]+):\s*(.*)$/;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * How many characters a value has, as a store counts them: by code point, so a letter
 * outside the Basic Multilingual Plane, such as most emoji, counts once.
 */
export function characterCount(value: string): number {
  return Array.from(value).length;
}

/** Text with its blank lines at the start and the end taken off, and nothing else changed. */
function trimBlankLines(lines: readonly string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] ?? '').trim() === '') start += 1;
  while (end > start && (lines[end - 1] ?? '').trim() === '') end -= 1;
  return lines.slice(start, end).join('\n');
}

/** Parses every listing file of a sync. Listing ids are unique over all of them. */
export function parseListingFiles(
  files: readonly { path: string; text: string }[],
): ListingFilesResult {
  const problems: ListingFileProblem[] = [];
  const listings: ParsedListing[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    const listing = parseListingFile(file.path, file.text, problems);
    if (!listing) continue;
    const key = listing.key.toLowerCase();
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      problems.push({
        file: file.path,
        line: 1,
        message: `This listing id is used twice; ${earlier} has it too.`,
      });
      continue;
    }
    seen.set(key, file.path);
    listings.push(listing);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, listings };
}

interface RowDraft {
  label: string;
  line: number;
  group: string;
  fields: Map<string, { value: string; line: number }>;
  files: { value: string; line: number }[];
  value: string[];
  inFields: boolean;
}

function parseListingFile(
  path: string,
  text: string,
  problems: ListingFileProblem[],
): ParsedListing | null {
  const before = problems.length;
  const problem = (line: number, message: string) => problems.push({ file: path, line, message });
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const front = new Map<string, { value: string; line: number }>();
  let index = 0;

  if (lines[0]?.trim() === '---') {
    index = 1;
    let closed = false;
    for (; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      if (line.trim() === '---') {
        closed = true;
        index += 1;
        break;
      }
      if (line.trim() === '') continue;
      const match = /^([A-Za-z]+):\s*(.*)$/.exec(line);
      if (!match) {
        problem(index + 1, 'The front matter takes lines of the form "name: value".');
        continue;
      }
      const [, name = '', value = ''] = match;
      if (!frontMatterNames.includes(name)) {
        problem(
          index + 1,
          `The front matter has no field "${name}". It takes ${frontMatterNames.join(', ')}.`,
        );
        continue;
      }
      if (front.has(name)) {
        problem(index + 1, `${name} is given twice in the front matter.`);
        continue;
      }
      front.set(name, { value: value.trim(), line: index + 1 });
    }
    if (!closed) problem(1, 'The front matter is not closed with a line "---".');
  } else {
    problem(1, 'A listing file starts with front matter that names its id, title and store.');
  }

  const id = front.get('id');
  if (!id || id.value === '') problem(1, 'The front matter has no id. Add a line "id: …".');
  else if (!idPattern.test(id.value) || id.value.length > 80) {
    problem(id.line, 'An id may hold letters, digits and single hyphens, at most 80.');
  }
  const title = front.get('title');
  if (!title || title.value === '') problem(1, 'The front matter has no title. Add "title: …".');
  else if (title.value.length > LISTING_TITLE_MAX || refusedInLine.test(title.value)) {
    problem(title.line, `A title is one line of at most ${LISTING_TITLE_MAX} characters.`);
  }
  const store = front.get('store');
  if (!store || !(listingStores as readonly string[]).includes(store.value)) {
    problem(store?.line ?? 1, `store is one of ${listingStores.join(', ')}.`);
  }

  const intro: string[] = [];
  const groups: { title: string; intro: string[]; line: number }[] = [];
  const rows: ParsedListingRow[] = [];
  const rowKeys = new Map<string, number>();
  let row: RowDraft | null = null;

  const finishRow = () => {
    if (!row) return;
    const built = buildRow(row, rows.length + 1, problem);
    if (built) {
      const key = built.key.toLowerCase();
      const earlier = rowKeys.get(key);
      if (earlier !== undefined) {
        problem(built.line, `This row id is used twice; it is also on line ${earlier}.`);
      } else {
        rowKeys.set(key, built.line);
        rows.push(built);
      }
    }
    row = null;
  };

  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const number = index + 1;
    if (/^###\s+/.test(line) && !/^####/.test(line)) {
      finishRow();
      const group = groups[groups.length - 1];
      const label = line.replace(/^###\s+/, '').trim();
      if (!group) {
        problem(number, 'A row sits under a group. Add a "##" heading above it.');
        row = null;
        continue;
      }
      row = {
        label,
        line: number,
        group: group.title,
        fields: new Map(),
        files: [],
        value: [],
        inFields: true,
      };
      continue;
    }
    if (/^##\s+/.test(line) && !/^###/.test(line)) {
      finishRow();
      const groupTitle = line.replace(/^##\s+/, '').trim();
      if (
        groupTitle === '' ||
        groupTitle.length > LISTING_TITLE_MAX ||
        refusedInLine.test(groupTitle)
      ) {
        problem(number, `A group's heading is one line of 1 to ${LISTING_TITLE_MAX} characters.`);
      } else if (groups.some((group) => group.title.toLowerCase() === groupTitle.toLowerCase())) {
        problem(number, 'Two groups have this heading. A group heading is used once.');
      }
      groups.push({ title: groupTitle, intro: [], line: number });
      continue;
    }
    if (row) {
      const current: RowDraft = row;
      if (current.inFields) {
        const match = fieldLine.exec(line);
        if (match) {
          const [, name = '', value = ''] = match;
          if (!rowFieldNames.includes(name)) {
            problem(number, `A row has no such field. It takes ${rowFieldNames.join(', ')}.`);
            continue;
          }
          if (name === 'file') {
            current.files.push({ value: value.trim(), line: number });
            continue;
          }
          const earlier = current.fields.get(name);
          if (earlier) {
            problem(
              number,
              `This field is given twice; it was given first on line ${earlier.line}.`,
            );
            continue;
          }
          current.fields.set(name, { value: value.trim(), line: number });
          continue;
        }
        if (line.trim() === '' && current.value.length === 0) continue;
        current.inFields = false;
      }
      current.value.push(line);
      continue;
    }
    const group = groups[groups.length - 1];
    if (group) group.intro.push(line);
    else intro.push(line);
  }
  finishRow();

  if (rows.length > LISTING_ROWS_MAX) {
    problem(1, `A listing holds at most ${LISTING_ROWS_MAX} rows.`);
  }
  const introText = trimBlankLines(intro);
  if (introText.length > LISTING_INTRO_MAX || refusedInText.test(introText)) {
    problem(
      1,
      `An intro is text of at most ${LISTING_INTRO_MAX} characters, with no control characters.`,
    );
  }
  for (const group of groups) {
    const text = trimBlankLines(group.intro);
    if (text.length > LISTING_INTRO_MAX || refusedInText.test(text)) {
      problem(
        group.line,
        `A group's intro is text of at most ${LISTING_INTRO_MAX} characters, with no control characters.`,
      );
    }
  }

  if (problems.length > before || !id || !title || !store) return null;
  return {
    key: id.value,
    title: title.value,
    store: store.value as ListingStore,
    intro: introText === '' ? null : introText,
    groups: groups.map((group) => {
      const text = trimBlankLines(group.intro);
      return { title: group.title, intro: text === '' ? null : text };
    }),
    rows,
    sourceFile: path,
  };
}

function buildRow(
  draft: RowDraft,
  n: number,
  problem: (line: number, message: string) => void,
): ParsedListingRow | null {
  let failed = false;
  const fail = (line: number, message: string) => {
    failed = true;
    problem(line, message);
  };
  const field = (name: string) => draft.fields.get(name);

  const id = field('id');
  if (!id || id.value === '') {
    fail(draft.line, 'The row under this heading has no id. Add a line "- id: …" under it.');
  } else if (!idPattern.test(id.value) || id.value.length > 80) {
    fail(id.line, 'An id may hold letters, digits and single hyphens, at most 80.');
  }

  if (
    draft.label === '' ||
    draft.label.length > LISTING_TITLE_MAX ||
    refusedInLine.test(draft.label)
  ) {
    fail(draft.line, `A row's heading is one line of 1 to ${LISTING_TITLE_MAX} characters.`);
  }

  let limit: number | null = null;
  const limitField = field('limit');
  if (limitField) {
    if (!/^[1-9][0-9]{0,6}$/.test(limitField.value)) {
      fail(limitField.line, 'limit is a whole number of characters, such as 30.');
    } else limit = Number(limitField.value);
  }

  const locale = field('locale');
  if (locale && !localePattern.test(locale.value)) {
    fail(locale.line, 'locale is a language tag, such as en or de-CH.');
  }

  const link = field('link');
  if (link && !isHttpUrl(link.value)) fail(link.line, 'link is an http or https address.');

  const texts: Record<'where' | 'do' | 'when' | 'note', string | null> = {
    where: null,
    do: null,
    when: null,
    note: null,
  };
  for (const name of ['where', 'do', 'when', 'note'] as const) {
    const entry = field(name);
    if (!entry) continue;
    if (
      entry.value === '' ||
      entry.value.length > LISTING_FIELD_MAX ||
      refusedInLine.test(entry.value)
    ) {
      fail(entry.line, `${name} is one line of 1 to ${LISTING_FIELD_MAX} characters.`);
    } else texts[name] = entry.value;
  }

  const files: string[] = [];
  const fileLines: Record<string, number> = {};
  for (const file of draft.files) {
    const value = file.value;
    if (
      value === '' ||
      value.length > 300 ||
      !pathPattern.test(value) ||
      value.split('/').includes('..') ||
      value.split('/').includes('')
    ) {
      fail(
        file.line,
        'file is a relative path in the repository, of letters, digits and . _ - /, that does not climb out with ..',
      );
    } else if (value.split('/').some((part) => part.startsWith('.'))) {
      fail(
        file.line,
        'file names a hidden file or a file in a hidden folder (a name that starts with a dot). A listing never names one.',
      );
    } else if (listingFileType(value) === null) {
      fail(
        file.line,
        `file names a file that is not an image, a video or a PDF. A row names files of the kinds ${Object.keys(listingFileTypes).join(', ')}.`,
      );
    } else if (files.includes(value)) {
      fail(file.line, 'This file is named twice in the row.');
    } else {
      files.push(value);
      fileLines[value] = file.line;
    }
  }

  const value = trimBlankLines(draft.value);
  if (value.length > LISTING_VALUE_MAX) {
    fail(draft.line, `A value is at most ${LISTING_VALUE_MAX} characters.`);
  }
  if (refusedInText.test(value)) {
    fail(draft.line, 'A value holds no control characters other than tabs and line breaks.');
  }

  if (failed || !id) return null;
  return {
    key: id.value,
    n,
    group: draft.group,
    label: draft.label,
    value,
    limit,
    locale: locale?.value ?? null,
    where: texts.where,
    do: texts.do,
    when: texts.when,
    link: link?.value ?? null,
    note: texts.note,
    files,
    fileLines,
    line: draft.line,
  };
}
