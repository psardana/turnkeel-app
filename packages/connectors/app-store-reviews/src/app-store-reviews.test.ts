import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  fixtureContext,
  fixtureFetch,
  type FixtureRoute,
  type JsonValue,
} from '@turnkeel/connector-sdk';
import { beforeAll, describe, expect, it } from 'vitest';
import connector, {
  API_BASE,
  TOKEN_SECONDS,
  clean,
  makeToken,
  nextPage,
  readme,
  toItem,
  type AppStoreReviewsSecrets,
} from './index.js';

/*
 * Every run goes against a stub of the App Store Connect API (`fixtureFetch`), with a
 * signing key made here. Nothing reaches Apple: the stub refuses any request it has no
 * answer for.
 */

const fixture = (name: string): JsonValue =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as JsonValue;

const appId = '1234567890';
const path = `/v1/apps/${appId}/customerReviews`;
const now = new Date('2026-11-12T10:00:00Z');
let publicKey: KeyObject;
let keys: AppStoreReviewsSecrets;

beforeAll(() => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  publicKey = pair.publicKey;
  keys = {
    issuerId: '57246542-96fe-1a63-e053-0824d011072a',
    keyId: 'TESTKEY123',
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
});

const firstPage = (body: JsonValue, status = 200): FixtureRoute => ({
  match: (url) =>
    url.origin === API_BASE && url.pathname === path && !url.searchParams.has('cursor'),
  status,
  body,
});

const secondPage = (body: JsonValue, status = 200): FixtureRoute => ({
  match: (url) =>
    url.origin === API_BASE &&
    url.pathname === path &&
    url.searchParams.get('cursor') === 'Mw.ODAwMDA',
  status,
  body,
});

function run(routes: FixtureRoute[], state: JsonValue | null = null, secrets = keys) {
  const stub = fixtureFetch(routes);
  const ctx = fixtureContext({ settings: { appId }, secrets, fetch: stub.fetch, state, now });
  if (!connector.poll) throw new Error('no poll');
  return { stub, result: connector.poll(ctx) };
}

const allReviews = [
  {
    source: 'appstore_review',
    externalId: '00000041-aaaa-4bbb-8ccc-000000000001',
    from: 'dana_r',
    text: 'Share sheet closes\n\nEvery time I rotate the phone the share sheet closes.\nPlease fix.',
    rating: 2,
    receivedAt: '2026-11-11T15:12:44.000Z',
  },
  {
    source: 'appstore_review',
    externalId: '00000041-aaaa-4bbb-8ccc-000000000002',
    from: 'Kenji',
    text: 'Love the offline mode.',
    rating: 5,
    receivedAt: '2026-11-11T04:03:10.000Z',
  },
  {
    source: 'appstore_review',
    externalId: '00000041-aaaa-4bbb-8ccc-000000000003',
    from: 'mira',
    text: 'Nice app',
    rating: 4,
    receivedAt: '2026-11-09T17:00:00.000Z',
  },
  {
    source: 'appstore_review',
    externalId: '00000041-aaaa-4bbb-8ccc-000000000004',
    from: 'anon-77',
    text: 'Crashes\n\nCrashes on launch since 2.1.',
    rating: 1,
    receivedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    source: 'appstore_review',
    externalId: '00000041-aaaa-4bbb-8ccc-000000000005',
    from: 'pat',
    text: 'Okay\n\nOkay.',
    rating: 3,
    receivedAt: '2026-10-30T12:00:00.000Z',
  },
];

describe('the app-store-reviews connector', () => {
  it('polls daily, has no webhook and no checks, and is not marked live', () => {
    expect(connector.name).toBe('app-store-reviews');
    expect(connector.poll).toBeTypeOf('function');
    expect(connector.webhook).toBeUndefined();
    expect(connector.checks).toBeUndefined();
    expect(connector.schedule).toBe('daily');
    expect(connector.live).toBe(false);
    expect(Object.keys(connector.secrets.shape)).toEqual(['issuerId', 'keyId', 'privateKey']);
    expect(connector.settings.safeParse({ appId }).success).toBe(true);
    expect(connector.settings.safeParse({ appId: '12/../34' }).success).toBe(false);
  });

  it('offers the text of its README, which says it has not met a live account', () => {
    const file = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toBe(file);
    expect(connector.readme).toBe(file);
    expect(file).toContain('It has not been run against a live account.');
  });
});

describe('a run', () => {
  it('reads the reviews of both pages as Inbox items, newest first', async () => {
    const { stub, result } = run([
      firstPage(fixture('reviews-page1.json')),
      secondPage(fixture('reviews-page2.json')),
    ]);
    const out = await result;
    expect(out.error).toBeUndefined();
    expect(out.inboxItems).toEqual(allReviews);
    for (const item of out.inboxItems ?? []) {
      expect(item).not.toHaveProperty('subject');
      expect(item).not.toHaveProperty('locale');
    }
    expect(out.state).toEqual({ newestCreated: '2026-11-11T15:12:44.000Z' });

    expect(stub.requests).toHaveLength(2);
    const url = new URL(stub.requests[0]!.url);
    expect(url.origin + url.pathname).toBe(
      'https://api.appstoreconnect.apple.com/v1/apps/1234567890/customerReviews',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      sort: '-createdDate',
      limit: '50',
      'fields[customerReviews]': 'rating,title,body,reviewerNickname,createdDate,territory',
    });
    for (const request of stub.requests) {
      const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
      const [head, body, signature] = token.split('.');
      expect(
        verify(
          'sha256',
          Buffer.from(`${head}.${body}`),
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          Buffer.from(signature ?? '', 'base64url'),
        ),
      ).toBe(true);
      const payload = JSON.parse(Buffer.from(body ?? '', 'base64url').toString()) as Record<
        string,
        unknown
      >;
      expect(payload.aud).toBe('appstoreconnect-v1');
      expect(Number(payload.exp) - Number(payload.iat)).toBe(TOKEN_SECONDS);
    }
  });

  it('stops at a review created at or before the cursor', async () => {
    const { stub, result } = run(
      [firstPage(fixture('reviews-page1.json')), secondPage(fixture('reviews-page2.json'))],
      { newestCreated: '2026-11-11T04:03:10.000Z' },
    );
    const out = await result;
    expect(out.inboxItems?.map((item) => item.externalId)).toEqual([
      '00000041-aaaa-4bbb-8ccc-000000000001',
    ]);
    expect(stub.requests).toHaveLength(1);
    expect(out.state).toEqual({ newestCreated: '2026-11-11T15:12:44.000Z' });
  });

  it('keeps the cursor when nothing is newer', async () => {
    const { result } = run([firstPage(fixture('reviews-page1.json'))], {
      newestCreated: '2026-11-11T15:12:44Z',
    });
    const out = await result;
    expect(out.inboxItems).toEqual([]);
    expect(out.state).toEqual({ newestCreated: '2026-11-11T15:12:44.000Z' });
  });

  it('follows a next link only on the API’s own host', async () => {
    const { stub, result } = run([
      firstPage(fixture('reviews-next-elsewhere.json')),
      { match: () => true, body: fixture('reviews-page2.json') },
    ]);
    const out = await result;
    expect(out.inboxItems).toHaveLength(3);
    expect(stub.requests).toHaveLength(1);
    expect(
      nextPage(appId, 'https://api.appstoreconnect.apple.com/v1/apps/999/customerReviews'),
    ).toBe(null);
    expect(nextPage(appId, 'http://api.appstoreconnect.apple.com' + path)).toBeNull();
    expect(nextPage(appId, 'https://api.appstoreconnect.apple.com.evil.example' + path)).toBeNull();
    expect(nextPage(appId, 'not a url')).toBeNull();
    expect(nextPage(appId, `${API_BASE}${path}?cursor=abc`)).toBe(`${API_BASE}${path}?cursor=abc`);
  });

  it('reads at most four pages', async () => {
    const endless = {
      data: [],
      links: { next: `${API_BASE}${path}?cursor=again` },
    };
    const { stub, result } = run([{ match: () => true, body: endless }]);
    await result;
    expect(stub.requests).toHaveLength(4);
  });
});

describe('failures', () => {
  it('stops on a refusal with the status and none of Apple’s words', async () => {
    const { result } = run([firstPage(fixture('error-401.json'), 401)]);
    const out = await result;
    expect(out.error).toEqual({ message: 'App Store Connect answered with HTTP 401.' });
    expect(out.inboxItems).toEqual([]);
    expect(out.state).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('credentials');
  });

  it('keeps the first page when the second fails, and does not move the cursor', async () => {
    const { result } = run(
      [
        firstPage(fixture('reviews-page1.json')),
        secondPage({ errors: [{ title: 'Server sad' }] }, 500),
      ],
      { newestCreated: '2026-10-01T00:00:00Z' },
    );
    const out = await result;
    expect(out.inboxItems).toHaveLength(3);
    expect(out.error).toEqual({ message: 'App Store Connect answered with HTTP 500.' });
    expect(out.state).toEqual({ newestCreated: '2026-10-01T00:00:00.000Z' });
  });

  it('refuses a key it cannot read with a sentence that holds nothing of the key', async () => {
    const secret = 'not-a-key-SECRETVALUE';
    expect(() => makeToken({ ...keys, privateKey: secret }, now)).toThrow(
      'The private key could not be read. Paste the whole text of the .p8 file.',
    );
    const { stub, result } = run([firstPage(fixture('reviews-page1.json'))], null, {
      ...keys,
      privateKey: secret,
    });
    const out = await result;
    expect(out.error).toEqual({
      message: 'The private key could not be read. Paste the whole text of the .p8 file.',
    });
    expect(stub.requests).toEqual([]);
  });

  it('turns a network failure into a fixed sentence', async () => {
    const { result } = run([]);
    expect((await result).error).toEqual({ message: 'App Store Connect could not be reached.' });
  });
});

describe('one review', () => {
  it('needs an id and a date, keeps a rating of 1 to 5 only, and says when it has no text', () => {
    expect(toItem({ attributes: { createdDate: '2026-11-01T00:00:00Z' } })).toBeNull();
    expect(toItem({ id: 'r1', attributes: { createdDate: 'soon' } })).toBeNull();
    expect(
      toItem({ id: 'r1', attributes: { createdDate: '2026-11-01T00:00:00Z', rating: 9 } }),
    ).toEqual({
      createdAt: '2026-11-01T00:00:00.000Z',
      item: {
        source: 'appstore_review',
        externalId: 'r1',
        text: '(No text)',
        receivedAt: '2026-11-01T00:00:00.000Z',
      },
    });
  });

  it('cuts long text', () => {
    const item = toItem({
      id: 'r2',
      attributes: { createdDate: '2026-11-01T00:00:00Z', body: 'x'.repeat(30_000) },
    });
    expect(item?.item.text).toHaveLength(20_000);
    expect(clean('a\u0000b', 10)).toBe('ab');
  });
});
