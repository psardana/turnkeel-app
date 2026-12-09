import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ConnectorDefinitionError,
  attachmentFileName,
  attachmentLooksLike,
  defineConnector,
  describeFields,
  fieldNames,
  fixtureContext,
  fixtureFetch,
  isHttpsUrl,
  sameSecret,
  signBody,
  verifySignature,
  withinTolerance,
} from './index.js';

const base = {
  name: 'example',
  title: 'Example',
  description: 'Brings in nothing.',
  settings: z.object({ appId: z.string(), platform: z.enum(['ios', 'macos']).optional() }),
  secrets: z.object({ privateKey: z.string() }),
  fields: {
    appId: { label: 'App ID', help: 'The number in the app’s page.' },
    privateKey: { label: 'Private key', multiline: true },
  },
  schedule: 'hourly' as const,
  live: false,
  readme: '# Example',
};

describe('defineConnector', () => {
  it('takes a connector with checks and marks it', () => {
    const connector = defineConnector({
      ...base,
      checks: {
        'review-status': () => Promise.resolve({ result: 'pass', evidence: { text: 'ok' } }),
      },
    });
    expect(connector.kind).toBe('turnkeel-connector');
    expect(Object.keys(connector.checks ?? {})).toEqual(['review-status']);
  });

  it('refuses a name that is not lower case with hyphens', () => {
    expect(() =>
      defineConnector({ ...base, name: 'Example', poll: () => Promise.resolve({}) }),
    ).toThrow(ConnectorDefinitionError);
  });

  it('refuses a schedule the contract does not have', () => {
    expect(() =>
      defineConnector({ ...base, schedule: 'weekly' as 'daily', poll: () => Promise.resolve({}) }),
    ).toThrow(/hourly, daily or none/);
  });

  it('refuses a check whose name is not lower case with hyphens', () => {
    expect(() =>
      defineConnector({
        ...base,
        checks: { Review: () => Promise.resolve({ result: 'pass', evidence: { text: 'ok' } }) },
      }),
    ).toThrow(/not lower case/);
  });

  it('refuses webhook() without verify()', () => {
    expect(() => defineConnector({ ...base, webhook: () => Promise.resolve({}) })).toThrow(/R57/);
  });

  it('refuses a connector that has none of poll, checks, webhook and send', () => {
    expect(() => defineConnector(base)).toThrow(/one or more/);
  });
});

describe('describeFields', () => {
  it('lists the fields with their labels, kinds and whether they may be left out', () => {
    expect(describeFields(base.settings, base.fields)).toEqual([
      {
        name: 'appId',
        label: 'App ID',
        help: 'The number in the app’s page.',
        optional: false,
        kind: 'text',
        options: [],
      },
      {
        name: 'platform',
        label: 'platform',
        help: null,
        optional: true,
        kind: 'select',
        options: ['ios', 'macos'],
      },
    ]);
    expect(describeFields(base.secrets, base.fields)[0]?.kind).toBe('textarea');
    expect(fieldNames(base.secrets)).toEqual(['privateKey']);
  });
});

describe('the signing rule of the outbound webhook (R58)', () => {
  it('signs the raw body with HMAC-SHA256 as sha256=<hex>', () => {
    // The value of HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog").
    expect(signBody('key', 'The quick brown fox jumps over the lazy dog')).toBe(
      'sha256=f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
  });

  it('accepts its own signature and refuses another body, another secret, or none', () => {
    const header = signBody('secret', '{"a":1}');
    expect(verifySignature('secret', '{"a":1}', header)).toBe(true);
    expect(verifySignature('secret', '{"a":2}', header)).toBe(false);
    expect(verifySignature('other', '{"a":1}', header)).toBe(false);
    expect(verifySignature('secret', '{"a":1}', null)).toBe(false);
    expect(verifySignature('secret', '{"a":1}', 'sha256=00')).toBe(false);
  });

  it('compares secrets as equal texts only', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
  });

  it('verifies over the raw bytes, which a decoded text can differ from', () => {
    // 0xff is not UTF-8: decoded it becomes U+FFFD, so a signature over the decoded text fails.
    const raw = new Uint8Array([0x7b, 0xff, 0x7d]);
    const header = signBody('secret', raw);
    expect(verifySignature('secret', raw, header)).toBe(true);
    expect(verifySignature('secret', new TextDecoder().decode(raw), header)).toBe(false);
  });

  it('withinTolerance takes a time within five minutes of now, as ISO text or Unix seconds or milliseconds', () => {
    const now = new Date('2026-11-12T10:00:00.000Z');
    const seconds = now.getTime() / 1000;
    expect(withinTolerance('2026-11-12T09:56:00Z', now)).toBe(true);
    expect(withinTolerance('2026-11-12T10:04:59Z', now)).toBe(true);
    expect(withinTolerance('2026-11-12T09:54:59Z', now)).toBe(false);
    expect(withinTolerance(seconds - 299, now)).toBe(true);
    expect(withinTolerance(String(seconds + 301), now)).toBe(false);
    expect(withinTolerance(now.getTime() - 1000, now)).toBe(true);
    expect(withinTolerance(new Date(now.getTime() - 60_000), now, 30)).toBe(false);
    for (const bad of ['', 'yesterday', null, undefined, Number.NaN, -1, new Date('x')]) {
      expect(withinTolerance(bad as never, now)).toBe(false);
    }
  });

  it('sends only to https', () => {
    expect(isHttpsUrl('https://hooks.example.com/in')).toBe(true);
    expect(isHttpsUrl('http://hooks.example.com/in')).toBe(false);
    expect(isHttpsUrl('not a url')).toBe(false);
  });
});

describe('fixtureFetch', () => {
  it('answers from the routes, records each request and refuses any other', async () => {
    const stub = fixtureFetch([
      { match: 'https://api.example.com/v1/items', body: { items: [1] } },
      { method: 'POST', match: /\/v1\/text$/, status: 201, body: 'made' },
    ]);
    const ctx = fixtureContext({ settings: {}, secrets: {}, fetch: stub.fetch });
    const first = await ctx.fetch('https://api.example.com/v1/items', {
      headers: { authorization: 'Bearer x' },
    });
    expect(await first.json()).toEqual({ items: [1] });
    const second = await ctx.fetch('https://api.example.com/v1/text', {
      method: 'POST',
      body: 'hi',
    });
    expect(second.status).toBe(201);
    expect(await second.text()).toBe('made');
    expect(stub.requests.map((request) => [request.method, request.body])).toEqual([
      ['GET', null],
      ['POST', 'hi'],
    ]);
    expect(stub.requests[0]?.headers.authorization).toBe('Bearer x');
    await expect(ctx.fetch('https://elsewhere.example.com/')).rejects.toThrow(/No fixture/);
  });
});

describe('a kept attachment (from the review)', () => {
  it('is named after its checked type, whatever the mail called it', () => {
    expect(attachmentFileName('invoice.html', 'application/pdf')).toBe('invoice.pdf');
    expect(attachmentFileName('scan.PNG', 'image/png')).toBe('scan.png');
    expect(attachmentFileName('photo.jpeg', 'image/jpeg')).toBe('photo.jpg');
    expect(attachmentFileName('../../etc/passwd', 'application/pdf')).toBe('etc-passwd.pdf');
    expect(attachmentFileName('Rechnung März 2026', 'application/pdf')).toBe(
      'Rechnung März 2026.pdf',
    );
    expect(attachmentFileName('a<script>.svg', 'image/png')).toBe('a-script.png');
    expect(attachmentFileName('', 'application/pdf')).toBe('receipt.pdf');
    expect(attachmentFileName('...', 'image/jpeg')).toBe('receipt.jpg');
    expect(attachmentFileName('x'.repeat(300), 'application/pdf')).toHaveLength(104);
  });

  it('begins as its type says, and is no larger than 2 MB', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    expect(attachmentLooksLike('application/pdf', pdf)).toBe(true);
    expect(attachmentLooksLike('image/png', pdf)).toBe(false);
    expect(attachmentLooksLike('application/pdf', new TextEncoder().encode('<html>'))).toBe(false);
    expect(attachmentLooksLike('image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(attachmentLooksLike('text/html', pdf)).toBe(false);
    expect(attachmentLooksLike('application/pdf', new Uint8Array())).toBe(false);
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(pdf);
    expect(attachmentLooksLike('application/pdf', big)).toBe(false);
  });
});
