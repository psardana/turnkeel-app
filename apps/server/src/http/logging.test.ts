import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { queryRows } from '@turnkeel/db';
import { testEngines } from '@turnkeel/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '../log.js';
import { createTestServer, type TestServer } from '../testing/harness.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** A logger that keeps everything it is given, the error objects in full, causes included. */
function capturingLogger(): Logger & { text: () => string } {
  const lines: string[] = [];
  const keep = (line: string, error?: unknown) => {
    lines.push(error === undefined ? line : `${line} ${inspect(error, { depth: 10 })}`);
  };
  return {
    info: keep,
    warn: keep,
    error: keep,
    text: () => lines.join('\n'),
  };
}

describe.each(testEngines)('what reaches the server log on %s', (engine) => {
  let t: TestServer;
  const logger = capturingLogger();

  beforeAll(async () => {
    t = await createTestServer(engine, { runtime: { logger } });
  }, 60_000);
  afterAll(async () => {
    await t.stop();
  }, 60_000);

  it('a failing query on the token lookup logs its code, and never the token or its hash', async () => {
    // The lookup by hash fails in the database: its table is gone.
    await queryRows(t.test.db, sql`alter table agent_tokens rename to agent_tokens_gone`);
    const value = `tk_${'A'.repeat(43)}`;
    try {
      const response = await t.request('GET', '/api/v1/workspaces/acme/stream', {
        headers: { authorization: `Bearer ${value}` },
      });
      expect(response.status).toBe(500);
      const text = logger.text();
      expect(text).toContain('42P01');
      expect(text).not.toContain(sha256(value));
      expect(text).not.toContain(value);
      expect(text).not.toContain('params');
    } finally {
      await queryRows(t.test.db, sql`alter table agent_tokens_gone rename to agent_tokens`).catch(
        () => undefined,
      );
    }
  });
});
