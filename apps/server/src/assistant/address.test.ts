import dgram from 'node:dgram';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AddressRefusedError,
  baseUrlTextAllowed,
  checkedAddresses,
  classifyAddress,
  createSystemResolver,
  metadataRanges,
} from './address.js';

/*
 * The address check of R68, below the API: how names are resolved. The API tests in
 * src/http/assistant.test.ts hold the table of which addresses each provider may reach.
 */

describe('the system resolver', () => {
  /** A DNS server that takes every query and answers none. */
  let silent: dgram.Socket;
  let server: string;
  beforeAll(async () => {
    silent = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => silent.bind(0, '127.0.0.1', resolve));
    server = `127.0.0.1:${silent.address().port}`;
  });
  afterAll(() => {
    silent.close();
  });

  it('gives up on a DNS server that never answers, after its timeout and tries', async () => {
    const resolve = createSystemResolver({ timeoutMs: 100, tries: 2, servers: [server] });
    const started = Date.now();
    await expect(resolve('models.example.com', new AbortController().signal)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('stops at once when the request is aborted', async () => {
    const resolve = createSystemResolver({ timeoutMs: 10_000, tries: 4, servers: [server] });
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    const started = Date.now();
    await expect(resolve('models.example.com', abort.signal)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('answers localhost with the loopback addresses and asks no DNS server', async () => {
    const resolve = createSystemResolver({ timeoutMs: 10_000, tries: 4, servers: [server] });
    const started = Date.now();
    expect(await resolve('localhost', new AbortController().signal)).toEqual([
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);
    expect(await resolve('ollama.localhost', new AbortController().signal)).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('the check stops with the request even when the resolver it was given never answers', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await expect(
      checkedAddresses(
        new URL('https://models.example.com/v1'),
        { localAllowed: false },
        () => new Promise(() => {}),
        abort.signal,
      ),
    ).rejects.toThrow();
  });
});

describe('classifyAddress: one address of every range (R68)', () => {
  const table: [address: string, kind: 'local' | 'never' | 'public', loopback?: true][] = [
    // IPv4, local
    ['127.0.0.1', 'local', true],
    ['127.255.0.9', 'local', true],
    ['10.1.2.3', 'local'],
    ['172.16.0.1', 'local'],
    ['172.31.255.255', 'local'],
    ['192.168.1.1', 'local'],
    ['100.64.0.1', 'local'],
    ['100.100.100.199', 'local'],
    // IPv4, never: the special-purpose registry, multicast, broadcast, metadata
    ['0.0.0.0', 'never'],
    ['0.1.2.3', 'never'],
    ['169.254.169.254', 'never'],
    ['169.254.170.2', 'never'],
    ['192.0.0.8', 'never'],
    ['192.0.2.1', 'never'],
    ['192.31.196.1', 'never'],
    ['192.52.193.1', 'never'],
    ['192.88.99.1', 'never'],
    ['192.175.48.1', 'never'],
    ['198.18.0.1', 'never'],
    ['198.51.100.1', 'never'],
    ['203.0.113.1', 'never'],
    ['224.0.0.1', 'never'],
    ['239.255.255.250', 'never'],
    ['240.0.0.1', 'never'],
    ['255.255.255.255', 'never'],
    ['100.100.100.200', 'never'],
    // IPv4, public: just outside the ranges above
    ['8.8.8.8', 'public'],
    ['93.184.216.34', 'public'],
    ['172.32.0.1', 'public'],
    ['100.128.0.1', 'public'],
    ['192.169.0.1', 'public'],
    ['169.255.0.1', 'public'],
    // IPv6, local
    ['::1', 'local', true],
    ['fc00::1', 'local'],
    ['fd12:3456::1', 'local'],
    ['fd00:ec3::1', 'local'],
    // IPv6, never
    ['::', 'never'],
    ['::2', 'never'],
    ['100::1', 'never'],
    ['fe80::1', 'never'],
    ['fe80::1%en0', 'never'],
    ['ff02::1', 'never'],
    ['fd00:ec2::254', 'never'],
    ['fd00:ec2:ffff::1', 'never'],
    ['fd20:ce::254', 'never'],
    ['2001::1', 'never'],
    ['2001:db8::1', 'never'],
    ['2002:7f00:1::', 'never'],
    ['2620:4f:8000::1', 'never'],
    ['3fff::1', 'never'],
    ['64:ff9b:1::1', 'never'],
    // IPv6, public
    ['2001:4860:4860::8888', 'public'],
    ['2606:4700::1111', 'public'],
    // IPv4-mapped: judged by the IPv4 address it carries, in both spellings
    ['::ffff:127.0.0.1', 'local', true],
    ['::ffff:7f00:1', 'local', true],
    ['::ffff:10.0.0.1', 'local'],
    ['::ffff:169.254.169.254', 'never'],
    ['::ffff:100.100.100.200', 'never'],
    ['::ffff:8.8.8.8', 'public'],
    // NAT64: a public IPv4 is public; any other is never, not this machine
    ['64:ff9b::8.8.8.8', 'public'],
    ['64:ff9b::808:808', 'public'],
    ['64:ff9b::127.0.0.1', 'never'],
    ['64:ff9b::7f00:1', 'never'],
    ['64:ff9b::10.0.0.1', 'never'],
    ['64:ff9b::c0a8:101', 'never'],
    ['64:ff9b::a9fe:a9fe', 'never'],
    // Not an address
    ['example.com', 'never'],
    ['', 'never'],
  ];
  it.each(table)('%s is %s', (address, kind, loopback) => {
    expect(classifyAddress(address)).toEqual({ kind, loopback: loopback === true });
  });

  it('every metadata address of the list is never connected to, from any of the three places', () => {
    for (const range of metadataRanges) {
      const address = range.slice(0, range.indexOf('/'));
      expect(classifyAddress(address).kind, address).toBe('never');
      const host = address.includes(':') ? `[${address}]` : address;
      for (const localAllowed of [true, false]) {
        expect(baseUrlTextAllowed(`http://${host}/v1`, { localAllowed }), address).toBe(false);
        expect(baseUrlTextAllowed(`https://${host}/v1`, { localAllowed }), address).toBe(false);
      }
    }
  });
});

describe('a workspace’s own base URL with open sign-up', () => {
  const strict = { localAllowed: false, namedHttpsOnly: true };
  it('is https on port 443 to a host name, at a save', () => {
    expect(baseUrlTextAllowed('https://api.example.com/v1', strict)).toBe(true);
    expect(baseUrlTextAllowed('https://api.example.com:443/v1', strict)).toBe(true);
    for (const refused of [
      'https://93.184.216.34/v1',
      'https://[2606:4700::1111]/v1',
      'https://api.example.com:8443/v1',
      'http://api.example.com/v1',
    ]) {
      expect(baseUrlTextAllowed(refused, strict), refused).toBe(false);
    }
  });

  it('is held to the same at the connection, whatever was saved before', async () => {
    const never = () => Promise.reject(new Error('no lookup expected'));
    for (const url of ['https://93.184.216.34/v1', 'https://api.example.com:8443/v1']) {
      await expect(
        checkedAddresses(new URL(url), strict, never, new AbortController().signal),
        url,
      ).rejects.toBeInstanceOf(AddressRefusedError);
    }
  });
});
