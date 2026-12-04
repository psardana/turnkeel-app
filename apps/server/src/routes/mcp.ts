import { handleMcpRequest } from '@turnkeel/mcp';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { HttpError, notFound, unauthorized } from '../http/errors.js';
import { resolveCaller, type PrincipalSources } from '../http/principal.js';
import { messages } from '../messages.js';
import { runTool } from '../mcp/tools.js';
import { reposOf } from '../services/access.js';

/** The largest body an MCP request may have. */
const MAX_MCP_BODY_BYTES = 1024 * 1024;

/**
 * `/mcp`: Streamable HTTP, stateless, authenticated by an agent token, in local
 * mode too. Only POST is served; GET and DELETE answer 405. A missing, expired or revoked
 * token gets 401 with the standard error body, and no OAuth discovery is offered.
 */
export function mcpRoutes(app: Hono<AppEnv>, deps: AppDeps, sources: PrincipalSources) {
  app.on(['GET', 'DELETE'], '/mcp', () => {
    throw new HttpError('method_not_allowed', messages.items.mcpMethod);
  });

  app.post('/mcp', bodyLimit({ maxSize: MAX_MCP_BODY_BYTES }), async (c) => {
    // A request with no Authorization header is nobody's here, local session or not.
    if (c.req.header('authorization') === undefined) throw unauthorized(messages.items.mcpToken);
    const caller = await resolveCaller(c, sources);
    if (!caller || caller.principal.kind !== 'agent') throw unauthorized(messages.items.mcpToken);
    const workspace = await reposOf(deps.db, caller.principal.workspaceId).workspace.get();
    if (!workspace || workspace.deletedAt !== null) throw notFound();
    c.set('caller', caller);
    const ctx = contextOf(c, deps);
    return handleMcpRequest(c.req.raw, {
      scopes: caller.principal.scopes,
      planning: workspace.planning,
      call: (tool, input) => runTool(ctx, workspace, tool, input),
    });
  });
}
