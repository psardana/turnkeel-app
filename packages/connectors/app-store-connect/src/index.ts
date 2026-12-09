import { createPrivateKey, sign } from 'node:crypto';
import { defineConnector, type CheckResult, type ConnectorContext } from '@turnkeel/connector-sdk';
import { z } from 'zod';
import { readme } from './readme.js';

/*
 * The `app-store-connect` connector: review status and build state, for gate
 * checks such as `check: app-store-connect.review-status`. It has checks and no poll; the
 * checks run on the install's schedule and when someone presses Run now.
 *
 * - Every request goes to Apple's API at a fixed address, never one an install names, so
 *   a stored key cannot be sent anywhere else.
 * - It signs a short-lived token (ES256) with the API key's private key, with node:crypto.
 * - A refusal or a failure is a fixed sentence that names the HTTP status at most, never
 *   the vendor's words and never anything of the key.
 *
 * Not run against a live account: every test runs against a stub (README.md).
 */

/** Where App Store Connect's API answers. Fixed: no setting can change it. */
export const API_BASE = 'https://api.appstoreconnect.apple.com';

/** How long a token lives, in seconds. Apple takes tokens of up to 20 minutes. */
export const TOKEN_SECONDS = 1200;

const settings = z.object({ appId: z.string().regex(/^\d{1,20}$/) });
const secrets = z.object({
  issuerId: z.string().min(1),
  keyId: z.string().min(1),
  privateKey: z.string().min(1),
});

export type AppStoreConnectSettings = z.infer<typeof settings>;
export type AppStoreConnectSecrets = z.infer<typeof secrets>;
type Context = ConnectorContext<AppStoreConnectSettings, AppStoreConnectSecrets>;

/** The platforms a gate's `platform` param takes, with the name the API gives each. */
export const platforms = {
  ios: { api: 'IOS', words: 'iOS' },
  macos: { api: 'MAC_OS', words: 'macOS' },
  tvos: { api: 'TV_OS', words: 'tvOS' },
  visionos: { api: 'VISION_OS', words: 'visionOS' },
} as const;

/** The states of a version that count as through review. */
export const readyStates = ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'] as const;

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/**
 * A token for the API: ES256, with the key id in its header and the issuer, the time and
 * the audience Apple names in its payload. A key that cannot be read is a fixed sentence.
 */
export function makeToken(keys: AppStoreConnectSecrets, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: keys.keyId, typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({
      iss: keys.issuerId,
      iat,
      exp: iat + TOKEN_SECONDS,
      aud: 'appstoreconnect-v1',
    }),
  );
  const data = `${header}.${payload}`;
  let signature: Buffer;
  try {
    const key = createPrivateKey(keys.privateKey);
    signature = sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
  } catch {
    throw new Error('The private key could not be read. Paste the whole text of the .p8 file.');
  }
  return `${data}.${base64url(signature)}`;
}

interface ApiList {
  data?: { id?: string; attributes?: Record<string, unknown> }[];
}

/** A GET of the API with a new token. Anything but a 2xx is a sentence with the status alone. */
async function get(ctx: Context, path: string, query: Record<string, string>): Promise<ApiList> {
  const url = new URL(path, API_BASE);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const token = makeToken(ctx.secrets, ctx.now());
  const response = await ctx.fetch(url.toString(), {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`App Store Connect answered with HTTP ${response.status}.`);
  }
  try {
    return (await response.json()) as ApiList;
  } catch {
    throw new Error('App Store Connect answered with something that is not JSON.');
  }
}

/** `READY_FOR_DISTRIBUTION` as "Ready for distribution". */
export function stateWords(state: string): string {
  const words = state.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function platformOf(params: Readonly<Record<string, string>>) {
  const name = (params.platform ?? 'ios').toLowerCase();
  // Own keys only: `toString` or `constructor` is no platform.
  const platform = Object.hasOwn(platforms, name)
    ? platforms[name as keyof typeof platforms]
    : undefined;
  if (!platform) {
    throw new Error(`The platform param is one of ${Object.keys(platforms).join(', ')}.`);
  }
  return platform;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * `review-status`: the review state of the app's newest version for a platform, or of the
 * version the `version` param names. Passes when it is Ready for distribution.
 */
async function reviewStatus(
  ctx: Context,
  params: Readonly<Record<string, string>>,
): Promise<CheckResult> {
  const platform = platformOf(params);
  const query: Record<string, string> = { 'filter[platform]': platform.api, limit: '200' };
  if (params.version) query['filter[versionString]'] = params.version;
  const answer = await get(ctx, `/v1/apps/${ctx.settings.appId}/appStoreVersions`, query);
  const url = `https://appstoreconnect.apple.com/apps/${ctx.settings.appId}/distribution`;
  const newest = (answer.data ?? [])
    .map((entry) => entry.attributes ?? {})
    .sort((a, b) => (text(b.createdDate) ?? '').localeCompare(text(a.createdDate) ?? ''))[0];
  if (!newest) {
    return {
      result: 'fail',
      evidence: {
        text: params.version
          ? `App Store Connect lists no version ${params.version} for ${platform.words}.`
          : `App Store Connect lists no version for ${platform.words}.`,
        url,
      },
    };
  }
  const state = text(newest.appVersionState) ?? text(newest.appStoreState) ?? 'UNKNOWN';
  const version = text(newest.versionString) ?? '';
  const passed = (readyStates as readonly string[]).includes(state);
  return {
    result: passed ? 'pass' : 'fail',
    evidence: {
      text: `Version ${version} for ${platform.words} is ${stateWords(state)}.`,
      url,
    },
  };
}

/**
 * `build-processed`: the processing state of the newest build the app uploaded, or of the
 * build the `build` param names. Passes when it is valid.
 */
async function buildProcessed(
  ctx: Context,
  params: Readonly<Record<string, string>>,
): Promise<CheckResult> {
  const query: Record<string, string> = {
    'filter[app]': ctx.settings.appId,
    sort: '-uploadedDate',
    limit: '1',
  };
  if (params.build) query['filter[version]'] = params.build;
  const answer = await get(ctx, '/v1/builds', query);
  const url = `https://appstoreconnect.apple.com/apps/${ctx.settings.appId}/testflight`;
  const newest = answer.data?.[0]?.attributes;
  if (!newest) {
    return {
      result: 'fail',
      evidence: {
        text: params.build
          ? `App Store Connect lists no build ${params.build}.`
          : 'App Store Connect lists no build.',
        url,
      },
    };
  }
  const state = text(newest.processingState) ?? 'UNKNOWN';
  const build = text(newest.version) ?? '';
  return {
    result: state === 'VALID' ? 'pass' : 'fail',
    evidence: { text: `Build ${build} is ${stateWords(state)}.`, url },
  };
}

export default defineConnector({
  name: 'app-store-connect',
  title: 'App Store Connect',
  description: 'Reads the review status of a version and the state of a build, for gate checks.',
  settings,
  secrets,
  fields: {
    appId: {
      label: 'App ID',
      help: 'The Apple ID of the app: the number App Store Connect shows under App Information.',
    },
    issuerId: {
      label: 'Issuer ID',
      help: 'Shown above the list of API keys in App Store Connect.',
    },
    keyId: { label: 'Key ID', help: 'The id of the API key.' },
    privateKey: {
      label: 'Private key',
      help: 'The whole text of the .p8 file, from BEGIN to END.',
      multiline: true,
    },
  },
  schedule: 'hourly',
  live: false,
  readme,
  checks: {
    'review-status': reviewStatus,
    'build-processed': buildProcessed,
  },
});

export { readme };
