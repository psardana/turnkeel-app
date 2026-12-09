import { readFileSync } from 'node:fs';
import { fixtureContext, fixtureFetch } from '@turnkeel/connector-sdk';
import { describe, expect, it } from 'vitest';
import manual, { readme } from './index.js';

describe('the manual connector', () => {
  it('is named manual, has no schedule, settings or secrets, and is not marked live', () => {
    expect(manual.name).toBe('manual');
    expect(manual.schedule).toBe('none');
    expect(Object.keys(manual.settings.shape)).toEqual([]);
    expect(Object.keys(manual.secrets.shape)).toEqual([]);
    expect(manual.live).toBe(false);
    expect(manual.checks).toBeUndefined();
    expect(manual.webhook).toBeUndefined();
  });

  it('brings nothing in and makes no request', async () => {
    const stub = fixtureFetch([]);
    const result = await manual.poll?.(
      fixtureContext({ settings: {}, secrets: {}, fetch: stub.fetch }),
    );
    expect(result).toEqual({});
    expect(stub.requests).toEqual([]);
  });

  it('offers the text of its README', () => {
    const file = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toBe(file);
    expect(manual.readme).toBe(file);
  });
});
