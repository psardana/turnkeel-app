import type { ConnectorSocket } from '@turnkeel/connector-sdk';

/*
 * A fake IMAP server in the same process, for the tests only: no port, no TLS. The test
 * hands its `connect` to `fixtureContext`. It holds one mailbox of messages read from
 * fixtures/, answers the commands a reading client sends, and records every command it
 * received, so a test can check that the connector sent nothing else.
 *
 * It answers just enough of RFC 3501 for that: CAPABILITY, LOGIN, EXAMINE, UID SEARCH
 * (SINCE, or UID n:*), UID FETCH of metadata or of BODY.PEEK[section]<0.n>, and LOGOUT.
 * Anything else gets BAD, and is recorded all the same.
 */

export interface FakeMessage {
  readonly uid: number;
  /** As IMAP writes it, such as `11-Nov-2026 14:02:10 +0000`. */
  readonly internalDate: string;
  /** The whole message, with CRLF line ends. */
  readonly raw: Buffer;
}

export interface FakeOptions {
  readonly messages: readonly FakeMessage[];
  readonly uidValidity: number;
  readonly uidNext?: number;
  readonly username: string;
  readonly password: string;
  readonly mailboxes?: readonly string[];
  readonly capabilities?: readonly string[];
  /** Stops answering, and closes, when this many commands have arrived. */
  readonly dropAfter?: number;
  /** Sends a part whole, however much was asked for, as a hostile server might. */
  readonly ignorePartial?: boolean;
  /** Never answers a command that matches, as a server that has stalled. */
  readonly stallOn?: RegExp;
}

/** One part of a message, as the fake reads it. */
interface Part {
  readonly type: string;
  readonly subtype: string;
  readonly params: [string, string][];
  readonly encoding: string;
  readonly disposition: { type: string; params: [string, string][] } | null;
  /** The part's body, as it stands in the message. */
  readonly body: Buffer;
  readonly children: Part[];
}

const CRLF = '\r\n';

function splitHead(raw: Buffer): { headers: Map<string, string>; body: Buffer } {
  let end = raw.indexOf('\r\n\r\n');
  let skip = 4;
  if (end < 0) {
    end = raw.length;
    skip = 0;
  }
  const headers = new Map<string, string>();
  const text = raw
    .subarray(0, end)
    .toString('utf8')
    .replace(/\r\n[ \t]+/g, ' ');
  for (const line of text.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0)
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, body: raw.subarray(Math.min(end + skip, raw.length)) };
}

function parseParams(value: string): { main: string; params: [string, string][] } {
  const [main = '', ...rest] = value.split(';');
  const params: [string, string][] = [];
  for (const piece of rest) {
    const eq = piece.indexOf('=');
    if (eq < 0) continue;
    params.push([
      piece.slice(0, eq).trim(),
      piece
        .slice(eq + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1'),
    ]);
  }
  return { main: main.trim(), params };
}

function parsePart(raw: Buffer): Part {
  const { headers, body } = splitHead(raw);
  const contentType = parseParams(headers.get('content-type') ?? 'text/plain; charset=us-ascii');
  const [type = 'text', subtype = 'plain'] = contentType.main.toLowerCase().split('/');
  const dispositionHeader = headers.get('content-disposition');
  const disposition = dispositionHeader
    ? (() => {
        const parsed = parseParams(dispositionHeader);
        return { type: parsed.main, params: parsed.params };
      })()
    : null;
  const children: Part[] = [];
  if (type === 'multipart') {
    const boundary = contentType.params.find(([name]) => name.toLowerCase() === 'boundary')?.[1];
    const text = body.toString('latin1');
    const pieces = text.split(`--${boundary}`);
    // Before the first boundary is the preamble; from the closing one on, the epilogue.
    for (const piece of pieces.slice(1)) {
      if (piece.startsWith('--')) break;
      const content = piece.replace(/^\r\n/, '').replace(/\r\n$/, '');
      children.push(parsePart(Buffer.from(content, 'latin1')));
    }
  }
  return {
    type,
    subtype,
    params: contentType.params,
    encoding: (headers.get('content-transfer-encoding') ?? '7bit').toLowerCase(),
    disposition,
    body,
    children,
  };
}

/** A string as IMAP sends it: quoted when it can be, else a literal. NIL when absent. */
function nstring(value: string | null | undefined): string {
  if (value === null || value === undefined) return 'NIL';
  if (/^[\x20-\x7e]*$/.test(value) && value.length < 200) {
    return `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
  }
  return `{${Buffer.byteLength(value)}}${CRLF}${value}`;
}

const paramList = (params: [string, string][]) =>
  params.length === 0
    ? 'NIL'
    : `(${params.map(([name, value]) => `${nstring(name.toUpperCase())} ${nstring(value)}`).join(' ')})`;

function bodystructure(part: Part): string {
  if (part.type === 'multipart') {
    const boundary = part.params.filter(([name]) => name.toLowerCase() === 'boundary');
    return `(${part.children.map(bodystructure).join('')} ${nstring(part.subtype.toUpperCase())} ${paramList(boundary)} NIL NIL NIL)`;
  }
  const disposition = part.disposition
    ? `(${nstring(part.disposition.type.toUpperCase())} ${paramList(part.disposition.params)})`
    : 'NIL';
  const basic = `${nstring(part.type.toUpperCase())} ${nstring(part.subtype.toUpperCase())} ${paramList(part.params)} NIL NIL ${nstring(part.encoding.toUpperCase())} ${part.body.length}`;
  if (part.type === 'text') {
    const lines = part.body.toString('latin1').split('\r\n').length;
    return `(${basic} ${lines} NIL ${disposition} NIL NIL)`;
  }
  return `(${basic} NIL ${disposition} NIL NIL)`;
}

function addressList(value: string | undefined): string {
  if (!value) return 'NIL';
  const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^@>]+)@([^>]+)>\s*$/.exec(value);
  if (match) {
    const name = match[1]?.trim() || null;
    return `((${nstring(name)} NIL ${nstring(match[2])} ${nstring(match[3])}))`;
  }
  const [mailbox, host] = value.trim().split('@');
  return `((NIL NIL ${nstring(mailbox)} ${nstring(host ?? null)}))`;
}

function envelope(raw: Buffer): string {
  const { headers } = splitHead(raw);
  const from = addressList(headers.get('from'));
  return `(${[
    nstring(headers.get('date')),
    nstring(headers.get('subject')),
    from,
    from,
    from,
    addressList(headers.get('to')),
    'NIL',
    'NIL',
    nstring(headers.get('in-reply-to')),
    nstring(headers.get('message-id')),
  ].join(' ')})`;
}

function section(part: Part, path: string): Part | null {
  let current = part;
  const numbers = path.split('.').map(Number);
  // A message of one part has only part 1, which is its body.
  if (current.type !== 'multipart')
    return numbers.length === 1 && numbers[0] === 1 ? current : null;
  for (const number of numbers) {
    const next = current.children[number - 1];
    if (!next) return null;
    current = next;
  }
  return current;
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The day of an IMAP date, `dd-Mon-yyyy`, as a number that sorts. */
function day(value: string): number {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(value.trim());
  if (!match) return NaN;
  return Number(match[3]) * 10_000 + (months.indexOf(match[2] ?? '') + 1) * 100 + Number(match[1]);
}

export class FakeImapServer {
  /** Every command received, without its tag; a literal shows as `{literal}`. */
  readonly commands: string[] = [];
  /** The sections fetched with BODY.PEEK, as `uid:section`. */
  readonly fetchedSections: string[] = [];
  /** The hosts and ports asked for. */
  readonly connections: { host: string; port: number }[] = [];
  /** Whether each connection was closed by the client, or ended by the server. */
  readonly closed: boolean[] = [];
  readonly options: FakeOptions;

  constructor(options: FakeOptions) {
    this.options = options;
  }

  /** What the test passes to `fixtureContext` as `connect`. */
  readonly connect = (input: { host: string; port: number }): Promise<ConnectorSocket> => {
    this.connections.push({ host: input.host, port: input.port });
    return Promise.resolve(this.#open(this.connections.length - 1));
  };

  #open(index: number): ConnectorSocket {
    const queue: Uint8Array[] = [];
    let waiting: ((result: IteratorResult<Uint8Array>) => void) | null = null;
    let ended = false;
    this.closed[index] = false;

    const send = (text: string | Buffer) => {
      if (ended) return;
      const chunk = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: chunk, done: false });
      } else {
        queue.push(chunk);
      }
    };
    const end = () => {
      ended = true;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: undefined, done: true });
      }
    };

    let inbound = Buffer.alloc(0);
    let pending: (string | Buffer)[] = [];
    let literal = 0;
    let received = 0;
    let loggedIn = false;

    const handle = (tag: string, parts: (string | Buffer)[]) => {
      received += 1;
      const shown = parts.map((part) => (typeof part === 'string' ? part : '{literal}')).join('');
      this.commands.push(shown);
      if (this.options.dropAfter !== undefined && received >= this.options.dropAfter) {
        this.closed[index] = true;
        end();
        return;
      }
      const text = parts.map((part) => (typeof part === 'string' ? part : '')).join('');
      if (this.options.stallOn?.test(text)) return;
      const upper = text.toUpperCase();
      const ok = (words = 'done') => send(`${tag} OK ${words}${CRLF}`);
      const capabilities = ['IMAP4rev1', ...(this.options.capabilities ?? ['AUTH=PLAIN'])];

      if (upper === 'CAPABILITY') {
        send(`* CAPABILITY ${capabilities.join(' ')}${CRLF}`);
        ok();
      } else if (upper.startsWith('LOGIN ')) {
        const args = astrings(parts, 'LOGIN '.length);
        if (args[0] === this.options.username && args[1] === this.options.password) {
          loggedIn = true;
          ok('[CAPABILITY IMAP4rev1] Logged in');
        } else {
          send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials SERVERWORDS${CRLF}`);
        }
      } else if (upper.startsWith('EXAMINE ') && loggedIn) {
        const [name] = astrings(parts, 'EXAMINE '.length);
        const boxes = this.options.mailboxes ?? ['INBOX'];
        if (!name || !boxes.includes(name)) {
          send(`${tag} NO Mailbox does not exist SERVERWORDS${CRLF}`);
          return;
        }
        const messages = this.options.messages;
        const uidNext =
          this.options.uidNext ?? Math.max(0, ...messages.map((message) => message.uid)) + 1;
        send(`* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)${CRLF}`);
        send(`* ${messages.length} EXISTS${CRLF}`);
        send(`* 0 RECENT${CRLF}`);
        send(`* OK [UIDVALIDITY ${this.options.uidValidity}] UIDs valid${CRLF}`);
        send(`* OK [UIDNEXT ${uidNext}] Predicted next UID${CRLF}`);
        ok('[READ-ONLY] Examine completed');
      } else if (upper.startsWith('UID SEARCH ') && loggedIn) {
        const criteria = text.slice('UID SEARCH '.length);
        const messages = [...this.options.messages].sort((a, b) => a.uid - b.uid);
        let found: number[];
        const since = /^SINCE (\S+)$/i.exec(criteria);
        const range = /^UID (\d+):\*$/i.exec(criteria);
        if (since) {
          const from = day(since[1] ?? '');
          found = messages.filter((m) => day(m.internalDate) >= from).map((m) => m.uid);
        } else if (range) {
          const start = Number(range[1]);
          const top = messages.at(-1)?.uid;
          // n:* takes in the newest message even when n is past it (RFC 3501, 6.4.8).
          found = messages.filter((m) => m.uid >= start).map((m) => m.uid);
          if (found.length === 0 && top !== undefined) found = [top];
        } else {
          send(`${tag} BAD unknown search${CRLF}`);
          return;
        }
        send(`* SEARCH${found.map((uid) => ` ${uid}`).join('')}${CRLF}`);
        ok();
      } else if (upper.startsWith('UID FETCH ') && loggedIn) {
        const match = /^UID FETCH (\d+) \((.*)\)$/i.exec(text);
        const uid = Number(match?.[1]);
        const items = match?.[2] ?? '';
        const index = this.options.messages.findIndex((m) => m.uid === uid);
        const message = this.options.messages[index];
        if (!message) {
          ok();
          return;
        }
        const part = /^BODY\.PEEK\[([\d.]+)\]<0\.(\d+)>$/i.exec(items);
        if (part) {
          const path = part[1] ?? '';
          this.fetchedSections.push(`${uid}:${path}`);
          const found = section(parsePart(message.raw), path);
          const body = found?.body ?? Buffer.alloc(0);
          const bytes = this.options.ignorePartial ? body : body.subarray(0, Number(part[2]));
          send(
            Buffer.concat([
              Buffer.from(
                `* ${index + 1} FETCH (UID ${uid} BODY[${path}]<0> {${bytes.length}}${CRLF}`,
              ),
              bytes,
              Buffer.from(`)${CRLF}`),
            ]),
          );
          ok();
        } else if (items === 'UID INTERNALDATE RFC822.SIZE ENVELOPE BODYSTRUCTURE') {
          send(
            `* ${index + 1} FETCH (UID ${uid} INTERNALDATE "${message.internalDate}" RFC822.SIZE ${message.raw.length} ENVELOPE ${envelope(message.raw)} BODYSTRUCTURE ${bodystructure(parsePart(message.raw))})${CRLF}`,
          );
          ok();
        } else {
          send(`${tag} BAD unknown fetch${CRLF}`);
        }
      } else if (upper === 'LOGOUT') {
        send(`* BYE Logging out${CRLF}`);
        ok();
        end();
      } else {
        send(`${tag} BAD Command unknown or not allowed${CRLF}`);
      }
    };

    const take = () => {
      for (;;) {
        if (literal > 0) {
          if (inbound.length < literal) return;
          pending.push(Buffer.from(inbound.subarray(0, literal)));
          inbound = inbound.subarray(literal);
          literal = 0;
          continue;
        }
        const end = inbound.indexOf('\r\n');
        if (end < 0) return;
        const line = inbound.subarray(0, end).toString('utf8');
        inbound = inbound.subarray(end + 2);
        const size = /\{(\d+)\}$/.exec(line);
        if (size) {
          pending.push(line.slice(0, -size[0].length));
          literal = Number(size[1]);
          send(`+ Ready for literal data${CRLF}`);
          continue;
        }
        pending.push(line);
        const first = pending[0];
        const text = typeof first === 'string' ? first : '';
        const space = text.indexOf(' ');
        const tag = text.slice(0, space);
        const parts = [text.slice(space + 1), ...pending.slice(1)];
        pending = [];
        handle(
          tag,
          parts.filter((part) => typeof part !== 'string' || part !== ''),
        );
      }
    };

    send(`* OK [CAPABILITY IMAP4rev1] Fake IMAP ready${CRLF}`);

    return {
      write: (data) => {
        if (ended) return Promise.reject(new Error('closed'));
        inbound = Buffer.concat([inbound, Buffer.from(data)]);
        take();
        return Promise.resolve();
      },
      data: {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<Uint8Array>>((resolve) => {
              const chunk = queue.shift();
              if (chunk) resolve({ value: chunk, done: false });
              else if (ended) resolve({ value: undefined, done: true });
              else waiting = resolve;
            }),
        }),
      },
      close: () => {
        this.closed[index] = true;
        end();
      },
    };
  }
}

/** The astring arguments of a command: atoms, quoted strings and literals. */
function astrings(parts: (string | Buffer)[], skip: number): string[] {
  const out: string[] = [];
  let first = true;
  for (const part of parts) {
    if (typeof part !== 'string') {
      out.push(part.toString('utf8'));
      continue;
    }
    let text = first ? part.slice(skip) : part;
    first = false;
    for (;;) {
      text = text.replace(/^ +/, '');
      if (!text) break;
      if (text.startsWith('"')) {
        let value = '';
        let i = 1;
        for (; i < text.length && text[i] !== '"'; i += 1) {
          if (text[i] === '\\') i += 1;
          value += text[i] ?? '';
        }
        out.push(value);
        text = text.slice(i + 1);
      } else {
        const atom = /^[^ ]+/.exec(text)?.[0] ?? '';
        out.push(atom);
        text = text.slice(atom.length);
      }
    }
  }
  return out;
}
