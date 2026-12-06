import { randomUUID } from 'node:crypto';
import { toolResult } from '@turnkeel/mcp';
import { HUMAN_TEXT_NOTICE } from '@turnkeel/protocol';
import type { WorkspaceRow } from '@turnkeel/db';
import { describe, expect, it } from 'vitest';
import { memoryLogger } from '../log.js';
import type { ServiceContext } from '../services/context.js';
import { runTool } from './tools.js';

/** A database that fails on any use, with words of its own that must not reach an agent. */
const brokenDatabase = new Proxy(
  {},
  {
    get() {
      throw new Error('relation "secret_table" does not exist at character 42');
    },
  },
);

describe('an MCP tool that fails inside the server', () => {
  it('is logged with its request id and answered with one fixed sentence and the closing line', async () => {
    const logger = memoryLogger();
    const requestId = randomUUID();
    const workspaceId = randomUUID();
    const ctx = {
      db: brokenDatabase,
      caller: {
        principal: {
          kind: 'agent',
          agentId: randomUUID(),
          tokenId: randomUUID(),
          workspaceId,
          scopes: ['cards:read'],
          projectIds: [randomUUID()],
          workspaceWide: false,
        },
        actor: { kind: 'agent', id: randomUUID(), name: 'claude' },
        via: 'mcp',
        tokenId: randomUUID(),
        user: null,
      },
      requestId,
      keyed: null,
      logger,
    } as unknown as ServiceContext;
    const outcome = await runTool(
      ctx,
      { id: workspaceId, slug: 'acme' } as WorkspaceRow,
      'whose_turn',
      {},
    );
    expect(outcome.ok).toBe(false);
    const [first, last] = toolResult(outcome).content;
    const text = first!.text;
    expect(text).toBe(
      `Something went wrong on the server, and nothing is known to have been written. Request ${requestId}.`,
    );
    expect(last?.text).toBe(HUMAN_TEXT_NOTICE);
    expect(text).not.toContain('secret_table');
    expect(
      logger.lines.some((line) => line.includes(requestId) && line.includes('whose_turn')),
    ).toBe(true);
  });
});
