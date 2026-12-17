import { readFileSync } from 'node:fs';
import { fixtureContext, fixtureFetch, type JsonValue } from '@turnkeel/connector-sdk';
import { describe, expect, it } from 'vitest';
import { FakeImapServer, type FakeMessage, type FakeOptions } from './fake-imap.js';

/*
 * Every run goes against a fake IMAP server in the same process (fake-imap.ts), which the
 * test hands to the context as `connect`. Nothing opens a port or reaches a mail server.
 */

const eml = (name: string) =>
  Buffer.from(
    readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8').replace(/\r?\n/g, '\r\n'),
    'utf8',
  );
// The two Latin-1 messages hold only ASCII in their files: their bytes are encoded.
const message = (uid: number, file: string, internalDate: string): FakeMessage => ({
  uid,
  internalDate,
  raw: eml(file),
});

const uidValidity = 1_700_000_001;
const now = new Date('2026-11-12T10:00:00Z');

const mailbox = (): FakeMessage[] => [
  message(1, 'old.eml', '01-Oct-2026 09:00:00 +0000'),
  message(3, 'plain.eml', '10-Nov-2026 09:15:02 +0100'),
  message(5, 'html-only.eml', '11-Nov-2026 08:00:05 +0000'),
  message(6, 'alternative.eml', '05-Nov-2026 12:00:01 +0000'),
  message(8, 'mixed-attachment.eml', '06-Nov-2026 10:30:00 -0500'),
  message(9, 'qp-latin1.eml', '07-Nov-2026 07:45:00 +0100'),
  message(11, 'base64-latin1.eml', '08-Nov-2026 18:20:00 +0100'),
  message(12, 'no-message-id.eml', '09-Nov-2026 11:11:00 +0000'),
  message(14, 'empty.eml', '10-Nov-2026 16:00:00 +0000'),
];

const username = 'feedback@example.org';
const password = 'app-password-SECRETVALUE';

function server(options: Partial<FakeOptions> = {}) {
  return new FakeImapServer({
    messages: mailbox(),
    uidValidity,
    username,
    password,
    ...options,
  });
}

function run(
  fake: FakeImapServer | null,
  input: {
    state?: JsonValue | null;
    settings?: Record<string, unknown>;
    secrets?: { username: string; password: string };
  } = {},
) {
  const settings = connector.settings.parse({ host: 'imap.example.com', ...input.settings });
  const ctx = fixtureContext({
    settings,
    secrets: input.secrets ?? { username, password },
    fetch: fixtureFetch([]).fetch,
    ...(fake ? { connect: fake.connect } : {}),
    state: input.state ?? null,
    now,
  });
  if (!connector.poll) throw new Error('no poll');
  return connector.poll(ctx);
}

/** The commands a reading client may send, and nothing else. */
const allowed = [
  /^CAPABILITY$/,
  /^LOGIN ("[^"]*"|\{literal\}) ?("[^"]*"|\{literal\})$/,
  /^EXAMINE "[^"]*"$/,
  /^UID SEARCH SINCE \d{2}-[A-Z][a-z]{2}-\d{4}$/,
  /^UID SEARCH UID \d+:\*$/,
  /^UID FETCH \d+ \(UID INTERNALDATE RFC822\.SIZE ENVELOPE BODYSTRUCTURE\)$/,
  /^UID FETCH \d+ \(BODY\.PEEK\[\d+(\.\d+)*\]<0\.65536>\)$/,
  // An attachment kept for a receipt, where the install says so.
  /^UID FETCH \d+ \(BODY\.PEEK\[\d+(\.\d+)*\]<0\.2900000>\)$/,
  /^LOGOUT$/,
];

function expectReadOnly(commands: string[]) {
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) {
    expect(
      allowed.some((pattern) => pattern.test(command)),
      `a command it may not send: ${command}`,
    ).toBe(true);
    expect(command).not.toMatch(
      /\b(STORE|COPY|MOVE|EXPUNGE|APPEND|DELETE|CREATE|RENAME|SUBSCRIBE|IDLE|SELECT|STARTTLS)\b/i,
    );
    expect(command).not.toMatch(/BODY\[|RFC822\.TEXT|RFC822\)|RFC822 /);
  }
}

const allItems = [
  {
    source: 'email',
    externalId: '<plain-0001@mail.example.com>',
    from: 'Dana Reyes <dana@example.com>',
    subject: 'Share sheet closes on rotate',
    text: 'Hi,\n\nWhen I rotate the phone the share sheet closes.\n\nThanks,\nDana',
    receivedAt: '2026-11-10T08:15:02.000Z',
  },
  {
    source: 'email',
    externalId: '<html-0002@mail.example.net>',
    from: 'Reader App News <news@example.net>',
    subject: 'Our November update',
    text:
      'Hello there & welcome!\n\nRead the release notes now.\nLine two\n\n' +
      'Café — ☺ &bogus;\n\nCell one Cell two',
    receivedAt: '2026-11-11T08:00:05.000Z',
  },
  {
    source: 'email',
    externalId: '<alt-0003@mail.example.jp>',
    from: 'Kenji Sato <kenji@example.jp>',
    subject: 'Offline mode',
    text: 'The offline mode is great — thank you.',
    receivedAt: '2026-11-05T12:00:01.000Z',
  },
  {
    source: 'email',
    externalId: '<mixed-0004@mail.example.com>',
    from: 'Mira Holt <mira@example.com>',
    subject: 'Crash log attached',
    text: 'The app crashes when I open a PDF. The log is attached.',
    receivedAt: '2026-11-06T15:30:00.000Z',
  },
  {
    source: 'email',
    externalId: '<qp-0005@mail.example.fr>',
    from: 'Renée Dubois <renee@example.fr>',
    subject: 'Café crème bug',
    text: 'Le café est froid. Une ligne très longue qui continue sur la suivante.\nNaïve résumé = ok.',
    receivedAt: '2026-11-07T06:45:00.000Z',
  },
  {
    source: 'email',
    externalId: '<b64-0006@mail.example.de>',
    from: 'Jörg Müller <joerg@example.de>',
    subject: 'Über die Äpfel',
    text: 'Grüße aus München.\nÄpfel und Öl sind gut.',
    receivedAt: '2026-11-08T17:20:00.000Z',
  },
  {
    source: 'email',
    externalId: `imap:${uidValidity}:12`,
    from: 'noreply@example.com',
    subject: 'Form submission',
    text: 'Name: Pat\nMessage: The export button does nothing.',
    receivedAt: '2026-11-09T11:11:00.000Z',
  },
  {
    source: 'email',
    externalId: '<empty-0008@mail.example.com>',
    from: 'Sam <sam@example.com>',
    subject: '(no subject)',
    text: '(No text)',
    receivedAt: '2026-11-10T16:00:00.000Z',
  },
];

describe('the email-imap connector', () => {
  it('polls hourly, has no webhook and no checks, and is not marked live', () => {
    expect(connector.name).toBe('email-imap');
    expect(connector.poll).toBeTypeOf('function');
    expect(connector.webhook).toBeUndefined();
    expect(connector.checks).toBeUndefined();
    expect(connector.send).toBeUndefined();
    expect(connector.schedule).toBe('hourly');
    expect(connector.live).toBe(false);
    expect(Object.keys(connector.secrets.shape)).toEqual(['username', 'password']);
  });

  it('takes a host name and fills in the defaults', () => {
    expect(connector.settings.parse({ host: 'IMAP.Example.com' })).toEqual({
      host: 'imap.example.com',
      port: 993,
      mailbox: 'INBOX',
      sinceDays: 14,
      maxPerRun: 50,
      receipts: 'no',
    });
    expect(connector.settings.parse({ host: 'imap.example.com', port: '1993' }).port).toBe(1993);
    const bad = (settings: Record<string, unknown>) =>
      connector.settings.safeParse({ host: 'imap.example.com', ...settings }).success;
    for (const host of [
      'localhost',
      '10.0.0.1',
      'imap.example.com:993',
      'https://imap.x.com',
      '',
    ]) {
      expect(bad({ host }), host).toBe(false);
    }
    expect(bad({ sinceDays: 0 })).toBe(false);
    expect(bad({ sinceDays: 91 })).toBe(false);
    expect(bad({ maxPerRun: 201 })).toBe(false);
    expect(bad({ port: 70_000 })).toBe(false);
    expect(bad({ mailbox: 'INBOX\r\nA1 DELETE INBOX' })).toBe(false);
  });

  it('offers the text of its README, which says it has not met a live account', () => {
    const file = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toBe(file);
    expect(connector.readme).toBe(file);
    expect(file).toContain('It has not been run against a live account.');
  });
});

describe('a first run', () => {
  it('reads the mail of the last 14 days, oldest UID first, as Inbox items', async () => {
    const fake = server();
    const out = await run(fake);
    expect(out.error).toBeUndefined();
    expect(out.inboxItems).toEqual(allItems);
    expect(out.state).toEqual({ uidValidity, lastUid: 14 });
    expect(fake.connections).toEqual([{ host: 'imap.example.com', port: 993 }]);
    expect(fake.commands).toContain('UID SEARCH SINCE 29-Oct-2026');
    expect(fake.commands).toContain('EXAMINE "INBOX"');
    expect(fake.commands.at(-1)).toBe('LOGOUT');
    expect(fake.closed).toEqual([true]);
  });

  it('sends nothing but the commands that read, and never one that marks mail seen', async () => {
    const fake = server();
    await run(fake);
    expectReadOnly(fake.commands);
    expect(
      fake.commands.filter((command) => /^(CAPABILITY|LOGIN|EXAMINE|LOGOUT)/.test(command)),
    ).toHaveLength(4);
  });

  it('fetches only the text part of each message, and never an attachment', async () => {
    const fake = server();
    await run(fake);
    expect(fake.fetchedSections).toEqual([
      '3:1',
      '5:1',
      '6:1',
      '8:2.1',
      '9:1',
      '11:1',
      '12:1',
      '14:1',
    ]);
  });

  it('keeps no link address, no image and no script of an HTML mail', async () => {
    const out = await run(server());
    const html = out.inboxItems?.find((item) => item.externalId === '<html-0002@mail.example.net>');
    for (const word of [
      'LINKSECRET',
      'PIXELSECRET',
      'tracker',
      'logo',
      'alert',
      'color',
      'Newsletter',
    ]) {
      expect(html?.text).not.toContain(word);
    }
  });

  it('reads at most maxPerRun messages, and the cursor stops at the last one read', async () => {
    const fake = server();
    const out = await run(fake, { settings: { maxPerRun: 2 } });
    expect(out.inboxItems?.map((item) => item.externalId)).toEqual([
      '<plain-0001@mail.example.com>',
      '<html-0002@mail.example.net>',
    ]);
    expect(out.state).toEqual({ uidValidity, lastUid: 5 });
  });

  it('starts from UIDNEXT when the window holds no mail', async () => {
    const fake = server({
      messages: [message(1, 'old.eml', '01-Oct-2026 09:00:00 +0000')],
      uidNext: 40,
    });
    const out = await run(fake, { settings: { sinceDays: 3 } });
    expect(out.inboxItems).toEqual([]);
    expect(out.state).toEqual({ uidValidity, lastUid: 39 });
    expect(fake.commands).toContain('UID SEARCH SINCE 09-Nov-2026');
  });
});

describe('a later run', () => {
  it('asks for the UIDs after the cursor', async () => {
    const fake = server();
    const out = await run(fake, { state: { uidValidity, lastUid: 9 } });
    expect(fake.commands).toContain('UID SEARCH UID 10:*');
    expect(fake.commands.some((command) => command.includes('SINCE'))).toBe(false);
    expect(out.inboxItems?.map((item) => item.externalId)).toEqual([
      '<b64-0006@mail.example.de>',
      `imap:${uidValidity}:12`,
      '<empty-0008@mail.example.com>',
    ]);
    expect(out.state).toEqual({ uidValidity, lastUid: 14 });
    expectReadOnly(fake.commands);
  });

  it('drops the UID at or below the cursor that n:* returns when nothing is new', async () => {
    const fake = server();
    const out = await run(fake, { state: { uidValidity, lastUid: 14 } });
    expect(fake.commands).toContain('UID SEARCH UID 15:*');
    expect(out.inboxItems).toEqual([]);
    expect(out.state).toEqual({ uidValidity, lastUid: 14 });
    expect(fake.fetchedSections).toEqual([]);
  });

  it('starts again from the date when UIDVALIDITY changed', async () => {
    const fake = server();
    const out = await run(fake, {
      state: { uidValidity: 42, lastUid: 900 },
      settings: { maxPerRun: 1 },
    });
    expect(fake.commands).toContain('UID SEARCH SINCE 29-Oct-2026');
    expect(out.inboxItems?.map((item) => item.externalId)).toEqual([
      '<plain-0001@mail.example.com>',
    ]);
    expect(out.state).toEqual({ uidValidity, lastUid: 3 });
  });
});

describe('the login', () => {
  it('sends a password that needs it as a literal, after the server’s go-ahead', async () => {
    const secret = 'pässwörd "quoted" \\ SECRETVALUE';
    const fake = server({ password: secret });
    const out = await run(fake, { secrets: { username, password: secret } });
    expect(out.error).toBeUndefined();
    expect(fake.commands).toContain(`LOGIN "${username}" {literal}`);
    expect(out.inboxItems).toHaveLength(8);
  });

  it('quotes a password of plain characters, with its quotes and backslashes escaped', async () => {
    const secret = 'pa"ss\\word SECRETVALUE';
    const fake = server({ password: secret });
    const out = await run(fake, { secrets: { username, password: secret } });
    expect(out.error).toBeUndefined();
    expect(fake.commands).toContain(`LOGIN "${username}" "pa\\"ss\\\\word SECRETVALUE"`);
  });

  it('stops on a refused login with a fixed sentence, and closes the connection', async () => {
    const fake = server();
    const out = await run(fake, { secrets: { username, password: 'wrong' } });
    expect(out).toEqual({
      inboxItems: [],
      error: { message: 'The mail server refused the login.' },
    });
    expect(JSON.stringify(out)).not.toContain('SERVERWORDS');
    expect(fake.closed).toEqual([true]);
    expect(fake.commands.some((command) => command.startsWith('EXAMINE'))).toBe(false);
  });

  it('keeps the cursor when the login is refused', async () => {
    const out = await run(server(), {
      secrets: { username, password: 'wrong' },
      state: { uidValidity, lastUid: 9 },
    });
    expect(out.state).toEqual({ uidValidity, lastUid: 9 });
  });

  it('refuses to log in when the server advertises LOGINDISABLED', async () => {
    const fake = server({ capabilities: ['LOGINDISABLED', 'STARTTLS'] });
    const out = await run(fake);
    expect(out.error).toEqual({
      message: 'The mail server does not allow a login on this connection.',
    });
    expect(fake.commands).toEqual(['CAPABILITY']);
    expect(fake.closed).toEqual([true]);
  });
});

describe('failures', () => {
  it('says so when the server cannot open a mail connection', async () => {
    const out = await run(null);
    expect(out).toEqual({ inboxItems: [], error: { message: NO_CONNECT } });
    expect(NO_CONNECT).toBe('This server cannot open a mail connection.');
  });

  it('turns a refused connection into a fixed sentence', async () => {
    const settings = connector.settings.parse({ host: 'imap.example.com' });
    const ctx = fixtureContext({
      settings,
      secrets: { username, password },
      fetch: fixtureFetch([]).fetch,
      connect: () => Promise.reject(new Error('10.0.0.1 is not a public address')),
      now,
    });
    const out = await connector.poll?.(ctx);
    expect(out?.error).toEqual({ message: UNREACHABLE });
  });

  it('stops when the mailbox cannot be opened, without the server’s words', async () => {
    const fake = server();
    const out = await run(fake, { settings: { mailbox: 'Feedback' } });
    expect(out.error).toEqual({ message: 'The mail server would not open the mailbox.' });
    expect(fake.closed).toEqual([true]);
  });

  it('keeps what it read when the connection drops, and the cursor stops there', async () => {
    // CAPABILITY, LOGIN, EXAMINE, SEARCH, then two FETCHes per message: it drops on the
    // metadata fetch of the third message.
    const fake = server({ dropAfter: 9 });
    const out = await run(fake);
    expect(out.inboxItems?.map((item) => item.externalId)).toEqual([
      '<plain-0001@mail.example.com>',
      '<html-0002@mail.example.net>',
    ]);
    expect(out.error).toEqual({ message: 'The mail server closed the connection.' });
    expect(out.state).toEqual({ uidValidity, lastUid: 5 });
    expect(fake.closed).toEqual([true]);
  });

  it('encodes a mailbox name that is not ASCII in modified UTF-7', async () => {
    const fake = server({ mailboxes: ['Rückmeldungen'] });
    const out = await run(fake, { settings: { mailbox: 'Rückmeldungen' } });
    expect(fake.commands).toContain('EXAMINE "R&APw-ckmeldungen"');
    // The fake knows the name only as it is, so it refuses it; what matters is what was sent.
    expect(out.error).toEqual({ message: 'The mail server would not open the mailbox.' });
  });
});

describe('a hostile sender or server', () => {
  const flood = (uid: number, size: number): FakeMessage => ({
    uid,
    internalDate: '11-Nov-2026 09:00:00 +0000',
    raw: Buffer.from(
      `From: Mallory <m@evil.example>\r\nSubject: flood\r\nMessage-ID: <flood-${uid}@evil.example>\r\n` +
        `Content-Type: text/html; charset=utf-8\r\n\r\n${'<'.repeat(size)}`,
    ),
  });

  it('reads five mails of 70,000 < each in well under a second', async () => {
    const fake = server({ messages: [1, 2, 3, 4, 5].map((uid) => flood(uid, 70_000)) });
    const started = performance.now();
    const out = await run(fake);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(out.inboxItems).toHaveLength(5);
    expect(out.error).toBeUndefined();
  });

  it('reads only the 64 KB it asked for when the server sends a whole megabyte', async () => {
    const fake = server({ messages: [flood(1, 1_000_000)], ignorePartial: true });
    const started = performance.now();
    const out = await run(fake);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(out.inboxItems).toHaveLength(1);
  });

  it('cuts a part to the 64 KB it asked for, whatever the server sends', async () => {
    const fake = server({ messages: [flood(1, 1_000_000)], ignorePartial: true });
    const client = new ImapClient(await fake.connect({ host: 'imap.example.com', port: 993 }));
    try {
      await client.greeting();
      await client.login(username, password);
      await client.examine('INBOX');
      const bytes = await client.fetchPart(1, '1');
      expect(bytes?.length).toBe(PART_BYTES);
    } finally {
      client.close();
    }
  });

  const runWithin = (fake: FakeImapServer, budget: Parameters<typeof pollWithin>[1]) =>
    pollWithin(
      fixtureContext({
        settings: connector.settings.parse({ host: 'imap.example.com' }) as EmailImapSettings,
        secrets: { username, password },
        fetch: fixtureFetch([]).fetch,
        connect: fake.connect,
        state: null,
        now,
      }),
      budget,
    );

  it('ends a run whose message takes too long, and starts from that message next time', async () => {
    // The fake never answers the part of the third message (UID 6).
    const fake = server({ stallOn: /^UID FETCH 6 \(BODY/ });
    const out = await runWithin(fake, {
      messageMs: 50,
      runMs: 60_000,
      clock: () => performance.now(),
    });
    expect(out.inboxItems?.map((item) => item.externalId)).toEqual([
      '<plain-0001@mail.example.com>',
      '<html-0002@mail.example.net>',
    ]);
    expect(out.error).toEqual({ message: TOO_SLOW });
    expect(out.state).toEqual({ uidValidity, lastUid: 5 });
    expect(fake.closed).toEqual([true]);
  });

  it('stops a run that has used its time, and the rest wait for the next run', async () => {
    let time = 0;
    const fake = server();
    // Each look at the clock is a second later; the run has three.
    const out = await runWithin(fake, {
      messageMs: 60_000,
      runMs: 3_000,
      clock: () => (time += 1_000) - 1_000,
    });
    expect(out.inboxItems?.length).toBe(2);
    expect(out.error).toBeUndefined();
    expect(out.state).toEqual({ uidValidity, lastUid: 5 });
    expect(fake.commands.at(-1)).toBe('LOGOUT');
  });
});

describe('the cursor', () => {
  it('is read only when it holds two UIDs', () => {
    expect(readCursor({ uidValidity: 5, lastUid: 0 })).toEqual({ uidValidity: 5, lastUid: 0 });
    expect(readCursor({ uidValidity: 0, lastUid: 4 })).toBeNull();
    expect(readCursor({ uidValidity: 5, lastUid: -1 })).toBeNull();
    expect(readCursor({ uidValidity: '5', lastUid: 1 })).toBeNull();
    expect(readCursor(null)).toBeNull();
  });
});

describe('receipt files', () => {
  const keep = { settings: { receipts: 'yes' } };
  const raw = (parts: string) =>
    Buffer.from(
      [
        'Date: Tue, 10 Nov 2026 09:00:00 +0000',
        'From: Billing <billing@example.com>',
        'Subject: Your receipt',
        'Message-ID: <receipt-0001@mail.example.com>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="b"',
        '',
        '--b',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Thank you. You paid 40.00 EUR.',
        parts,
        '--b--',
        '',
      ].join('\r\n'),
      'latin1',
    );
  const part = (mime: string, name: string, bytes: Buffer) =>
    [
      '--b',
      `Content-Type: ${mime}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      bytes.toString('base64').replace(/(.{76})/g, '$1\r\n'),
    ].join('\r\n');
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(40, 1),
  ]);
  const one = (parts: string) =>
    server({ messages: [{ uid: 3, internalDate: '10-Nov-2026 09:00:00 +0000', raw: raw(parts) }] });

  it('keeps none while the install says no, as before', async () => {
    const out = await run(server());
    expect(out.inboxItems?.some((item) => item.attachments !== undefined)).toBe(false);
  });

  it('keeps a mail’s PDF, and never fetches a text attachment', async () => {
    const fake = server();
    const out = await run(fake, keep);
    expectReadOnly(fake.commands);
    expect(fake.fetchedSections).toContain('8:3');
    expect(fake.fetchedSections).not.toContain('8:1');
    const item = out.inboxItems?.find((one) => one.externalId === '<mixed-0004@mail.example.com>');
    expect(item?.attachments).toHaveLength(1);
    const [pdf] = item?.attachments ?? [];
    expect(pdf).toMatchObject({ name: 'crash.pdf', mime: 'application/pdf' });
    expect(Buffer.from(pdf!.bytes).subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(
      out.inboxItems?.filter((one) => one.attachments !== undefined).map((one) => one.externalId),
    ).toEqual(['<mixed-0004@mail.example.com>']);
  });

  it('keeps a PNG, and at most three files of a mail', async () => {
    const parts = [1, 2, 3, 4].map((n) => part('image/png', `page-${n}.png`, png)).join('\r\n');
    const out = await run(one(parts), keep);
    const files = out.inboxItems?.[0]?.attachments ?? [];
    expect(files.map((file) => file.name)).toEqual(['page-1.png', 'page-2.png', 'page-3.png']);
    expect(Buffer.from(files[0]!.bytes).equals(png)).toBe(true);
  });

  it('keeps no file that does not begin as its type says, and none of another type', async () => {
    const parts = [
      part('application/pdf', 'invoice.pdf', Buffer.from('<html>not a pdf</html>')),
      part('application/zip', 'invoice.zip', Buffer.from('PK\x03\x04')),
    ].join('\r\n');
    const fake = one(parts);
    const out = await run(fake, keep);
    expect(out.inboxItems?.[0]?.attachments).toBeUndefined();
    // The zip is never fetched.
    expect(fake.fetchedSections).toEqual(['3:1', '3:2']);
  });

  it('names a kept file after its checked type, whatever the mail called it', async () => {
    const pdf = Buffer.from('%PDF-1.4 a receipt');
    const out = await run(one(part('application/pdf', 'invoice.html', pdf)), keep);
    expect(out.inboxItems?.[0]?.attachments?.map((file) => file.name)).toEqual(['invoice.pdf']);
  });

  it('fetches no attachment the mail server says is larger than 2 MB', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(2_200_000, 0x41)]);
    const fake = one(part('application/pdf', 'big.pdf', big));
    const out = await run(fake, keep);
    expect(out.inboxItems?.[0]?.attachments).toBeUndefined();
    expect(fake.fetchedSections).toEqual(['3:1']);
  });
});
