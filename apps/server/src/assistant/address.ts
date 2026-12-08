import { Resolver as DnsResolver } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, isIPv4, type LookupFunction } from 'node:net';
import type { HostKind } from '@turnkeel/protocol';
import { DNS_TIMEOUT_MS, DNS_TRIES } from './limits.js';

/*
 * Where a base URL may point, and every connection to a model host. Nothing else in the server opens a connection to one.
 *
 * - Three kinds of address: `local` (loopback and private ranges), `never` (link-local,
 *   unspecified, multicast, broadcast, and every other range of IANA's special-purpose
 *   registries that is not local), and `public`. An address the check cannot place is
 *   `never`.
 * - The check looks at the address a connection is made to, whatever the spelling:
 *   WHATWG URL parsing already turns `http://2130706433` and `http://0x7f.1` into
 *   `127.0.0.1`, and an IPv4-mapped or NAT64 address is judged by the IPv4 address it
 *   carries.
 * - A connection resolves the name, checks every address it got, and connects to the
 *   addresses it checked (the `lookup` of the socket returns them), never to the name a
 *   second time. `localhost` and `*.localhost` are connected to at a loopback address or
 *   not at all. The certificate of an `https` host is checked against its name. No
 *   redirect is followed (Node's `http` follows none), and no proxy is used: the request
 *   is made with Node's own `http` and `https` and a fresh agent, which read no proxy
 *   from the environment.
 *
 * The registries were read when this was built: IANA IPv4 and IPv6 Special-Purpose
 * Address Registries, and the IPv4 and IPv6 multicast address spaces.
 */

export type AddressClass = 'local' | 'never' | 'public';

/** Who set the base URL, which decides whether a local address is allowed (the table of 5.15). */
export interface Allowance {
  /** True for local mode's settings page and for the environment; false for a workspace on a server with sign-in. */
  readonly localAllowed: boolean;
  /**
   * True for a workspace's own base URL on a server with open sign-up, where anyone can
   * make a workspace: the base URL is then `https` on port 443 to a host name, never an
   * address written as numbers.
   */
  readonly namedHttpsOnly?: boolean;
}

/** `https`, port 443, and a host name rather than an address. */
function namedHttps(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    (url.port === '' || url.port === '443') &&
    isIP(bareHostname(url)) === 0
  );
}

interface Range {
  readonly base: bigint;
  readonly bits: number;
  readonly width: 32 | 128;
}

function ipv4ToBigInt(address: string): bigint {
  return address.split('.').reduce((value, part) => (value << 8n) | BigInt(Number(part)), 0n);
}

/** An IPv6 address as a 128-bit number. `address` is valid (`isIP` said 6). */
function ipv6ToBigInt(address: string): bigint {
  let text = address.toLowerCase();
  // A zone (`fe80::1%en0`) is not part of the address.
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  // An IPv4 tail, as in `::ffff:127.0.0.1`.
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = ipv4ToBigInt(tail);
    text = `${text.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const [head, rest] = text.split('::') as [string, string | undefined];
  const left = head === '' ? [] : head.split(':');
  const right = rest === undefined || rest === '' ? [] : rest.split(':');
  const fill = rest === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0');
  return [...left, ...fill, ...right].reduce(
    (value, group) => (value << 16n) | BigInt(parseInt(group, 16)),
    0n,
  );
}

function v4(cidr: string): Range {
  const [address, bits] = cidr.split('/') as [string, string];
  return { base: ipv4ToBigInt(address), bits: Number(bits), width: 32 };
}

function v6(cidr: string): Range {
  const [address, bits] = cidr.split('/') as [string, string];
  return { base: ipv6ToBigInt(address), bits: Number(bits), width: 128 };
}

function inRange(value: bigint, range: Range): boolean {
  const shift = BigInt(range.width - range.bits);
  return value >> shift === range.base >> shift;
}

/**
 * Where cloud metadata services answer, in one place. They hand out the credentials
 * of the machine they serve, so they are never connected to, whoever set the base URL.
 * Some lie in a range that is never connected to anyway; the others lie in a local range
 * and would be taken as local without this list.
 * - `169.254.169.254`: AWS, Google Cloud, Azure, Oracle Cloud, DigitalOcean and others.
 * - `169.254.170.2`: the task metadata of AWS ECS.
 * - `100.100.100.200`: Alibaba Cloud, inside 100.64.0.0/10.
 * - `fd00:ec2::/32`: AWS's instance metadata over IPv6 (`fd00:ec2::254`), inside fc00::/7.
 * - `fd20:ce::254`: Google Cloud's metadata server over IPv6, inside fc00::/7.
 */
export const metadataRanges = [
  '169.254.169.254/32',
  '169.254.170.2/32',
  '100.100.100.200/32',
  'fd00:ec2::/32',
  'fd20:ce::254/128',
] as const;
const v4Metadata = metadataRanges.filter((range) => !range.includes(':')).map((range) => v4(range));
const v6Metadata = metadataRanges.filter((range) => range.includes(':')).map((range) => v6(range));

const v4Loopback = v4('127.0.0.0/8');
const v4Local = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map(v4);
/** IPv4 ranges of the special-purpose registry that are not local, multicast and broadcast. */
const v4Never = [
  '0.0.0.0/8',
  '169.254.0.0/16',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
].map(v4);

const v6Loopback = v6('::1/128');
const v6Local = [v6('fc00::/7')];
/** Judged by the IPv4 address they carry: IPv4-mapped and the well-known NAT64 prefix. */
const v6Mapped = v6('::ffff:0:0/96');
const v6Nat64 = v6('64:ff9b::/96');
/** Global unicast. Anything outside it that is not local is `never`. */
const v6Global = v6('2000::/3');
/** IPv6 ranges of the special-purpose registry inside global unicast (Teredo and 6to4 among them). */
const v6Never = ['2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20'].map(
  v6,
);

export interface AddressInfo {
  readonly kind: AddressClass;
  readonly loopback: boolean;
}

/** The kind of an IP address. Anything that is not an address is `never`. */
export function classifyAddress(address: string): AddressInfo {
  const family = isIP(address.includes('%') ? address.slice(0, address.indexOf('%')) : address);
  if (family === 4) {
    const value = ipv4ToBigInt(address);
    if (v4Metadata.some((range) => inRange(value, range)))
      return { kind: 'never', loopback: false };
    if (inRange(value, v4Loopback)) return { kind: 'local', loopback: true };
    if (v4Local.some((range) => inRange(value, range))) return { kind: 'local', loopback: false };
    if (value === 0xffffffffn || v4Never.some((range) => inRange(value, range))) {
      return { kind: 'never', loopback: false };
    }
    return { kind: 'public', loopback: false };
  }
  if (family === 6) {
    const value = ipv6ToBigInt(address);
    if (value === v6Loopback.base) return { kind: 'local', loopback: true };
    if (v6Metadata.some((range) => inRange(value, range)))
      return { kind: 'never', loopback: false };
    const carriesV4 = inRange(value, v6Mapped) || inRange(value, v6Nat64);
    if (carriesV4) {
      const carried = Number(value & 0xffffffffn);
      const inner = classifyAddress(
        [carried >>> 24, (carried >>> 16) & 255, (carried >>> 8) & 255, carried & 255].join('.'),
      );
      // An IPv4-mapped address is the IPv4 address itself. A NAT64 address goes out
      // through a translator, so a loopback or private address it carries is not this
      // machine or this network: it is never connected to.
      if (inRange(value, v6Nat64) && inner.kind !== 'public')
        return { kind: 'never', loopback: false };
      return inner;
    }
    if (v6Local.some((range) => inRange(value, range))) return { kind: 'local', loopback: false };
    if (!inRange(value, v6Global) || v6Never.some((range) => inRange(value, range))) {
      return { kind: 'never', loopback: false };
    }
    return { kind: 'public', loopback: false };
  }
  return { kind: 'never', loopback: false };
}

/** True for `localhost` and a name under `.localhost`, which are connected to at loopback only. */
export function isLocalhostName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, '');
  return name === 'localhost' || name.endsWith('.localhost');
}

/** The host of a URL without the brackets of an IPv6 address. */
function bareHostname(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, '$1');
}

/**
 * A base URL's host: the host name in lower case, with its port
 * when the URL names one.
 */
export function hostOf(baseUrl: string): string {
  return new URL(baseUrl).host.toLowerCase();
}

/**
 * What the base URL is, read from its text with no name looked up (`hostKind`):
 * `this_machine` for a loopback address or `localhost`, `private` for another local
 * address written as numbers, `other` for everything else, a name included.
 */
export function hostKindOf(baseUrl: string): HostKind {
  const url = new URL(baseUrl);
  const hostname = bareHostname(url);
  if (isLocalhostName(hostname)) return 'this_machine';
  if (isIP(hostname) === 0) return 'other';
  const info = classifyAddress(hostname);
  if (info.loopback) return 'this_machine';
  return info.kind === 'local' ? 'private' : 'other';
}

/**
 * The base URL as it is kept: trimmed, without a slash at the end. Null when the text is
 * no URL at all.
 */
export function normaliseBaseUrl(text: string): string | null {
  const trimmed = text.trim().replace(/\/+$/, '');
  try {
    new URL(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * The check at a save, and at the start for the environment: what the text alone
 * shows to be against the table of 5.15. It looks no name up. A name that is neither
 * `localhost` nor an address passes here when its scheme is allowed, and is checked again
 * when a connection is made.
 */
export function baseUrlTextAllowed(text: string, allowance: Allowance): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  // No user name, no password, no query and no fragment, not even an empty one.
  if (url.username !== '' || url.password !== '' || /[?#]/.test(text)) return false;
  const hostname = bareHostname(url);
  if (hostname === '') return false;
  if (allowance.namedHttpsOnly && !namedHttps(url)) return false;
  const https = url.protocol === 'https:';
  if (isLocalhostName(hostname)) return allowance.localAllowed;
  if (isIP(hostname) !== 0) {
    const { kind } = classifyAddress(hostname);
    if (kind === 'never') return false;
    if (kind === 'local') return allowance.localAllowed;
    return https;
  }
  // A name: `http` is only for a local address, which needs the allowance.
  return https || allowance.localAllowed;
}

/**
 * Resolves a name to every address it has, and stops when `signal` is aborted. Tests pass
 * their own.
 */
export type Resolver = (
  hostname: string,
  signal: AbortSignal,
) => Promise<{ address: string; family: number }[]>;

/** Rejects when `signal` is aborted, so a lookup never outlives its request. */
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(new LookupFailedError('aborted'));
    else
      signal.addEventListener('abort', () => reject(new LookupFailedError('aborted')), {
        once: true,
      });
  });
}

/**
 * The resolver of the running server: Node's c-ares resolver, which asks the DNS
 * servers on the event loop with a timeout and a number of tries, and can be cancelled.
 * `dns.lookup` is not used: it runs `getaddrinfo` on libuv's shared thread pool, where a
 * lookup that hangs holds a thread and cannot be stopped. So `/etc/hosts` is not read.
 * `localhost` and a name under `.localhost` are the loopback addresses and ask no server
 * (RFC 6761).
 */
export function createSystemResolver(
  options: { timeoutMs?: number; tries?: number; servers?: string[] } = {},
): Resolver {
  return async (hostname, signal) => {
    if (isLocalhostName(hostname)) {
      return [
        { address: '127.0.0.1', family: 4 },
        { address: '::1', family: 6 },
      ];
    }
    const resolver = new DnsResolver({
      timeout: options.timeoutMs ?? DNS_TIMEOUT_MS,
      tries: options.tries ?? DNS_TRIES,
    });
    if (options.servers) resolver.setServers(options.servers);
    const cancel = () => resolver.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const [v4, v6] = await Promise.race([
        Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]),
        untilAborted(signal),
      ]);
      const found = [
        ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
        ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
      ];
      if (found.length === 0) throw new LookupFailedError('no address');
      return found;
    } finally {
      signal.removeEventListener('abort', cancel);
      resolver.cancel();
    }
  };
}

export const systemResolver: Resolver = createSystemResolver();

/** Why a connection was not made. The answer never says that the address was the reason. */
export class AddressRefusedError extends Error {
  override readonly name = 'AddressRefusedError';
}

/** A name that gave no address in time, or a lookup that its request stopped. Not a refusal of R68. */
export class LookupFailedError extends Error {
  override readonly name = 'LookupFailedError';
}

/**
 * The addresses a connection to `url` may be made to, every one of them checked.
 * Throws `AddressRefusedError` when the table refuses any address the name gave, so a
 * name that gives a public address first and a local one next is refused.
 */
export async function checkedAddresses(
  url: URL,
  allowance: Allowance,
  resolve: Resolver,
  signal: AbortSignal,
): Promise<{ address: string; family: 4 | 6 }[]> {
  const hostname = bareHostname(url);
  const https = url.protocol === 'https:';
  if (!https && url.protocol !== 'http:') throw new AddressRefusedError('scheme');
  if (allowance.namedHttpsOnly && !namedHttps(url)) throw new AddressRefusedError('open sign-up');
  const literal = isIP(hostname) !== 0;
  // The lookup is raced against the request, so a resolver that never answers cannot
  // hold a call past its limits.
  const found = literal
    ? [{ address: hostname, family: isIP(hostname) }]
    : await Promise.race([resolve(hostname, signal), untilAborted(signal)]).catch(() => {
        throw new LookupFailedError('lookup');
      });
  if (found.length === 0) throw new LookupFailedError('no address');
  const localhost = isLocalhostName(hostname);
  const checked: { address: string; family: 4 | 6 }[] = [];
  for (const entry of found) {
    const info = classifyAddress(entry.address);
    if (localhost && !info.loopback) throw new AddressRefusedError('localhost');
    if (info.kind === 'never') throw new AddressRefusedError('never');
    if (info.kind === 'local' && !allowance.localAllowed) throw new AddressRefusedError('local');
    if (info.kind === 'public' && !https) throw new AddressRefusedError('http');
    checked.push({ address: entry.address, family: isIPv4(entry.address) ? 4 : 6 });
  }
  // IPv4 first: a model server on the same machine often listens on 127.0.0.1 alone.
  return checked.sort((a, b) => a.family - b.family);
}

/** One answer of a model host, read as a stream. */
export interface HostResponse {
  readonly status: number;
  /** The answer's headers, with their names in lower case. */
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: AsyncIterable<Buffer>;
  /** Ends the answer early; the connection is closed. */
  close(): void;
}

export interface HostRequest {
  readonly url: URL;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

/** Makes requests to model hosts, through the check above. */
export interface HostClient {
  request(request: HostRequest): Promise<HostResponse>;
}

/**
 * The one way the server reaches a model host. Each request resolves and checks the
 * address first, then connects to a checked address with the original name kept for the
 * `Host` header and for the certificate, with no agent that could keep or proxy a
 * connection, and follows no redirect.
 */
export function createHostClient(options: {
  allowance: Allowance;
  resolve?: Resolver;
}): HostClient {
  const resolve = options.resolve ?? systemResolver;
  return {
    async request(request) {
      const addresses = await checkedAddresses(
        request.url,
        options.allowance,
        resolve,
        request.signal,
      );
      const lookup: LookupFunction = (_hostname, lookupOptions, callback) => {
        if (lookupOptions.all) {
          callback(null, addresses);
          return;
        }
        const first = addresses[0]!;
        callback(null, first.address, first.family);
      };
      const secure = request.url.protocol === 'https:';
      const hostname = bareHostname(request.url);
      const transport = secure ? https : http;
      return new Promise<HostResponse>((resolvePromise, reject) => {
        const outgoing = transport.request(
          {
            protocol: request.url.protocol,
            hostname,
            port: request.url.port === '' ? (secure ? 443 : 80) : Number(request.url.port),
            path: `${request.url.pathname}${request.url.search}`,
            method: request.method,
            headers: {
              ...request.headers,
              ...(request.body === undefined
                ? {}
                : { 'content-length': String(Buffer.byteLength(request.body)) }),
            },
            lookup,
            agent: false,
            signal: request.signal,
            // The certificate is checked against the name, and nothing turns that off.
            ...(secure
              ? {
                  rejectUnauthorized: true,
                  ...(isIP(hostname) === 0 ? { servername: hostname } : {}),
                }
              : {}),
          },
          (incoming: IncomingMessage) => {
            resolvePromise({
              status: incoming.statusCode ?? 0,
              headers: incoming.headers,
              body: incoming,
              close: () => {
                incoming.destroy();
                outgoing.destroy();
              },
            });
          },
        );
        outgoing.on('error', reject);
        if (request.body !== undefined) outgoing.write(request.body);
        outgoing.end();
      });
    },
  };
}
