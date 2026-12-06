import { hookEvents, linkOfToolCall, type HookEventName } from '@turnkeel/core';
import {
  reconcileRequestSchema,
  reportSessionRequestSchema,
  sessionListQuerySchema,
} from '@turnkeel/protocol';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { HttpError } from '../http/errors.js';
import { resolveCaller, type PrincipalSources } from '../http/principal.js';
import { runKeyed } from '../http/idempotency.js';
import { parseBody, parseQuery, readJson } from '../http/validate.js';
import { keptInWorkspace, keptOnItem } from '../services/kept.js';
import { messages } from '../messages.js';
import {
  dismissSession,
  listSessions,
  receiveHookEvent,
  reconcileSessions,
  reportSession,
  type HookEvent,
} from '../services/sessions.js';

/*
 * Agent sessions: the Agents tab's list, Dismiss, `report_session`
 * over REST and reconcile. Handlers are thin: each calls one service function.
 *
 * | Route                                     | Action          | Answer               | Events                    |
 * |-------------------------------------------|-----------------|----------------------|---------------------------|
 * | GET  /workspaces/:ws/sessions             | session.read    | SessionList          | none                      |
 * | POST /workspaces/:ws/sessions/report      | session.write   | ReportSessionResponse| session.* when it changed |
 * | POST /workspaces/:ws/sessions/reconcile   | session.write   | ReconcileResponse    | session.* per change      |
 * | POST /sessions/:id/dismiss                | session.dismiss | AgentSession         | session.dismissed         |
 */
export function sessionRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  v1.get('/workspaces/:ws/sessions', async (c) =>
    c.json(
      await listSessions(
        contextOf(c, deps),
        c.req.param('ws'),
        deps.hookRefusals,
        parseQuery(sessionListQuerySchema, c),
      ),
    ),
  );

  // Each write takes an Idempotency-Key; a kept answer goes only to a caller who
  // may still write sessions, or dismiss this one.
  v1.post('/workspaces/:ws/sessions/report', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(reportSessionRequestSchema, raw);
    const check = keptInWorkspace(contextOf(c, deps), 'session.write');
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, (keyed) =>
      reportSession(contextOf(c, deps, keyed), c.req.param('ws'), body),
    );
  });

  v1.post('/workspaces/:ws/sessions/reconcile', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(reconcileRequestSchema, raw);
    const check = keptInWorkspace(contextOf(c, deps), 'session.write');
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, (keyed) =>
      reconcileSessions(contextOf(c, deps, keyed), c.req.param('ws'), body),
    );
  });

  v1.post('/sessions/:id/dismiss', async (c) => {
    const raw = await readJson(c);
    const check = keptOnItem(contextOf(c, deps), 'session', c.req.param('id'), 'session.dismiss');
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, (keyed) =>
      dismissSession(contextOf(c, deps, keyed), c.req.param('id')),
    );
  });
}

/** The largest hook body that is read at all. */
export const MAX_HOOK_BODY_BYTES = 1024 * 1024;

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;

/**
 * Reads the fields Turnkeel uses out of a hook's body and nothing else: the event's
 * name, the session id, the title on UserPromptSubmit, the notification type, and for a
 * Turnkeel tool on PostToolUse its name with the one key it takes. Everything else is
 * dropped here, before anything is stored or logged. Null for a body that is not such an
 * event.
 */
export function readHookEvent(body: unknown): HookEvent | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const name = text(raw.hook_event_name, 40);
  if (name === undefined || !(hookEvents as readonly string[]).includes(name)) return null;
  const event = name as HookEventName;
  const sessionId = text(raw.session_id, 200);
  if (sessionId === undefined) return null;
  const toolName = event === 'PostToolUse' ? text(raw.tool_name, 200) : undefined;
  return {
    sessionId,
    fields: {
      event,
      ...(event === 'Notification' ? { notificationType: text(raw.notification_type, 80) } : {}),
    },
    // However long, a title is cleaned and cut to 140, never dropped.
    sessionTitle:
      event === 'UserPromptSubmit' ? text(raw.session_title, MAX_HOOK_BODY_BYTES) : undefined,
    link: toolName === undefined ? null : linkOfToolCall(toolName, raw.tool_input),
  };
}

/**
 * `POST /hooks/claude-code`. It answers 204 with an empty
 * body whatever happens, so a hook never holds an agent up and never feeds text back into
 * it: a bad token, an unknown event and a body it cannot read included. What went wrong
 * goes to the log without the body. A refusal for a known token is counted for the
 * Agents page. Bodies on this path are never logged.
 */
export function hookRoutes(app: Hono<AppEnv>, deps: AppDeps, sources: PrincipalSources) {
  const refuse = (c: Context<AppEnv>, reason: string) => {
    deps.logger.warn(messages.log.hookRefused(c.get('requestId'), reason));
    return c.body(null, 204);
  };
  // The limit counts a streamed body too: one without Content-Length is cut at 1 MB.
  const limit = bodyLimit({
    maxSize: MAX_HOOK_BODY_BYTES,
    onError: async (c: Context<AppEnv>) => {
      const caller = await resolveCaller(c, sources).catch(() => null);
      if (caller?.principal.kind === 'agent')
        deps.hookRefusals.record(caller.principal.workspaceId);
      return refuse(c, 'body over 1 MB');
    },
  });
  app.post('/hooks/claude-code', limit, async (c) => {
    const done = () => c.body(null, 204);
    const caller = await resolveCaller(c, sources).catch(() => null);
    if (!caller || caller.principal.kind !== 'agent') return refuse(c, 'no valid agent token');
    const workspaceId = caller.principal.workspaceId;

    let event: HookEvent | null;
    try {
      const raw = await c.req.text();
      const body = JSON.parse(raw) as unknown;
      // An event of a kind this receiver does not read (SessionStart, PostToolUseFailure…)
      // is answered and dropped, and is no refusal.
      const name = (body as { hook_event_name?: unknown } | null)?.hook_event_name;
      if (typeof name === 'string' && !(hookEvents as readonly string[]).includes(name)) {
        return done();
      }
      event = readHookEvent(body);
    } catch {
      event = null;
    }
    if (!event) {
      deps.hookRefusals.record(workspaceId);
      return refuse(c, 'not a hook event this receiver reads');
    }
    c.set('caller', caller);
    try {
      await receiveHookEvent(contextOf(c, deps), event);
    } catch (error) {
      deps.hookRefusals.record(workspaceId);
      return refuse(
        c,
        error instanceof HttpError
          ? `${error.code}${error.rule ? ` ${error.rule}` : ''}`
          : 'internal',
      );
    }
    return done();
  });
}
