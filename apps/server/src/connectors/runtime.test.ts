import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { HostClient, HostRequest, HostResponse, Resolver } from '../assistant/address.js';
import { createWebhookLimiter } from '../routes/launch.js';
import {
  ConnectorFetchError,
  createConnectorConnect,
  createConnectorFetch,
  createConnectorRuntime,
  contextFor,
} from './runtime.js';

/*
 * What a connector's `ctx.fetch` may reach on a running server: public addresses
 * over https only, through the assistant's address check; no redirect followed; no answer
 * over its cap read. Nothing here reaches the network: names are resolved by a resolver
 * of the test, and a refused address is refused before any connection; the answers come
 * from a host client of the test.
 */

/** Resolves each name to the address the test gives it. */
function resolverOf(addresses: Record<string, string>): Resolver {
  return (hostname) => {
    const address = addresses[hostname];
    if (address === undefined) return Promise.reject(new Error('no such name'));
    return Promise.resolve([{ address, family: address.includes(':') ? 6 : 4 }]);
  };
}

/** A host client that answers every request with the given answer, and records it. */
function clientOf(answer: (request: HostRequest) => HostResponse) {
  const requests: HostRequest[] = [];
  const client: HostClient = {
    request(request) {
      requests.push(request);
      return Promise.resolve(answer(request));
    },
  };
  return { client, requests };
}

function answerOf(
  status: number,
  chunks: Buffer[],
  headers: Record<string, string> = {},
): HostResponse & { closed: boolean } {
  const answer = {
    status,
    headers,
    closed: false,
    body: Readable.from(chunks),
    close() {
      answer.closed = true;
    },
  };
  return answer;
}

describe('the fetch of a connector', () => {
  it('refuses this machine, a private network and a cloud metadata address, whatever the name says, before connecting', async () => {
    const fetch = createConnectorFetch({
      resolve: resolverOf({
        'loopback.example': '127.0.0.1',
        'private.example': '10.1.2.3',
        'metadata.example': '169.254.169.254',
        'mapped.example': '::ffff:127.0.0.1',
        localhost: '127.0.0.1',
      }),
    });
    for (const host of [
      'loopback.example',
      'private.example',
      'metadata.example',
      'mapped.example',
      '127.0.0.1',
      '[::1]',
      '169.254.169.254',
      'localhost',
    ]) {
      const error = await fetch(`https://${host}/v1/apps`).catch((e: unknown) => e);
      expect(error, host).toBeInstanceOf(ConnectorFetchError);
      expect((error as Error).message).toMatch(/not an address a connector may reach/);
    }
  });

  it('refuses http, an address with a user, and a body that is not text', async () => {
    const { client, requests } = clientOf(() => answerOf(200, []));
    const fetch = createConnectorFetch({ client });
    await expect(fetch('http://api.example.com/v1')).rejects.toThrow(/https addresses only/);
    await expect(fetch('https://user:pass@api.example.com/v1')).rejects.toThrow(
      /https addresses only/,
    );
    await expect(fetch('not a url')).rejects.toThrow(/not a URL/);
    await expect(
      fetch('https://api.example.com/v1', { method: 'POST', body: new Blob(['x']) }),
    ).rejects.toThrow(/as text/);
    expect(requests).toEqual([]);
  });

  it('returns a redirect as it is and follows none', async () => {
    const { client, requests } = clientOf(() =>
      answerOf(302, [], { location: 'https://127.0.0.1/inside' }),
    );
    const response = await createConnectorFetch({ client })('https://api.example.com/v1');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://127.0.0.1/inside');
    expect(requests).toHaveLength(1);
  });

  it('hands the answer back with its status, headers and body, and sends the method, headers and text body', async () => {
    const { client, requests } = clientOf(() =>
      answerOf(201, [Buffer.from('{"ok":'), Buffer.from('true}')], {
        'content-type': 'application/json',
      }),
    );
    const response = await createConnectorFetch({ client })('https://api.example.com/v1?a=1', {
      method: 'post',
      headers: { Authorization: 'Bearer t' },
      body: '{"x":1}',
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ ok: true });
    expect(requests[0]).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Bearer t' },
      body: '{"x":1}',
    });
    expect(requests[0]?.url.toString()).toBe('https://api.example.com/v1?a=1');
  });

  it('stops reading an answer over its cap, closes it, and says so', async () => {
    const answer = answerOf(200, [Buffer.alloc(600), Buffer.alloc(600)]);
    const fetch = createConnectorFetch({
      client: { request: () => Promise.resolve(answer) },
      maxBytes: 1000,
    });
    await expect(fetch('https://api.example.com/big')).rejects.toThrow(/answered with more than/);
    expect(answer.closed).toBe(true);
  });

  it('gives an answer with no body for 204', async () => {
    const { client } = clientOf(() => answerOf(204, []));
    const response = await createConnectorFetch({ client })('https://api.example.com/v1');
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
  });

  it('is what a runtime uses unless a test gives its own fetch', async () => {
    const runtime = createConnectorRuntime({ secrets: null, timeoutMs: 1000 });
    const ctx = contextFor(runtime, { settings: {}, secrets: {}, lastOkAt: null, state: null });
    await expect(ctx.fetch('http://api.example.com/')).rejects.toBeInstanceOf(ConnectorFetchError);
  });

  it('passes the run’s signal to every request, with its own timeout', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const runtime = createConnectorRuntime({
      secrets: null,
      timeoutMs: 1000,
      fetch: (_url, init) => {
        seen.push(init?.signal ?? undefined);
        return Promise.resolve(new Response('{}'));
      },
    });
    const stop = new AbortController();
    const ctx = contextFor(runtime, {
      settings: {},
      secrets: {},
      lastOkAt: null,
      state: null,
      signal: stop.signal,
    });
    await ctx.fetch('https://api.example.com/');
    expect(seen[0]?.aborted).toBe(false);
    stop.abort();
    expect(seen[0]?.aborted).toBe(true);
  });
});

describe('the TLS connection of a connector', () => {
  /** A stand-in for `tls.connect` that records where it was asked to connect. */
  function opener() {
    const opened: Record<string, unknown>[] = [];
    const open = ((options: Record<string, unknown>) => {
      opened.push(options);
      const socket = Object.assign(new EventEmitter(), {
        destroyed: false,
        write: (_chunk: unknown, done: (error?: Error) => void) => done(),
        destroy() {
          socket.destroyed = true;
        },
        [Symbol.asyncIterator]: () =>
          [Buffer.from('* OK ready\r\n'), Buffer.alloc(64)][Symbol.iterator](),
      });
      queueMicrotask(() => socket.emit('secureConnect'));
      return socket;
    }) as unknown as NonNullable<Parameters<typeof createConnectorConnect>[0]>['open'];
    return { open, opened };
  }

  it('refuses this machine, a private network and a metadata address before connecting', async () => {
    const { open, opened } = opener();
    const connect = createConnectorConnect({
      open,
      resolve: resolverOf({
        'loopback.example': '127.0.0.1',
        'private.example': '192.168.1.5',
        'metadata.example': '169.254.169.254',
        localhost: '127.0.0.1',
      }),
    });
    for (const host of [
      'loopback.example',
      'private.example',
      'metadata.example',
      '127.0.0.1',
      'localhost',
    ]) {
      const error = await connect({ host, port: 993 }).catch((e: unknown) => e);
      expect(error, host).toBeInstanceOf(ConnectorFetchError);
      expect((error as Error).message).toMatch(/not an address a connector may reach/);
    }
    for (const [host, port] of [
      ['imap.example.com/x', 993],
      ['imap.example.com', 0],
      ['imap.example.com', 70_000],
    ] as const) {
      expect(await connect({ host, port }).catch((e: unknown) => e)).toBeInstanceOf(
        ConnectorFetchError,
      );
    }
    expect(opened).toEqual([]);
  });

  it('connects to the checked address with the name for the certificate, and stops reading at its byte limit', async () => {
    const { open, opened } = opener();
    const connect = createConnectorConnect({
      open,
      maxBytes: 20,
      resolve: resolverOf({ 'imap.example.com': '93.184.216.34' }),
    });
    const socket = await connect({ host: 'imap.example.com', port: 993 });
    expect(opened).toEqual([
      {
        host: '93.184.216.34',
        port: 993,
        rejectUnauthorized: true,
        servername: 'imap.example.com',
      },
    ]);
    const chunks: Uint8Array[] = [];
    for await (const chunk of socket.data) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe('* OK ready\r\n');
    socket.close();
  });

  /** A stand-in for `tls.connect` whose server takes the connection and never says a word. */
  function silent() {
    const sockets: { destroyed: boolean }[] = [];
    const open = (() => {
      const socket = Object.assign(new EventEmitter(), {
        destroyed: false,
        destroy() {
          socket.destroyed = true;
        },
      });
      sockets.push(socket);
      return socket;
    }) as unknown as NonNullable<Parameters<typeof createConnectorConnect>[0]>['open'];
    return { open, sockets };
  }

  it('has one deadline over the lookup and the handshakes: a server that never answers is given up, and its socket destroyed', async () => {
    const { open, sockets } = silent();
    const connect = createConnectorConnect({
      open,
      timeoutMs: 50,
      resolve: resolverOf({ 'imap.example.com': '93.184.216.34' }),
    });
    const started = performance.now();
    const error = await connect({ host: 'imap.example.com', port: 993 }).catch((e: unknown) => e);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(error).toBeInstanceOf(ConnectorFetchError);
    expect((error as Error).message).toBe('imap.example.com did not answer in time.');
    expect(sockets.map((socket) => socket.destroyed)).toEqual([true]);

    // A lookup that never ends is given up at the same deadline, before any socket.
    const stuck = silent();
    const lookingUp = createConnectorConnect({
      open: stuck.open,
      timeoutMs: 50,
      resolve: () => new Promise(() => undefined),
    });
    await expect(lookingUp({ host: 'imap.example.com', port: 993 })).rejects.toThrow(
      'did not answer in time',
    );
    expect(stuck.sockets).toEqual([]);
  });

  it("ends sooner when the run's signal is aborted, and destroys the socket", async () => {
    const { open, sockets } = silent();
    const connect = createConnectorConnect({
      open,
      timeoutMs: 60_000,
      resolve: resolverOf({ 'imap.example.com': '93.184.216.34' }),
    });
    const run = new AbortController();
    const pending = connect({ host: 'imap.example.com', port: 993 }, { signal: run.signal });
    setTimeout(() => run.abort(), 20);
    await expect(pending).rejects.toThrow('did not answer in time');
    expect(sockets.map((socket) => socket.destroyed)).toEqual([true]);
  });

  it("passes the run's signal to the connection", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const runtime = createConnectorRuntime({
      secrets: null,
      connect: (_target, options) => {
        signals.push(options?.signal);
        return Promise.reject(new Error('no server in this test'));
      },
    });
    const run = new AbortController();
    const ctx = contextFor(runtime, {
      settings: {},
      secrets: {},
      lastOkAt: null,
      state: null,
      signal: run.signal,
    });
    await expect(ctx.connect?.({ host: 'imap.example.com', port: 993 })).rejects.toThrow();
    expect(signals).toEqual([run.signal]);
  });

  it('is what ctx.connect calls', async () => {
    const asked: { host: string; port: number }[] = [];
    const runtime = createConnectorRuntime({
      secrets: null,
      connect: (target) => {
        asked.push(target);
        return Promise.reject(new Error('no server in this test'));
      },
    });
    const ctx = contextFor(runtime, { settings: {}, secrets: {}, lastOkAt: null, state: null });
    await expect(ctx.connect?.({ host: 'imap.example.com', port: 993 })).rejects.toThrow();
    expect(asked).toEqual([{ host: 'imap.example.com', port: 993 }]);
  });
});

describe('the limit of the webhook route', () => {
  it('takes 60 requests of one install in a minute, then none until the minute is over; other installs count on their own', () => {
    const allowed = createWebhookLimiter(60);
    const start = 1_000_000;
    const answers = Array.from({ length: 61 }, () => allowed('a', start + 10));
    expect(answers.slice(0, 60).every(Boolean)).toBe(true);
    expect(answers[60]).toBe(false);
    expect(allowed('b', start + 20)).toBe(true);
    expect(allowed('A', start + 30)).toBe(false);
    expect(allowed('a', start + 60_011)).toBe(true);
  });
});
