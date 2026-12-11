import { createHmac, timingSafeEqual } from 'node:crypto';

/*
 * Signatures over a raw body.
 *
 * - The outbound webhook signs the body of every request with HMAC-SHA256, using the
 *   install's signing secret, and sends the result in `X-Turnkeel-Signature` as
 *   `sha256=<hex>`. A receiver checks it, and `sentAt`, to tell a real send from a forged
 *   or replayed one. The rule is here, not in the publisher that sends, so the
 *   publisher and anyone who writes a receiver use the same code.
 * - A connector's `verify()` can use `verifySignature` for a vendor that signs the same way,
 *   over the request's `rawBody`, and `sameSecret` to compare a shared secret in constant
 *   time. `withinTolerance` refuses a request whose time is too far from now, so a
 *   request recorded once cannot be replayed later.
 */

/** The header the outbound webhook signs with. */
export const SIGNATURE_HEADER = 'X-Turnkeel-Signature';

/** `sha256=` and the HMAC-SHA256 of the raw body with the secret, in hex. */
export function signBody(secret: string, rawBody: string | Uint8Array): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

/** Whether `header` is the signature `signBody` makes for this body and secret, compared in constant time. */
export function verifySignature(
  secret: string,
  rawBody: string | Uint8Array,
  header: string | null | undefined,
): boolean {
  if (typeof header !== 'string' || header.length === 0) return false;
  return sameSecret(signBody(secret, rawBody), header.trim());
}

/** Whether two texts are equal, compared in constant time for texts of the same length. */
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Whether an address is `https` (the outbound webhook sends only to such an address). */
export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** How far from now the time a request carries may be, unless a connector says otherwise. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

/**
 * Whether the time a request carries, in its body or a header, is within `toleranceSeconds`
 * of `now`, before or after. It takes an ISO time, a `Date`, or a Unix time in seconds or
 * milliseconds, as a number or as text. Anything it cannot read is outside.
 */
export function withinTolerance(
  sentAt: string | number | Date | null | undefined,
  now: Date,
  toleranceSeconds: number = DEFAULT_TOLERANCE_SECONDS,
): boolean {
  const ms = timeOf(sentAt);
  if (ms === null || !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) return false;
  return Math.abs(now.getTime() - ms) <= toleranceSeconds * 1000;
}

/** A Unix time below this is in seconds: in milliseconds it would be in January 1970. */
const SECONDS_BELOW = 1e11;

function timeOf(value: string | number | Date | null | undefined): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < SECONDS_BELOW ? value * 1000 : value;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return timeOf(Number(text));
  if (text === '') return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}
