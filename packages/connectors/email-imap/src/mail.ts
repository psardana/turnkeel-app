import { TextDecoder } from 'node:util';
import type { ImapValue } from './imap.js';

/*
 * What a message's ENVELOPE, BODYSTRUCTURE and one fetched part become: the part to read,
 * its text decoded, HTML reduced to text, and the sender and subject with RFC 2047 words
 * decoded. Attachments are never chosen, so never fetched.
 */

/** Text with control characters other than tab and newline taken out, cut to `max`. */
export function clean(value: string, max: number): string {
  let out = '';
  for (const char of value.replace(/\r\n?/g, '\n')) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 9 || code === 10) out += char;
    else if (code < 32 || (code >= 127 && code < 160)) continue;
    else out += char;
  }
  out = out.trim();
  if (out.length <= max) return out;
  let cut = out.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/** A value of an answer as text: bytes as UTF-8, an atom as it is, NIL and lists as ''. */
export function textOf(value: ImapValue | undefined): string {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return '';
}

/** Bytes in a charset, with UTF-8 when the charset is unknown; bad bytes become U+FFFD. */
export function decodeCharset(bytes: Uint8Array, charset: string): string {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset.trim() || 'utf-8', { fatal: false });
  } catch {
    decoder = new TextDecoder('utf-8', { fatal: false });
  }
  return decoder.decode(bytes);
}

/** Quoted-printable bytes as the bytes they stand for. `underscores` is for RFC 2047's Q. */
export function decodeQuotedPrintable(input: Buffer, underscores = false): Buffer {
  const out: number[] = [];
  const hex = (code: number | undefined) =>
    code !== undefined && /^[0-9A-Fa-f]$/.test(String.fromCharCode(code));
  for (let i = 0; i < input.length; i += 1) {
    const byte = input[i] ?? 0;
    if (byte === 0x3d) {
      const a = input[i + 1];
      const b = input[i + 2];
      if (a === 0x0d && b === 0x0a) {
        i += 2;
        continue;
      }
      if (a === 0x0a) {
        i += 1;
        continue;
      }
      if (hex(a) && hex(b)) {
        out.push(parseInt(String.fromCharCode(a ?? 0, b ?? 0), 16));
        i += 2;
        continue;
      }
      // A soft break cut off at the end of what was fetched.
      if (a === undefined || (a === 0x0d && b === undefined)) break;
      out.push(byte);
    } else if (underscores && byte === 0x5f) {
      out.push(0x20);
    } else {
      out.push(byte);
    }
  }
  return Buffer.from(out);
}

/** The bytes of a part with its transfer encoding undone. */
export function decodeTransfer(input: Buffer, encoding: string): Buffer {
  switch (encoding.trim().toLowerCase()) {
    case 'base64':
      return Buffer.from(input.toString('latin1').replace(/[^A-Za-z0-9+/]/g, ''), 'base64');
    case 'quoted-printable':
      return decodeQuotedPrintable(input);
    default:
      return input;
  }
}

const encodedWord = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

/** RFC 2047 encoded words decoded; white space between two of them is dropped. */
export function decodeWords(input: string): string {
  const joined = input.replace(/(\?=)[ \t\r\n]+(?==\?[^?\s]+\?[BbQq]\?)/g, '$1');
  return joined.replace(/(?:=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)+/g, (run) => {
    let out = '';
    let charset = '';
    let chunks: Buffer[] = [];
    const flush = () => {
      if (chunks.length > 0) out += decodeCharset(Buffer.concat(chunks), charset);
      chunks = [];
    };
    for (const [, name = '', kind = '', data = ''] of run.matchAll(encodedWord)) {
      const label = (name.split('*')[0] ?? '').toLowerCase();
      if (label !== charset) {
        flush();
        charset = label;
      }
      chunks.push(
        kind.toUpperCase() === 'B'
          ? Buffer.from(data, 'base64')
          : decodeQuotedPrintable(Buffer.from(data, 'latin1'), true),
      );
    }
    flush();
    return out;
  });
}

const namedEntities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  shy: '',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  sect: '§',
  para: '¶',
  deg: '°',
  plusmn: '±',
  times: '×',
  divide: '÷',
  iexcl: '¡',
  iquest: '¿',
  zwnj: '',
  zwj: '',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  szlig: 'ß',
};

// The accented Latin letters, such as &eacute; and &Uuml;.
const accents: Record<string, string> = {
  grave: '̀',
  acute: '́',
  circ: '̂',
  tilde: '̃',
  uml: '̈',
  ring: '̊',
  cedil: '̧',
};

function entity(name: string): string | undefined {
  if (Object.hasOwn(namedEntities, name)) return namedEntities[name];
  const accented = /^([A-Za-z])(grave|acute|circ|tilde|uml|ring|cedil)$/.exec(name);
  if (accented) {
    const letter = accented[1] ?? '';
    const mark = accents[accented[2] ?? ''] ?? '';
    const composed = (letter + mark).normalize('NFC');
    return composed.length === 1 ? composed : undefined;
  }
  return undefined;
}

/** HTML entities decoded: the common names, accented letters and numbers. */
export function decodeEntities(input: string): string {
  return input.replace(
    /&(#[0-9]{1,8}|#[xX][0-9A-Fa-f]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g,
    (whole, body: string) => {
      if (body.startsWith('#')) {
        const code =
          body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
        if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
        return String.fromCodePoint(code);
      }
      return entity(body) ?? whole;
    },
  );
}

/** The elements whose content is never text: dropped with all they hold. */
const RAW = new Set([
  'head',
  'script',
  'style',
  'title',
  'template',
  'noscript',
  'svg',
  'object',
  'iframe',
]);

/** The block elements, whose tags become line breaks. */
const BLOCKS = new Set(
  (
    'p div tr li ul ol dl dt dd table thead tbody tfoot caption h1 h2 h3 h4 h5 h6 blockquote ' +
    'pre hr section article header footer nav aside main address center form fieldset figure ' +
    'figcaption'
  ).split(' '),
);

/**
 * HTML reduced to text: head, scripts and styles dropped, block tags and <br> as
 * line breaks, every tag removed, entities decoded. A link keeps its text and never its
 * address; an image is neither loaded nor named.
 *
 * One pass over at most PART_CHARS characters, with no regular expression that can go back
 * over what it read, so its time grows with the length and no more.
 */
export function htmlToText(input: string): string {
  const html = input.length > PART_CHARS ? input.slice(0, PART_CHARS) : input;
  const lower = html.toLowerCase();
  const out: string[] = [];
  // Text runs on until a tag, so a comment or a dropped element between two runs joins them.
  let text = '';
  const emit = (piece: string) => {
    if (text) out.push(text.replace(/\s+/g, ' '));
    text = '';
    out.push(piece);
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      text += html.slice(i);
      break;
    }
    text += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      if (close < 0) break;
      i = close + 3;
      continue;
    }
    const end = tagEnd(html, lt);
    // A tag cut off at the end of what was fetched.
    if (end < 0) break;
    let n = lt + 1;
    const closing = html.charCodeAt(n) === 0x2f;
    if (closing) n += 1;
    const nameStart = n;
    if (isLetter(html.charCodeAt(n))) while (isNameChar(html.charCodeAt(n))) n += 1;
    const name = lower.slice(nameStart, n);
    if (!closing && RAW.has(name)) {
      const after = closingEnd(lower, name, end);
      if (after < 0) break;
      i = after;
      continue;
    }
    if (name === 'br' && !closing) emit('\n');
    else if (BLOCKS.has(name)) emit('\n');
    else if (closing && (name === 'td' || name === 'th') && /^\s*>$/.test(html.slice(n, end)))
      emit(' ');
    else emit('');
    i = end;
  }
  emit('');
  return tidy(
    decodeEntities(out.join(''))
      .split('\n')
      .map((line) => line.trim())
      .join('\n'),
  );
}

/** A line without the spaces, tabs and no-break spaces at its end. */
function trimLineEnd(line: string): string {
  let end = line.length;
  for (;;) {
    const code = line.charCodeAt(end - 1);
    if (code !== 0x20 && code !== 0x09 && code !== 0xa0) break;
    end -= 1;
  }
  return end === line.length ? line : line.slice(0, end);
}

/** Line ends as \n, spaces at line ends dropped, runs of blank lines as one, trimmed. */
export function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(trimLineEnd)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The part a run reads: the first text/plain that is no attachment, else the first text/html. */
export interface TextPart {
  readonly section: string;
  readonly html: boolean;
  readonly encoding: string;
  readonly charset: string;
}

/** The `("NAME" "value" …)` pairs of a parameter list, by lower-case name. */
function params(value: ImapValue | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(value)) return out;
  for (let i = 0; i + 1 < value.length; i += 2) {
    out.set(textOf(value[i]).toLowerCase(), textOf(value[i + 1]));
  }
  return out;
}

/** The parts of a BODYSTRUCTURE that hold text, in order, with whether each is an attachment. */
export function textParts(
  structure: ImapValue | undefined,
): (TextPart & { attachment: boolean })[] {
  const found: (TextPart & { attachment: boolean })[] = [];
  const walk = (node: ImapValue | undefined, path: number[]) => {
    if (!Array.isArray(node) || path.length > 20) return;
    if (Array.isArray(node[0])) {
      for (let i = 0; i < node.length && Array.isArray(node[i]); i += 1)
        walk(node[i], [...path, i + 1]);
      return;
    }
    const type = textOf(node[0]).toLowerCase();
    const subtype = textOf(node[1]).toLowerCase();
    if (type !== 'text' || (subtype !== 'plain' && subtype !== 'html')) return;
    const typeParams = params(node[2]);
    // A text part has its line count at 7, so its disposition is at 9.
    const disposition = Array.isArray(node[9]) ? node[9] : null;
    const dispositionParams = params(disposition?.[1]);
    const attachment =
      textOf(disposition?.[0]).toLowerCase() === 'attachment' ||
      dispositionParams.has('filename') ||
      typeParams.has('name');
    found.push({
      section: path.length === 0 ? '1' : path.join('.'),
      html: subtype === 'html',
      encoding: textOf(node[5]),
      charset: typeParams.get('charset') ?? 'utf-8',
      attachment,
    });
  };
  walk(structure, []);
  return found;
}

/** The part to read, or null when the message has no text part that is not an attachment. */
export function chooseTextPart(structure: ImapValue | undefined): TextPart | null {
  const parts = textParts(structure).filter((part) => !part.attachment);
  const part = parts.find((candidate) => !candidate.html) ?? parts[0];
  if (!part) return null;
  return { section: part.section, html: part.html, encoding: part.encoding, charset: part.charset };
}

/** A fetched part as text: transfer encoding and charset undone, HTML reduced to text. */
export function partText(bytes: Buffer, part: TextPart): string {
  // A server may send more than was asked for; only what was asked for is read.
  const fetched = bytes.length > PART_CHARS ? bytes.subarray(0, PART_CHARS) : bytes;
  let decoded = decodeCharset(decodeTransfer(fetched, part.encoding), part.charset);
  if (decoded.length > PART_CHARS) decoded = decoded.slice(0, PART_CHARS);
  return part.html ? htmlToText(decoded) : tidy(decoded);
}

/** The most of a header that is decoded: far more than a subject or a name is kept. */
const HEADER_CHARS = 8_192;

/** The sender of an ENVELOPE as `Name <address>`, or the address alone. */
export function senderOf(envelope: ImapValue | undefined): string {
  if (!Array.isArray(envelope)) return '';
  const from = envelope[2];
  const first = Array.isArray(from) ? from.find((entry) => Array.isArray(entry)) : undefined;
  if (!Array.isArray(first)) return '';
  const name = clean(decodeWords(textOf(first[0]).slice(0, HEADER_CHARS)), 200).replace(
    /\s+/g,
    ' ',
  );
  const mailbox = clean(textOf(first[2]), 200);
  const host = clean(textOf(first[3]), 200);
  const address = mailbox && host ? `${mailbox}@${host}` : mailbox;
  if (name && address && name !== address) return `${name} <${address}>`;
  return address || name;
}

/** The subject of an ENVELOPE, with encoded words decoded. */
export function subjectOf(envelope: ImapValue | undefined): string {
  if (!Array.isArray(envelope)) return '';
  return decodeWords(textOf(envelope[1]).slice(0, HEADER_CHARS)).replace(/[\r\n]+[ \t]*/g, ' ');
}

/** The Message-ID of an ENVELOPE. */
export function messageIdOf(envelope: ImapValue | undefined): string {
  if (!Array.isArray(envelope)) return '';
  return textOf(envelope[9]).trim();
}

/** The Date header of an ENVELOPE, as ISO, or null. */
export function envelopeDate(envelope: ImapValue | undefined): string | null {
  if (!Array.isArray(envelope)) return null;
  const time = Date.parse(textOf(envelope[0]));
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** An INTERNALDATE, such as `17-Jul-1996 02:44:25 -0700`, as ISO, or null. */
export function internalDate(value: ImapValue | undefined): string | null {
  const match =
    /^\s?(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(
      textOf(value),
    );
  if (!match) return null;
  const [, day, month, year, hour, minute, second, sign, zoneHours, zoneMinutes] = match;
  const monthIndex = months.indexOf((month ?? '').toLowerCase());
  if (monthIndex < 0) return null;
  const offset = (Number(zoneHours) * 60 + Number(zoneMinutes)) * (sign === '-' ? -1 : 1);
  const time =
    Date.UTC(Number(year), monthIndex, Number(day), Number(hour), Number(minute), Number(second)) -
    offset * 60_000;
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** The attachments a run may keep for a receipt, in order. Text parts and messages are never among them. */
export function attachmentParts(structure: ImapValue | undefined): AttachmentPart[] {
  const found: AttachmentPart[] = [];
  const walk = (node: ImapValue | undefined, path: number[]) => {
    if (!Array.isArray(node) || path.length > 20) return;
    if (Array.isArray(node[0])) {
      for (let i = 0; i < node.length && Array.isArray(node[i]); i += 1)
        walk(node[i], [...path, i + 1]);
      return;
    }
    const mime = `${textOf(node[0]).toLowerCase()}/${textOf(node[1]).toLowerCase()}`;
    if (!receiptTypes.has(mime)) return;
    const typeParams = params(node[2]);
    // A part that is neither text nor a message has its MD5 at 7, so its disposition at 8.
    const disposition = Array.isArray(node[8]) ? node[8] : null;
    const dispositionParams = params(disposition?.[1]);
    const size = Number(textOf(node[6]));
    const raw = dispositionParams.get('filename') ?? typeParams.get('name') ?? '';
    // The stored name ends in the extension of the checked type (from the review).
    const name = attachmentFileName(clean(decodeWords(raw.slice(0, HEADER_CHARS)), 200), mime);
    found.push({
      section: path.length === 0 ? '1' : path.join('.'),
      mime,
      name,
      encoding: textOf(node[5]),
      size: Number.isFinite(size) && size >= 0 ? size : Number.POSITIVE_INFINITY,
    });
  };
  walk(structure, []);
  return found;
}
