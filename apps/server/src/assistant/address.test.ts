import dgram from 'node:dgram';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
