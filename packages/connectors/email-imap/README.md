# Mailbox (IMAP)

The `email-imap` connector of Turnkeel. It reads the mail of one mailbox by IMAP and returns it as items of the Inbox. It polls hourly unless the install says otherwise, and when someone presses Run now.

## Live account

It has not been run against a live account. Every test runs against a fake IMAP server in the same process, which holds the sample messages in `fixtures/`. No test opens a port or reaches a mail server.

The commands and answers were written from the published IMAP standards, which were not read again while this connector was built:

- RFC 3501, IMAP4rev1, and RFC 9051, IMAP4rev2: the commands, `UID SEARCH`, `UID FETCH`, `ENVELOPE`, `BODYSTRUCTURE`, literals, and modified UTF-7 for mailbox names.
- RFC 2045, MIME: base64 and quoted-printable.
- RFC 2047, MIME encoded words in headers.

## It only reads

It reads one mailbox and changes nothing in it, and this holds by how it is built: its IMAP client has a method for each command it may send, and no other way to send one. Those commands are:

- `CAPABILITY`;
- `LOGIN`;
- `EXAMINE`, which opens the mailbox read-only (never `SELECT`);
- `UID SEARCH`;
- `UID FETCH` of `UID INTERNALDATE RFC822.SIZE ENVELOPE BODYSTRUCTURE`, and of `BODY.PEEK[<section>]<0.65536>`, which does not mark a message seen; where the install keeps receipt files, also `BODY.PEEK[<section>]<0.2900000>` for an attachment;
- `LOGOUT`.

It never sends `STORE`, `COPY`, `MOVE`, `EXPUNGE`, `APPEND`, `DELETE`, `CREATE`, `RENAME`, `SUBSCRIBE` or `IDLE`, and no fetch item that sets `\Seen`. A test records every command the fake server receives and fails on anything else.

## How it connects

It connects with the server's `ctx.connect`, which opens TLS only (IMAP over implicit TLS, port 993 unless the install says otherwise), checks the certificate against the host name, goes through the same address check as every connector request, and limits the time and the bytes of a connection. There is no STARTTLS and no plain-text connection. A server without `ctx.connect` gets "This server cannot open a mail connection." It refuses to log in when the mail server advertises `LOGINDISABLED`.

## What it reads

- **The first run**, and any run after the mailbox's `UIDVALIDITY` changed: `UID SEARCH SINCE <date>`, the mail of the last 14 days unless the install says otherwise (1 to 90).
- **Later runs**: `UID SEARCH UID <last UID + 1>:*`. It drops the UID at or below the cursor that `*` can return when nothing is new.

It reads at most 50 messages a run unless the install says otherwise (1 to 200), oldest UID first; the rest wait for the next run. The cursor (`state: { uidValidity, lastUid }`) moves only past messages it read. When the first run finds no mail, the cursor starts at the mailbox's `UIDNEXT`.

For each message it fetches the metadata, chooses the first `text/plain` part that is not an attachment from `BODYSTRUCTURE` (nested multiparts included), or else the first `text/html` part, and fetches that part alone, at most its first 64 KB. Attachments, and messages attached to a message, are never fetched, unless the install keeps receipt files (below). It undoes the transfer encoding (base64, quoted-printable, 7bit, 8bit) and the charset (UTF-8 when the charset is unknown).

HTML is reduced to text before it is kept: the head, scripts and styles are dropped, block tags and `<br>` become line breaks, every tag is removed and entities are decoded. A link keeps its text and never its address, and an image is neither loaded nor named. Runs of blank lines become one.

Each message becomes an Inbox item:

| Field        | From                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------- |
| `source`     | `email`.                                                                                    |
| `externalId` | The Message-ID, or `imap:<UIDVALIDITY>:<UID>` when the message has none.                    |
| `from`       | `Name <address>`, or the address alone, with encoded words decoded. Cut to 300 characters.  |
| `subject`    | The subject, with encoded words decoded. Cut to 300 characters.                             |
| `text`       | The text of the part, trimmed and cut to 20,000 characters; "(No text)" when there is none. |
| `receivedAt` | `INTERNALDATE`, when the mail server received the message.                                  |

Control characters other than tab and newline are taken out of every text.

A refusal or a dropped connection ends the run with a fixed sentence, such as "The mail server refused the login.", "The mail server would not open the mailbox." or "The mail server closed the connection.", and the install records it as its last error. The mail server's own words are never kept or shown. The messages read before a failure are kept. The connection is closed on every path.

## What it needs

Settings:

- **IMAP server**: the host name, such as `imap.example.com`.
- **Port**: 993 unless the provider says otherwise. It must be a port for IMAP over TLS.
- **Mailbox**: the one folder it reads, `INBOX` unless the install says otherwise.
- **First run reads**: days of mail, 14 unless the install says otherwise.
- **Messages per run**: 50 unless the install says otherwise.
- **Keep receipt files**: `no` unless the install says `yes` (above).

Secrets, encrypted before they are stored and never shown again:

- **User name**: the login of the mailbox, often its address.
- **Password**: use an app password made for Turnkeel where the provider offers one, so it can be revoked on its own and the account's own password is never stored. Some providers allow IMAP only with an app password, or only after IMAP is turned on in the account's settings.

The login can read and change the whole mailbox; this connector only reads one folder of it, as above. A mailbox kept for feedback alone, such as `feedback@`, keeps the rest of the account out of reach.

## Fixtures

`fixtures/` holds sample messages written by hand; `fixtures/README.md` lists them and what each test expects.
