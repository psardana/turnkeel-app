import { createPrivateKey, sign } from 'node:crypto';
import {
  defineConnector,
  type ConnectorContext,
  type InboxItemOut,
  type JsonValue,
  type RunResult,
} from '@turnkeel/connector-sdk';
import { z } from 'zod';
import { readme } from './readme.js';

/*
 * The `app-store-reviews` connector: the customer reviews of one app on the App
 * Store, as items of the Inbox. It polls daily unless the install says otherwise.
 *
 * - Every request goes to Apple's API at a fixed address, never one an install names, and
 *   a `next` link is followed only when it points there too.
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

/** Reviews asked for on one page, and pages read on one run. */
export const PAGE_SIZE = 50;
export const MAX_PAGES = 4;

/** The longest text and reviewer name kept. */
export const TEXT_MAX = 20_000;
export const FROM_MAX = 300;

const settings = z.object({
  appId: z
    .string()
    .trim()
    .regex(/^\d{1,20}$/),
});
const secrets = z.object({
  issuerId: z.string().trim().min(1),
  keyId: z.string().trim().min(1),
  privateKey: z.string().min(1),
});

export type AppStoreReviewsSettings = z.infer<typeof settings>;
export type AppStoreReviewsSecrets = z.infer<typeof secrets>;
type Context = ConnectorContext<AppStoreReviewsSettings, AppStoreReviewsSecrets>;

/** A failure the run reports with its own fixed sentence. */
class ReviewsError extends Error {}

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/**
 * A token for the API: ES256, with the key id in its header and the issuer, the time and
 * the audience Apple names in its payload. A key that cannot be read is a fixed sentence.
 * The same token as the `app-store-connect` connector makes; a connector imports only the
 * SDK, so the function is repeated here.
 */
export function makeToken(keys: AppStoreReviewsSecrets, now: Date): string {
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
    throw new ReviewsError(
      'The private key could not be read. Paste the whole text of the .p8 file.',
    );
  }
  return `${data}.${base64url(signature)}`;
}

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

/** The run's cursor: the `createdDate` of the newest review read, as ISO. */
export function readCursor(state: JsonValue | null): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const value = (state as Record<string, JsonValue>).newestCreated;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** The first page's address. */
export function firstPage(appId: string): string {
  const url = new URL(`/v1/apps/${appId}/customerReviews`, API_BASE);
  url.searchParams.set('sort', '-createdDate');
  url.searchParams.set('limit', String(PAGE_SIZE));
  url.searchParams.set(
    'fields[customerReviews]',
    'rating,title,body,reviewerNickname,createdDate,territory',
  );
  return url.toString();
}

/** A `links.next` the run follows: on the API's own host and the same path, else null. */
export function nextPage(appId: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== API_BASE) return null;
  if (url.pathname !== `/v1/apps/${appId}/customerReviews`) return null;
  if (url.username || url.password) return null;
  return url.toString();
}

interface Page {
  data?: unknown;
  links?: { next?: unknown };
}

/** A GET of one page with a new token. Anything but a 2xx is a sentence with the status alone. */
async function get(ctx: Context, url: string): Promise<Page> {
  const token = makeToken(ctx.secrets, ctx.now());
  let response: Response;
  try {
    response = await ctx.fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
  } catch {
    throw new ReviewsError('App Store Connect could not be reached.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ReviewsError(`App Store Connect answered with HTTP ${response.status}.`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ReviewsError('App Store Connect answered with something that is not JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ReviewsError('App Store Connect answered with something that is not a list.');
  }
  return body;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** One review as an Inbox item, with its time; null when it lacks an id or a date. */
export function toItem(value: unknown): { item: InboxItemOut; createdAt: string } | null {
  const review = record(value);
  const id = text(review.id).trim();
  if (!id || id.length > 200 || !/^[\x21-\x7e]+$/.test(id)) return null;
  const attributes = record(review.attributes);
  const created = Date.parse(text(attributes.createdDate));
  if (Number.isNaN(created)) return null;
  const createdAt = new Date(created).toISOString();

  const title = clean(text(attributes.title), TEXT_MAX);
  const body = clean(text(attributes.body), TEXT_MAX);
  const words = title && body ? `${title}\n\n${body}` : title || body;
  const from = clean(text(attributes.reviewerNickname), FROM_MAX);
  const rating = attributes.rating;
  return {
    createdAt,
    item: {
      source: 'appstore_review',
      externalId: id,
      ...(from ? { from } : {}),
      text: clean(words, TEXT_MAX) || '(No text)',
      ...(typeof rating === 'number' && Number.isInteger(rating) && rating >= 1 && rating <= 5
        ? { rating }
        : {}),
      receivedAt: createdAt,
    },
  };
}

async function poll(ctx: Context): Promise<RunResult> {
  const appId = ctx.settings.appId;
  const cursor = readCursor(ctx.state);
  const items: InboxItemOut[] = [];
  const seen = new Set<string>();
  let newest: string | null = null;
  let error: string | null = null;
  let url: string | null = firstPage(appId);

  for (let page = 1; url && page <= MAX_PAGES; page += 1) {
    let answer: Page;
    try {
      answer = await get(ctx, url);
    } catch (thrown) {
      error =
        thrown instanceof ReviewsError ? thrown.message : 'App Store Connect could not be read.';
      break;
    }
    const data: unknown[] = Array.isArray(answer.data) ? answer.data : [];
    let reachedCursor = false;
    for (const entry of data) {
      const review = toItem(entry);
      if (!review) continue;
      if (cursor && review.createdAt <= cursor) {
        reachedCursor = true;
        break;
      }
      if (seen.has(review.item.externalId)) continue;
      seen.add(review.item.externalId);
      items.push(review.item);
      if (!newest || review.createdAt > newest) newest = review.createdAt;
    }
    url = reachedCursor ? null : nextPage(appId, answer.links?.next);
  }

  // After a failed page the pages before it are kept, and the cursor stays where it was,
  // so the next run reads the reviews that page held.
  const through = error ? cursor : newest && (!cursor || newest > cursor) ? newest : cursor;
  return {
    inboxItems: items,
    ...(through ? { state: { newestCreated: through } } : {}),
    ...(error ? { error: { message: error } } : {}),
  };
}

export default defineConnector({
  name: 'app-store-reviews',
  title: 'App Store reviews',
  description: 'Reads the customer reviews of one app on the App Store, for the Inbox.',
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
  schedule: 'daily',
  live: false,
  readme,
  poll,
});

export { readme };
