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
  makeToken,
  readme,
  stateWords,
  type AppStoreConnectSecrets,
} from './index.js';

/*
 * Every check runs against a stub of the App Store Connect API (`fixtureFetch`), with a
 * signing key made here. Nothing reaches Apple: the stub refuses any request it has no
 * answer for.
 */

const fixture = (name: string): JsonValue =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as JsonValue;

const appId = '1234567890';
const now = new Date('2026-11-12T10:00:00Z');
let publicKey: KeyObject;
let keys: AppStoreConnectSecrets;

beforeAll(() => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  publicKey = pair.publicKey;
  keys = {
    issuerId: '57246542-96fe-1a63-e053-0824d011072a',
    keyId: 'TESTKEY123',
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
});

function run(check: string, routes: FixtureRoute[], params: Record<string, string> = {}) {
  const stub = fixtureFetch(routes);
  const ctx = fixtureContext({ settings: { appId }, secrets: keys, fetch: stub.fetch, now });
  const fn = connector.checks?.[check];
  if (!fn) throw new Error(`no check ${check}`);
  return { stub, result: fn(ctx, params) };
}

const versions = (body: JsonValue, status = 200): FixtureRoute => ({
  match: (url) => url.origin === API_BASE && url.pathname === `/v1/apps/${appId}/appStoreVersions`,
  status,
  body,
});

const builds = (body: JsonValue, status = 200): FixtureRoute => ({
  match: (url) => url.origin === API_BASE && url.pathname === '/v1/builds',
  status,
  body,
});

function decodeToken(header: string | undefined) {
  expect(header).toMatch(/^Bearer /);
  const token = (header ?? '').slice('Bearer '.length);
  const [head, body, signature] = token.split('.');
  return {
    header: JSON.parse(Buffer.from(head ?? '', 'base64url').toString()) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(body ?? '', 'base64url').toString()) as Record<string, unknown>,
    verifies: verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature ?? '', 'base64url'),
    ),
  };
}

describe('the app-store-connect connector', () => {
  it('has the two checks, no poll and no webhook, and is not marked live', () => {
    expect(connector.name).toBe('app-store-connect');
    expect(Object.keys(connector.checks ?? {})).toEqual(['review-status', 'build-processed']);
    expect(connector.poll).toBeUndefined();
    expect(connector.webhook).toBeUndefined();
    expect(connector.schedule).toBe('hourly');
    expect(connector.live).toBe(false);
    expect(Object.keys(connector.secrets.shape)).toEqual(['issuerId', 'keyId', 'privateKey']);
    expect(connector.settings.safeParse({ appId: '1234567890' }).success).toBe(true);
    expect(connector.settings.safeParse({ appId: 'https://example.com' }).success).toBe(false);
  });

  it('offers the text of its README, which says it has not met a live account', () => {
    const file = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toBe(file);
    expect(connector.readme).toBe(file);
    expect(file).toContain('It has not been run against a live account.');
  });
});

describe('the token', () => {
  it('is ES256 with the key id, the issuer, a 20-minute life and Apple’s audience, and verifies', () => {
    const token = decodeToken(`Bearer ${makeToken(keys, now)}`);
    expect(token.header).toEqual({ alg: 'ES256', kid: 'TESTKEY123', typ: 'JWT' });
    const iat = Math.floor(now.getTime() / 1000);
    expect(token.payload).toEqual({
      iss: keys.issuerId,
      iat,
      exp: iat + TOKEN_SECONDS,
      aud: 'appstoreconnect-v1',
    });
    expect(TOKEN_SECONDS).toBe(1200);
    expect(token.verifies).toBe(true);
  });

  it('refuses a key it cannot read with a sentence that holds nothing of the key', async () => {
    const secret = 'not-a-key-SECRETVALUE';
    expect(() => makeToken({ ...keys, privateKey: secret }, now)).toThrow(
      'The private key could not be read. Paste the whole text of the .p8 file.',
    );
    const stub = fixtureFetch([versions(fixture('versions-ready.json'))]);
    const ctx = fixtureContext({
      settings: { appId },
      secrets: { ...keys, privateKey: secret },
      fetch: stub.fetch,
      now,
    });
    const error = await connector.checks?.['review-status']?.(ctx, {}).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('SECRETVALUE');
    expect(stub.requests).toEqual([]);
  });
});

describe('review-status', () => {
  it('passes on the newest version when it is Ready for distribution, and asks for iOS by default', async () => {
    const { stub, result } = run('review-status', [versions(fixture('versions-ready.json'))]);
    expect(await result).toEqual({
      result: 'pass',
      evidence: {
        text: 'Version 2.1 for iOS is Ready for distribution.',
        url: `https://appstoreconnect.apple.com/apps/${appId}/distribution`,
      },
    });
    expect(stub.requests).toHaveLength(1);
    const request = stub.requests[0]!;
    const url = new URL(request.url);
    expect(url.origin).toBe('https://api.appstoreconnect.apple.com');
    expect(url.pathname).toBe('/v1/apps/1234567890/appStoreVersions');
    expect(url.searchParams.get('filter[platform]')).toBe('IOS');
    expect(url.searchParams.has('filter[versionString]')).toBe(false);
    const token = decodeToken(request.headers.authorization);
    expect(token.verifies).toBe(true);
    expect(token.payload.aud).toBe('appstoreconnect-v1');
    expect(Number(token.payload.exp) - Number(token.payload.iat)).toBe(1200);
  });

  it('fails while the version waits for review, and names the version and platform asked for', async () => {
    const { stub, result } = run('review-status', [versions(fixture('versions-waiting.json'))], {
      platform: 'ios',
      version: '2.1',
    });
    expect(await result).toMatchObject({
      result: 'fail',
      evidence: { text: 'Version 2.1 for iOS is Waiting for review.' },
    });
    const url = new URL(stub.requests[0]!.url);
    expect(url.searchParams.get('filter[versionString]')).toBe('2.1');
  });

  it('reads appStoreState when appVersionState is missing, and maps macos to MAC_OS', async () => {
    const { stub, result } = run(
      'review-status',
      [versions(fixture('versions-older-field.json'))],
      { platform: 'macos' },
    );
    expect(await result).toMatchObject({
      result: 'pass',
      evidence: { text: 'Version 1.4 for macOS is Ready for sale.' },
    });
    expect(new URL(stub.requests[0]!.url).searchParams.get('filter[platform]')).toBe('MAC_OS');
  });

  it('fails when App Store Connect lists no version', async () => {
    const { result } = run('review-status', [versions(fixture('versions-empty.json'))]);
    expect(await result).toMatchObject({
      result: 'fail',
      evidence: { text: 'App Store Connect lists no version for iOS.' },
    });
  });

  it('stops on a refusal with the status and none of Apple’s words', async () => {
    const { result } = run('review-status', [versions(fixture('error-401.json'), 401)]);
    const error = await result.catch((e: Error) => e);
    expect((error as Error).message).toBe('App Store Connect answered with HTTP 401.');
    expect((error as Error).message).not.toContain('credentials');
  });

  it('refuses a platform it does not know and asks for nothing', async () => {
    const { stub, result } = run('review-status', [], { platform: 'android' });
    await expect(result).rejects.toThrow(
      'The platform param is one of ios, macos, tvos, visionos.',
    );
    expect(stub.requests).toEqual([]);
  });

  it('refuses a name an object has from its prototype, such as toString or constructor', async () => {
    for (const platform of ['toString', 'constructor', '__proto__']) {
      const { stub, result } = run('review-status', [], { platform });
      await expect(result).rejects.toThrow('The platform param is one of');
      expect(stub.requests).toEqual([]);
    }
  });
});

describe('build-processed', () => {
  it('passes when the newest build is valid', async () => {
    const { stub, result } = run('build-processed', [builds(fixture('builds-valid.json'))]);
    expect(await result).toEqual({
      result: 'pass',
      evidence: {
        text: 'Build 46 is Valid.',
        url: `https://appstoreconnect.apple.com/apps/${appId}/testflight`,
      },
    });
    const url = new URL(stub.requests[0]!.url);
    expect(url.origin + url.pathname).toBe('https://api.appstoreconnect.apple.com/v1/builds');
    expect(url.searchParams.get('filter[app]')).toBe(appId);
    expect(url.searchParams.get('sort')).toBe('-uploadedDate');
    expect(url.searchParams.get('limit')).toBe('1');
    expect(decodeToken(stub.requests[0]!.headers.authorization).verifies).toBe(true);
  });

  it('fails while a build is processing, and filters by the build named', async () => {
    const { stub, result } = run('build-processed', [builds(fixture('builds-processing.json'))], {
      build: '47',
    });
    expect(await result).toMatchObject({
      result: 'fail',
      evidence: { text: 'Build 47 is Processing.' },
    });
    expect(new URL(stub.requests[0]!.url).searchParams.get('filter[version]')).toBe('47');
  });

  it('fails when there is no build', async () => {
    const { result } = run('build-processed', [builds({ data: [] })]);
    expect(await result).toMatchObject({
      result: 'fail',
      evidence: { text: 'App Store Connect lists no build.' },
    });
  });
});

describe('where requests go', () => {
  it('sends every request to api.appstoreconnect.apple.com and nowhere else', async () => {
    const all = fixtureFetch([
      versions(fixture('versions-ready.json')),
      builds(fixture('builds-valid.json')),
    ]);
    const ctx = fixtureContext({ settings: { appId }, secrets: keys, fetch: all.fetch, now });
    await connector.checks?.['review-status']?.(ctx, { platform: 'tvos' });
    await connector.checks?.['build-processed']?.(ctx, {});
    expect(all.requests.length).toBe(2);
    for (const request of all.requests) {
      expect(new URL(request.url).host).toBe('api.appstoreconnect.apple.com');
    }
  });

  it('words a state', () => {
    expect(stateWords('READY_FOR_DISTRIBUTION')).toBe('Ready for distribution');
    expect(stateWords('VALID')).toBe('Valid');
    expect(stateWords('PENDING_DEVELOPER_RELEASE')).toBe('Pending developer release');
  });
});
