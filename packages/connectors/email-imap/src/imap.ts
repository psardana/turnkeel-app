import type { ConnectorSocket } from '@turnkeel/connector-sdk';

/*
 * A small IMAP client (RFC 3501, RFC 9051) that can only read. Its methods are the only
 * commands it can send: CAPABILITY, LOGIN, EXAMINE, UID SEARCH, UID FETCH of metadata or
 * of one part with BODY.PEEK, and LOGOUT. It has no way to send STORE, COPY, MOVE,
 * EXPUNGE, APPEND, SELECT or anything else, and no fetch item it sends sets \Seen.
 *
 * Every failure is an ImapError with a fixed sentence; the server's own words are never
 * kept.
 */

/** The fixed sentences a run can end with. */
export const sentences = {
  closed: 'The mail server closed the connection.',
  unreadable: 'The mail server sent an answer that could not be read.',
  loginDisabled: 'The mail server does not allow a login on this connection.',
  loginRefused: 'The mail server refused the login.',
  mailbox: 'The mail server would not open the mailbox.',
  refused: 'The mail server refused a command.',
  noUidValidity: 'The mail server gave no UIDVALIDITY for the mailbox.',
} as const;

/** A failure with a fixed sentence. */
export class ImapError extends Error {}

/** An atom as text, a string or literal as bytes, NIL as null, or a parenthesised list. */
export type ImapValue = string | Buffer | null | ImapValue[];

/** The longest line, the longest literal and the longest whole answer it reads. */
const MAX_LINE = 1024 * 1024;
const MAX_RESPONSE = 4 * 1024 * 1024;

/** How much of a part one fetch asks for. */
export const PART_BYTES = 65_536;

/**
 * The most of an attachment one fetch asks for: 2 MB of a file in base64,
 * with its line ends. A larger attachment is not fetched.
 */
export const ATTACHMENT_FETCH_BYTES = 2_900_000;

const CRLF = Buffer.from('\r\n');
const SPACE = 0x20;

/** Parses the values of an answer: atoms, quoted strings, literals, NIL and lists. */
export function parseValues(input: Buffer): ImapValue[] {
  let pos = 0;
  const fail = (): never => {
    throw new ImapError(sentences.unreadable);
  };
  const skipSpaces = () => {
    while (input[pos] === SPACE) pos += 1;
  };

  const value = (depth: number): ImapValue => {
    if (depth > 64) fail();
    const char = input[pos];
    if (char === undefined) return fail();
    if (char === 0x28) {
      // (
      pos += 1;
      const list: ImapValue[] = [];
      for (;;) {
        skipSpaces();
        if (pos >= input.length) fail();
        if (input[pos] === 0x29) {
          pos += 1;
          return list;
        }
        list.push(value(depth + 1));
      }
    }
    if (char === 0x22) {
      // "
      pos += 1;
      const bytes: number[] = [];
      for (;;) {
        const next = input[pos];
        if (next === undefined || next === 0x0d || next === 0x0a) return fail();
        if (next === 0x5c) {
          const escaped = input[pos + 1];
          if (escaped === undefined) return fail();
          bytes.push(escaped);
          pos += 2;
        } else if (next === 0x22) {
          pos += 1;
          return Buffer.from(bytes);
        } else {
          bytes.push(next);
          pos += 1;
        }
      }
    }
    if (char === 0x7b) {
      // {n}\r\n then n bytes
      const close = input.indexOf(0x7d, pos);
      if (close < 0) return fail();
      const size = input
        .subarray(pos + 1, close)
        .toString('latin1')
        .replace(/\+$/, '');
      if (!/^\d{1,9}$/.test(size)) return fail();
      const length = Number(size);
      if (input[close + 1] !== 0x0d || input[close + 2] !== 0x0a) return fail();
      const start = close + 3;
      if (start + length > input.length) return fail();
      pos = start + length;
      return Buffer.from(input.subarray(start, start + length));
    }
    if (char === 0x29) return fail();
    const start = pos;
    let brackets = 0;
    while (pos < input.length) {
      const next = input[pos];
      if (
        brackets === 0 &&
        (next === SPACE || next === 0x28 || next === 0x29 || next === 0x0d || next === 0x0a)
      ) {
        break;
      }
      if (next === 0x5b) brackets += 1;
      if (next === 0x5d) brackets -= 1;
      pos += 1;
    }
    if (pos === start) fail();
    const atom = input.subarray(start, pos).toString('latin1');
    return atom.toUpperCase() === 'NIL' ? null : atom;
  };

  const values: ImapValue[] = [];
  for (;;) {
    skipSpaces();
    if (pos >= input.length) return values;
    values.push(value(0));
  }
}

/** A mailbox name in modified UTF-7 (RFC 3501, 5.1.3). */
export function encodeMailbox(name: string): string {
  let out = '';
  let pending = '';
  const flush = () => {
    if (!pending) return;
    const bytes = Buffer.alloc(pending.length * 2);
    for (let i = 0; i < pending.length; i += 1) bytes.writeUInt16BE(pending.charCodeAt(i), i * 2);
    out += `&${bytes.toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`;
    pending = '';
  };
  for (const char of name) {
    const code = char.charCodeAt(0);
    if (char.length === 1 && code >= 0x20 && code <= 0x7e) {
      flush();
      out += char === '&' ? '&-' : char;
    } else {
      pending += char;
    }
  }
  flush();
  return out;
}

/** A quoted string, for text of printable ASCII; null when it needs a literal. */
function quoted(value: string): string | null {
  if (value.length > 1000 || !/^[\x20-\x7e]*$/.test(value)) return null;
  return `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

/** What a command came back with. */
interface Reply {
  readonly status: string;
  readonly untagged: Buffer[];
}

/** The text of an answer up to its first literal, for matching. */
const head = (response: Buffer) => response.toString('latin1');

export class ImapClient {
  readonly #socket: ConnectorSocket;
  readonly #incoming: AsyncIterator<Uint8Array>;
  #buffer: Buffer = Buffer.alloc(0);
  #tag = 0;

  constructor(socket: ConnectorSocket) {
    this.#socket = socket;
    this.#incoming = socket.data[Symbol.asyncIterator]();
  }

  /** Closes the connection. Safe to call more than once. */
  close(): void {
    this.#socket.close();
  }

  async #more(): Promise<void> {
    let next: IteratorResult<Uint8Array>;
    try {
      next = await this.#incoming.next();
    } catch {
      throw new ImapError(sentences.closed);
    }
    if (next.done) throw new ImapError(sentences.closed);
    this.#buffer = Buffer.concat([this.#buffer, next.value]);
  }

  async #line(): Promise<Buffer> {
    for (;;) {
      const end = this.#buffer.indexOf(CRLF);
      if (end >= 0) {
        const line = this.#buffer.subarray(0, end);
        this.#buffer = this.#buffer.subarray(end + 2);
        return line;
      }
      if (this.#buffer.length > MAX_LINE) throw new ImapError(sentences.unreadable);
      await this.#more();
    }
  }

  async #bytes(length: number): Promise<Buffer> {
    while (this.#buffer.length < length) await this.#more();
    const bytes = this.#buffer.subarray(0, length);
    this.#buffer = this.#buffer.subarray(length);
    return bytes;
  }

  /** One whole answer, its literals inline as `{n}\r\n` and the bytes. */
  async #response(): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for (;;) {
      const line = await this.#line();
      parts.push(line);
      size += line.length;
      const literal = /\{(\d{1,9})\+?\}$/.exec(line.subarray(-14).toString('latin1'));
      if (!literal) break;
      const length = Number(literal[1]);
      if (length > MAX_LITERAL) throw new ImapError(sentences.unreadable);
      parts.push(CRLF, await this.#bytes(length));
      size += length + 2;
      if (size > MAX_RESPONSE) throw new ImapError(sentences.unreadable);
    }
    return Buffer.concat(parts);
  }

  async #write(data: string | Buffer): Promise<void> {
    try {
      await this.#socket.write(data);
    } catch {
      throw new ImapError(sentences.closed);
    }
  }

  /**
   * Sends one command and reads to its tagged answer. Text parts are sent as they are; a
   * Buffer part is sent as a literal, after the server's `+`.
   */
  async #command(parts: readonly (string | Buffer)[]): Promise<Reply> {
    this.#tag += 1;
    const tag = `A${this.#tag}`;
    const untagged: Buffer[] = [];
    const tagged = (response: Buffer): string | null => {
      const match = new RegExp(`^${tag} (OK|NO|BAD)\\b`, 'i').exec(head(response));
      return match ? (match[1] ?? '').toUpperCase() : null;
    };
    let pending = `${tag} `;
    for (const part of parts) {
      if (typeof part === 'string') {
        pending += part;
        continue;
      }
      await this.#write(`${pending}{${part.length}}\r\n`);
      pending = '';
      for (;;) {
        const response = await this.#response();
        if (response[0] === 0x2b) break;
        const status = tagged(response);
        if (status) return { status, untagged };
        if (response[0] !== 0x2a) throw new ImapError(sentences.unreadable);
        untagged.push(response);
      }
      await this.#write(part);
    }
    await this.#write(`${pending}\r\n`);
    for (;;) {
      const response = await this.#response();
      const status = tagged(response);
      if (status) return { status, untagged };
      if (response[0] !== 0x2a) throw new ImapError(sentences.unreadable);
      untagged.push(response);
    }
  }

  /** Reads the server's greeting. A server that says BYE has closed the connection. */
  async greeting(): Promise<void> {
    const greeting = head(await this.#response());
    if (/^\* BYE\b/i.test(greeting)) throw new ImapError(sentences.closed);
    if (!/^\* (OK|PREAUTH)\b/i.test(greeting)) throw new ImapError(sentences.unreadable);
  }

  /** CAPABILITY: the names the server advertises, in upper case. */
  async capability(): Promise<Set<string>> {
    const reply = await this.#command(['CAPABILITY']);
    if (reply.status !== 'OK') throw new ImapError(sentences.refused);
    const names = new Set<string>();
    for (const response of reply.untagged) {
      const match = /^\* CAPABILITY (.*)$/i.exec(head(response));
      for (const name of match?.[1]?.split(' ') ?? []) if (name) names.add(name.toUpperCase());
    }
    return names;
  }

  /** LOGIN, with each of the two as a quoted string or, when it needs one, a literal. */
  async login(username: string, password: string): Promise<void> {
    const arg = (value: string) => quoted(value) ?? Buffer.from(value, 'utf8');
    const reply = await this.#command(['LOGIN ', arg(username), ' ', arg(password)]);
    if (reply.status !== 'OK') throw new ImapError(sentences.loginRefused);
  }

  /** EXAMINE: opens the mailbox read-only, and gives its UIDVALIDITY and UIDNEXT. */
  async examine(mailbox: string): Promise<{ uidValidity: number | null; uidNext: number | null }> {
    const name = encodeMailbox(mailbox);
    const reply = await this.#command(['EXAMINE ', quoted(name) ?? Buffer.from(name)]);
    if (reply.status !== 'OK') throw new ImapError(sentences.mailbox);
    let uidValidity: number | null = null;
    let uidNext: number | null = null;
    for (const response of reply.untagged) {
      const text = head(response);
      const validity = /^\* OK \[UIDVALIDITY (\d{1,10})\]/i.exec(text);
      if (validity) uidValidity = Number(validity[1]);
      const next = /^\* OK \[UIDNEXT (\d{1,10})\]/i.exec(text);
      if (next) uidNext = Number(next[1]);
    }
    const valid = (value: number | null) =>
      value !== null && value >= 1 && value <= 0xffffffff ? value : null;
    return { uidValidity: valid(uidValidity), uidNext: valid(uidNext) };
  }

  async #search(criteria: string): Promise<number[]> {
    const reply = await this.#command([`UID SEARCH ${criteria}`]);
    if (reply.status !== 'OK') throw new ImapError(sentences.refused);
    const uids: number[] = [];
    for (const response of reply.untagged) {
      const match = /^\* SEARCH\b(.*)$/i.exec(head(response));
      if (!match) continue;
      for (const word of (match[1] ?? '').trim().split(/\s+/)) {
        if (/^\d{1,10}$/.test(word)) uids.push(Number(word));
      }
    }
    return uids;
  }

  /** UID SEARCH SINCE: the UIDs of mail that arrived on or after the date. */
  searchSince(date: Date): Promise<number[]> {
    const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
    const day = String(date.getUTCDate()).padStart(2, '0');
    const month = months[date.getUTCMonth()] ?? 'Jan';
    return this.#search(`SINCE ${day}-${month}-${date.getUTCFullYear()}`);
  }

  /**
   * UID SEARCH UID n:*: the UIDs from n on. When n is past the newest message, `*` is the
   * newest, so the answer can hold one UID below n, which the caller drops.
   */
  searchFrom(uid: number): Promise<number[]> {
    return this.#search(`UID ${uid}:*`);
  }

  /** The values of the FETCH answer for one UID, by name in upper case, or null. */
  async #fetch(uid: number, items: string): Promise<Map<string, ImapValue> | null> {
    const reply = await this.#command([`UID FETCH ${uid} (${items})`]);
    if (reply.status !== 'OK') throw new ImapError(sentences.refused);
    for (const response of reply.untagged) {
      const prefix = /^\* \d{1,10} FETCH /i.exec(head(response.subarray(0, 32)));
      if (!prefix) continue;
      const [list] = parseValues(response.subarray(prefix[0].length));
      if (!Array.isArray(list)) throw new ImapError(sentences.unreadable);
      const values = new Map<string, ImapValue>();
      for (let i = 0; i + 1 < list.length; i += 2) {
        const name = list[i];
        if (typeof name === 'string') values.set(name.toUpperCase(), list[i + 1] ?? null);
      }
      const answered = values.get('UID');
      if (typeof answered === 'string' && Number(answered) === uid) return values;
    }
    return null;
  }

  /** The metadata of one message: UID, INTERNALDATE, RFC822.SIZE, ENVELOPE, BODYSTRUCTURE. */
  fetchMeta(uid: number): Promise<Map<string, ImapValue> | null> {
    return this.#fetch(uid, 'UID INTERNALDATE RFC822.SIZE ENVELOPE BODYSTRUCTURE');
  }

  /** The first 64 KB of one part, by its section, with BODY.PEEK so nothing is marked seen. */
  async fetchPart(uid: number, section: string): Promise<Buffer | null> {
    if (!/^\d{1,4}(\.\d{1,4}){0,20}$/.test(section)) throw new ImapError(sentences.unreadable);
    const values = await this.#fetch(uid, `BODY.PEEK[${section}]<0.${PART_BYTES}>`);
    if (!values) return null;
    for (const [name, value] of values) {
      if (name.startsWith('BODY[')) {
        if (value === null) return Buffer.alloc(0);
        if (Array.isArray(value)) return null;
        const bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
        // A server that sends more than was asked for is cut to what was asked for.
        return bytes.length > PART_BYTES ? bytes.subarray(0, PART_BYTES) : bytes;
      }
    }
    return null;
  }

  /**
   * One attachment, whole, by its section, with BODY.PEEK so nothing is marked seen:
   * at most `ATTACHMENT_FETCH_BYTES`, or null.
   */
  async fetchAttachment(uid: number, section: string): Promise<Buffer | null> {
    if (!/^\d{1,4}(\.\d{1,4}){0,20}$/.test(section)) throw new ImapError(sentences.unreadable);
    const values = await this.#fetch(uid, `BODY.PEEK[${section}]<0.${ATTACHMENT_FETCH_BYTES}>`);
    if (!values) return null;
    for (const [name, value] of values) {
      if (!name.startsWith('BODY[')) continue;
      if (value === null || Array.isArray(value)) return null;
      const bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
      // More than was asked for is no attachment that is kept.
      return bytes.length > ATTACHMENT_FETCH_BYTES ? null : bytes;
    }
    return null;
  }

  /** LOGOUT. */
  async logout(): Promise<void> {
    await this.#command(['LOGOUT']);
  }
}
