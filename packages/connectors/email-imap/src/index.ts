import {
  INBOX_ATTACHMENT_BYTES_MAX,
  INBOX_ATTACHMENTS_MAX,
  attachmentLooksLike,
  defineConnector,
  type AttachmentOut,
  type ConnectorContext,
  type ConnectorSocket,
  type InboxItemOut,
  type JsonValue,
  type RunResult,
} from '@turnkeel/connector-sdk';
import { z } from 'zod';
import {
  ATTACHMENT_FETCH_BYTES,
  ImapClient,
  ImapError,
  sentences,
  type ImapValue,
} from './imap.js';
import {
  attachmentParts,
  chooseTextPart,
  clean,
  decodeTransfer,
  envelopeDate,
  internalDate,
  messageIdOf,
  partText,
  senderOf,
  subjectOf,
} from './mail.js';
import { readme } from './readme.js';

/*
 * The `email-imap` connector: the mail of one mailbox, read by IMAP, as items of
 * the Inbox. It polls hourly unless the install says otherwise.
 *
 * - It only reads. The client in imap.ts can send nothing but CAPABILITY, LOGIN, EXAMINE,
 *   UID SEARCH, UID FETCH (metadata, or one part with BODY.PEEK) and LOGOUT, so it marks
 *   nothing seen and moves, deletes or changes nothing.
 * - It connects with `ctx.connect`, which is TLS only and goes through the server's
 *   address check. There is no STARTTLS and no plain-text connection.
 * - Mail is kept as plain text; HTML is reduced to text. Attachments are never fetched,
 *   unless the install keeps receipts: then a mail's PDF and image attachments, at most
 *   three of 2 MB each, are returned with its item.
 * - A failure is a fixed sentence, never the mail server's words.
 *
 * Not run against a live account: every test runs against a fake server (README.md).
 */

/** The longest text, subject, sender and Message-ID kept. */
export const TEXT_MAX = 20_000;
export const SUBJECT_MAX = 300;
export const FROM_MAX = 300;
export const MESSAGE_ID_MAX = 998;

/** A host name with a dot, such as imap.example.com. */
const hostPattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const settings = z.object({
  host: z.string().trim().toLowerCase().regex(hostPattern),
  port: z.coerce.number().int().min(1).max(65_535).default(993),
  mailbox: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((name) => clean(name, 200) === name && !name.includes('\n') && !name.includes('\t'))
    .default('INBOX'),
  sinceDays: z.coerce.number().int().min(1).max(90).default(14),
  maxPerRun: z.coerce.number().int().min(1).max(200).default(50),
  /** `yes` keeps a mail's PDF and image attachments, for receipts. */
  receipts: z.enum(['no', 'yes']).default('no'),
});
const secrets = z.object({
  username: z.string().min(1).max(1000),
  password: z.string().min(1).max(1000),
});

export type EmailImapSettings = z.infer<typeof settings>;
export type EmailImapSecrets = z.infer<typeof secrets>;
type Context = ConnectorContext<EmailImapSettings, EmailImapSecrets>;

/** Where the last run stopped: the mailbox's UIDVALIDITY and the last UID read. */
export interface Cursor {
  readonly uidValidity: number;
  readonly lastUid: number;
}

export const NO_CONNECT = 'This server cannot open a mail connection.';
export const UNREACHABLE = 'The mail server could not be reached.';

const uint32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

export function readCursor(state: JsonValue | null): Cursor | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const { uidValidity, lastUid } = state as Record<string, JsonValue>;
  if (!uint32(uidValidity) || uidValidity === 0 || !uint32(lastUid)) return null;
  return { uidValidity, lastUid };
}

/**
 * The PDF and image attachments of a message, for a receipt: at most
 * three, each fetched whole when the mail server says it is small enough, decoded, and
 * kept only when it is at most 2 MB and begins as its media type says.
 */
async function readAttachments(
  client: ImapClient,
  uid: number,
  structure: ImapValue | undefined,
): Promise<AttachmentOut[]> {
  const kept: AttachmentOut[] = [];
  for (const part of attachmentParts(structure)) {
    if (kept.length >= INBOX_ATTACHMENTS_MAX) break;
    if (part.size > ATTACHMENT_FETCH_BYTES) continue;
    const fetched = await client.fetchAttachment(uid, part.section);
    // A part cut short, or longer than the server said, is not kept.
    if (fetched === null || fetched.length !== part.size) continue;
    const bytes = decodeTransfer(fetched, part.encoding);
    if (bytes.length === 0 || bytes.length > INBOX_ATTACHMENT_BYTES_MAX) continue;
    if (!attachmentLooksLike(part.mime, bytes)) continue;
    kept.push({ name: part.name, mime: part.mime, bytes: new Uint8Array(bytes) });
  }
  return kept;
}

/**
 * One message as an Inbox item. Fetches its text part alone, and, where the install keeps
 * receipts, its PDF and image attachments.
 */
async function readMessage(
  ctx: Context,
  client: ImapClient,
  uid: number,
  uidValidity: number,
  meta: Map<string, ImapValue>,
): Promise<InboxItemOut> {
  const envelope = meta.get('ENVELOPE');
  const part = chooseTextPart(meta.get('BODYSTRUCTURE'));
  let text = '';
  if (part) {
    const bytes = await client.fetchPart(uid, part.section);
    if (bytes) text = partText(bytes, part);
  }
  const attachments =
    ctx.settings.receipts === 'yes'
      ? await readAttachments(client, uid, meta.get('BODYSTRUCTURE'))
      : [];
  const messageId = clean(messageIdOf(envelope), MESSAGE_ID_MAX);
  const from = clean(senderOf(envelope), FROM_MAX);
  const subject = clean(subjectOf(envelope), SUBJECT_MAX);
  const receivedAt =
    internalDate(meta.get('INTERNALDATE')) ?? envelopeDate(envelope) ?? ctx.now().toISOString();
  return {
    source: 'email',
    externalId: messageId || `imap:${uidValidity}:${uid}`,
    ...(from ? { from } : {}),
    ...(subject ? { subject } : {}),
    text: clean(text, TEXT_MAX) || '(No text)',
    receivedAt,
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

/**
 * The most bytes of attachments one run keeps: a run that has kept this much stops
 * after the message it is on, and the rest wait for the next run, as with its time.
 */
export const ATTACHMENT_BYTES_PER_RUN = 12 * 1024 * 1024;

/** A run within a budget of time. `poll` is this with BUDGET; a test gives a smaller one. */
export async function pollWithin(ctx: Context, budget: Budget): Promise<RunResult> {
  const started = budget.clock();
  const previous = readCursor(ctx.state);
  const items: InboxItemOut[] = [];
  let cursor: Cursor | null = previous;
  let error: string | null = null;
  const result = (): RunResult => ({
    inboxItems: items,
    ...(cursor ? { state: { uidValidity: cursor.uidValidity, lastUid: cursor.lastUid } } : {}),
    ...(error ? { error: { message: error } } : {}),
  });

  if (!ctx.connect) {
    error = NO_CONNECT;
    return result();
  }
  const { host, port, mailbox, sinceDays, maxPerRun } = ctx.settings;
  let socket: ConnectorSocket;
  try {
    socket = await ctx.connect({ host, port });
  } catch {
    error = UNREACHABLE;
    return result();
  }

  const client = new ImapClient(socket);
  try {
    await client.greeting();
    const capabilities = await client.capability();
    if (capabilities.has('LOGINDISABLED')) throw new ImapError(sentences.loginDisabled);
    await client.login(ctx.secrets.username, ctx.secrets.password);
    const box = await client.examine(mailbox);
    const uidValidity = box.uidValidity;
    if (uidValidity === null) throw new ImapError(sentences.noUidValidity);

    let uids: number[];
    if (previous && previous.uidValidity === uidValidity) {
      const after = previous.lastUid;
      uids = after >= 0xffffffff ? [] : await client.searchFrom(after + 1);
      uids = uids.filter((uid) => uid > after);
    } else {
      // A first run, or a mailbox whose UIDs were reset: start again from the date.
      cursor = null;
      const since = new Date(ctx.now().getTime() - sinceDays * 86_400_000);
      uids = await client.searchSince(since);
      if (uids.length === 0 && box.uidNext !== null) {
        cursor = { uidValidity, lastUid: box.uidNext - 1 };
      }
    }
    uids = [...new Set(uids)].sort((a, b) => a - b).slice(0, maxPerRun);

    let attachmentBytes = 0;
    for (const uid of uids) {
      if (budget.clock() - started >= budget.runMs) break;
      if (attachmentBytes >= ATTACHMENT_BYTES_PER_RUN) break;
      const item = await within(
        budget.messageMs,
        client,
        (async () => {
          const meta = await client.fetchMeta(uid);
          // A message removed since the search has nothing to read.
          return meta ? readMessage(ctx, client, uid, uidValidity, meta) : null;
        })(),
      );
      if (item) items.push(item);
      for (const kept of item?.attachments ?? []) attachmentBytes += kept.bytes.length;
      cursor = { uidValidity, lastUid: uid };
    }

    try {
      await within(budget.messageMs, client, client.logout());
    } catch {
      // The run is done; a LOGOUT that fails changes nothing.
    }
  } catch (thrown) {
    error = thrown instanceof ImapError ? thrown.message : 'The mail could not be read.';
  } finally {
    client.close();
  }
  return result();
}

export default defineConnector({
  name: 'email-imap',
  title: 'Mailbox (IMAP)',
  description: 'Reads the mail of one mailbox by IMAP, without changing it, for the Inbox.',
  settings,
  secrets,
  fields: {
    host: {
      label: 'IMAP server',
      help: 'The host name of the mail server, such as imap.example.com.',
    },
    port: {
      label: 'Port',
      help: 'The port for IMAP over TLS: 993 unless the provider says otherwise.',
    },
    mailbox: { label: 'Mailbox', help: 'The one folder it reads, such as INBOX.' },
    sinceDays: {
      label: 'First run reads',
      help: 'How many days of mail the first run reads, from 1 to 90.',
    },
    maxPerRun: {
      label: 'Messages per run',
      help: 'The most messages one run reads, from 1 to 200; the rest wait for the next run.',
    },
    receipts: {
      label: 'Keep receipt files',
      help: 'yes keeps the PDF and image attachments of each mail, up to three of 2 MB each, so a receipt suggested from the mail holds its file. no keeps none.',
    },
    username: { label: 'User name', help: 'The login of the mailbox, often its address.' },
    password: {
      label: 'Password',
      help: 'An app password made for Turnkeel, where the provider offers one.',
    },
  },
  schedule: 'hourly',
  live: false,
  readme,
  poll,
});

export { readme };
