import { readFileSync } from 'node:fs';
import {
  SIGNATURE_HEADER,
  defineConnector,
  fixtureContext,
  fixtureFetch,
  verifySignature,
  withinTolerance,
  type PostToSend,
} from '@turnkeel/connector-sdk';
import { describe, expect, it } from 'vitest';

const url = 'https://scheduler.example.com/turnkeel';
const secret = 'a-signing-secret-of-some-length';
const now = new Date('2026-11-14T10:00:12.000Z');

const post: PostToSend = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Export any note as a PDF',
  text: 'Open a note, choose Share, then Export as PDF.',
  thread: null,
  poll: null,
  channel: 'X',
  link: null,
  scheduledAt: '2026-11-14T10:00:00.000Z',
  files: [{ url: 'https://files.example.com/a.png?sig=1', name: 'a.png', mime: 'image/png' }],
  approvedBy: { kind: 'user', id: '00000000-0000-4000-8000-000000000002' },
  approvedAt: '2026-11-12T09:00:00.000Z',
};

function send(routes: Parameters<typeof fixtureFetch>[0]) {
  const stub = fixtureFetch(routes);
  const ctx = fixtureContext({
    settings: { url },
    secrets: { signingSecret: secret },
    fetch: stub.fetch,
    now,
  });
  return { stub, result: publisher.send!(ctx, post) };
}

describe('the webhook-publisher connector (R58)', () => {
  it('is a publisher with no schedule, an https address and a signing secret, not marked live', () => {
    expect(publisher.name).toBe('webhook-publisher');
    expect(publisher.schedule).toBe('none');
    expect(publisher.live).toBe(false);
    expect(publisher.poll).toBeUndefined();
    expect(publisher.webhook).toBeUndefined();
    expect(Object.keys(publisher.settings.shape)).toEqual(['url']);
    expect(Object.keys(publisher.secrets.shape)).toEqual(['signingSecret']);
    expect(() => defineConnector(publisher)).not.toThrow();
  });

  it('an install with an address that is not https cannot be saved', () => {
    expect(publisher.settings.safeParse({ url: 'http://scheduler.example.com/' }).success).toBe(
      false,
    );
    expect(publisher.settings.safeParse({ url: 'ftp://scheduler.example.com/' }).success).toBe(
      false,
    );
    expect(
      publisher.settings.safeParse({ url: 'https://u:p@scheduler.example.com/' }).success,
    ).toBe(false);
    expect(publisher.settings.safeParse({ url }).success).toBe(true);
    expect(publisher.secrets.safeParse({ signingSecret: 'short' }).success).toBe(false);
  });

  it('posts the fields that are sent, signed with HMAC-SHA256 of the raw body, with sentAt', async () => {
    const { stub, result } = send([
      { method: 'POST', match: url, body: { url: 'https://x.example.com/p/1', id: 'p-1' } },
    ]);
    expect(await result).toEqual({ url: 'https://x.example.com/p/1', id: 'p-1' });
    expect(stub.requests).toHaveLength(1);
    const [request] = stub.requests;
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(url);
    const raw = request?.body ?? '';
    const signature = request?.headers[SIGNATURE_HEADER.toLowerCase()];
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifySignature(secret, raw, signature)).toBe(true);
    expect(verifySignature('another-secret-entirely', raw, signature)).toBe(false);
    const body = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        'approvedAt',
        'approvedBy',
        'channel',
        'files',
        'id',
        'link',
        'poll',
        'scheduledAt',
        'sentAt',
        'text',
        'thread',
        'title',
      ].sort(),
    );
    expect(body).toMatchObject({ id: post.id, text: post.text, sentAt: now.toISOString() });
    expect(withinTolerance(body.sentAt as string, now)).toBe(true);
  });

  it('a 2xx with no body, or a body that is not JSON, is posted with no result', async () => {
    expect(await send([{ method: 'POST', match: url, status: 204 }]).result).toEqual({});
    expect(await send([{ method: 'POST', match: url, body: 'ok' }]).result).toEqual({});
    // A result that is not an address, or an id with control characters, is not kept.
    expect(
      await send([
        { method: 'POST', match: url, body: { url: 'javascript:alert(1)', id: 'a\u0007b' } },
      ]).result,
    ).toEqual({});
  });

  it('any other answer fails in Turnkeel words, never the receiver’s', async () => {
    const failed = send([
      { method: 'POST', match: url, status: 500, body: 'secret receiver words' },
    ]).result;
    await expect(failed).rejects.toBeInstanceOf(SendFailed);
    await expect(failed).rejects.toThrow('The webhook answered with HTTP 500.');
    const unreachable = send([]).result;
    await expect(unreachable).rejects.toThrow('The webhook could not be reached.');
  });

  it('offers the text of its README', () => {
    const file = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toBe(file);
    expect(publisher.readme).toBe(file);
  });
});

describe('what a receiver said when it refused a post', () => {
  it('reads a JSON error or message, or plain text, and nothing from HTML', () => {
    expect(saidIn('{"error":"Text too long."}', 'application/json')).toBe('Text too long.');
    expect(saidIn('{"error":{"message":"No channel."}}', null)).toBe('No channel.');
    expect(saidIn('{"message":"Rate limited."}', 'application/json')).toBe('Rate limited.');
    expect(saidIn('{"ok":false}', 'application/json')).toBeNull();
    expect(saidIn('Account suspended', 'text/plain')).toBe('Account suspended');
    expect(saidIn('<html><body>No</body></html>', 'text/html')).toBeNull();
    expect(saidIn('   ', 'text/plain')).toBeNull();
  });

  it('takes out control and direction characters, and keeps at most 300 characters', () => {
    expect(cleanSaid('a\u0000b\u202Ec\u200Bd\u001b[0m\n\te')).toBe('a bcd [0m e');
    const cut = cleanSaid('x'.repeat(1_000));
    expect(cut).toHaveLength(300);
    expect(cut?.endsWith('…')).toBe(true);
    expect(cleanSaid('\u0000\u202E')).toBeNull();
  });

  it('carries it on the failure, apart from the sentence', async () => {
    const { result } = send([
      { method: 'POST', match: url, status: 422, body: { error: 'Channel not connected.' } },
    ]);
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SendFailed);
    expect((error as SendFailed).message).toBe('The webhook answered with HTTP 422.');
    expect((error as SendFailed).receiverSaid).toBe('Channel not connected.');
  });
});
