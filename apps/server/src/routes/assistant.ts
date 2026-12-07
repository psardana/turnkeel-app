import {
  startDraftRequestSchema,
  testAssistantRequestSchema,
  updateAssistantSettingsRequestSchema,
  type DraftDone,
  type DraftError,
} from '@turnkeel/protocol';
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { AddressRefusedError } from '../assistant/address.js';
import { cleanAnswer } from '../assistant/frame.js';
import { OUTPUT_MAX_CHARS } from '../assistant/limits.js';
import { ProviderRefusedError } from '../assistant/providers.js';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { HttpError } from '../http/errors.js';
import { parseBody, readJson } from '../http/validate.js';
import { messages } from '../messages.js';
import {
  finishCall,
  generate,
  getAssistantSettings,
  getAssistantState,
  refuseAgentOnAssistant,
  startDraft,
  testAssistant,
  updateAssistantSettings,
  type CallEnd,
} from '../services/assistant.js';

/*
 * The assistant's four endpoints. All are for a person's
 * session; an agent token of the workspace is refused with 403 naming R61. No body of the
 * settings or the test is ever logged, and a draft's answer is streamed to the
 * request that asked for it and stored nowhere.
 *
 * | Route                                     | Action                     | Answer                   |
 * |-------------------------------------------|----------------------------|--------------------------|
 * | GET  /workspaces/:ws/assistant            | none (a person)            | AssistantState           |
 * | GET  /workspaces/:ws/assistant/settings   | assistant.manage           | AssistantSettings        |
 * | PUT  /workspaces/:ws/assistant/settings   | assistant.manage           | AssistantSettings        |
 * | POST /workspaces/:ws/assistant/test       | assistant.manage           | TestAssistantResponse    |
 * | POST /workspaces/:ws/assistant/drafts     | assistant.draft + feature  | text/event-stream        |
 */
export function assistantRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  const rt = deps.assistant;

  v1.get('/workspaces/:ws/assistant', async (c) =>
    c.json(await getAssistantState(contextOf(c, deps), rt, c.req.param('ws'))),
  );

  v1.get('/workspaces/:ws/assistant/settings', async (c) =>
    c.json(await getAssistantSettings(contextOf(c, deps), rt, c.req.param('ws'))),
  );

  // Each route refuses an agent token before it reads the body.
  v1.put('/workspaces/:ws/assistant/settings', async (c) => {
    const ctx = contextOf(c, deps);
    await refuseAgentOnAssistant(ctx, c.req.param('ws'), 'assistant.manage');
    const body = parseBody(updateAssistantSettingsRequestSchema, await readJson(c));
    return c.json(await updateAssistantSettings(ctx, rt, c.req.param('ws'), body));
  });

  v1.post('/workspaces/:ws/assistant/test', async (c) => {
    const ctx = contextOf(c, deps);
    await refuseAgentOnAssistant(ctx, c.req.param('ws'), 'assistant.manage');
    if (c.req.header('idempotency-key') !== undefined) {
      throw new HttpError('bad_request', messages.assistant.noIdempotencyKeyTest);
    }
    const body = parseBody(testAssistantRequestSchema, await readJson(c));
    c.header('Cache-Control', 'no-store');
    return c.json(await testAssistant(ctx, rt, c.req.param('ws'), body));
  });

  v1.post('/workspaces/:ws/assistant/drafts', async (c) => {
    const ctx = contextOf(c, deps);
    await refuseAgentOnAssistant(ctx, c.req.param('ws'), 'assistant.draft');
    if (c.req.header('idempotency-key') !== undefined) {
      throw new HttpError('bad_request', messages.assistant.noIdempotencyKey);
    }
    const body = parseBody(startDraftRequestSchema, await readJson(c));
    const call = await startDraft(ctx, rt, c.req.param('ws'), body);

    c.header('X-Accel-Buffering', 'no');
    const response = streamSSE(c, async (sse) => {
      const abort = new AbortController();
      let stoppedByPage = false;
      let timedOut = false;
      let shutDown = false;
      sse.onAbort(() => {
        stoppedByPage = true;
        abort.abort();
      });
      // Stopping the server ends the call and waits until it is recorded and the page
      // told.
      let settle!: () => void;
      const recorded = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const stopForShutdown = () => {
        shutDown = true;
        abort.abort();
        return recorded;
      };
      rt.running.add(stopForShutdown);
      const timeOut = () => {
        timedOut = true;
        abort.abort();
      };
      const total = setTimeout(timeOut, rt.timings.totalMs);
      let idle = setTimeout(timeOut, rt.timings.idleMs);
      const write = async (event: string, data: unknown) => {
        if (stoppedByPage) return;
        try {
          await sse.writeSSE({ event, data: JSON.stringify(data) });
        } catch {
          // The page has gone; the call is recorded all the same.
        }
      };

      let length = 0;
      let truncated = false;
      let cutToFit = false;
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let outcome: CallEnd['outcome'] = 'ok';
      let status: number | null = null;
      try {
        await write('start', call.start);
        for await (const piece of generate(call, abort.signal)) {
          if (piece.usage?.inputTokens !== undefined) inputTokens = piece.usage.inputTokens;
          if (piece.usage?.outputTokens !== undefined) outputTokens = piece.usage.outputTokens;
          if (piece.cutAtLimit) truncated = true;
          if (piece.text === undefined) continue;
          // The length limit: the server stops reading at 8,000 characters, or at what the
          // feature's field holds. A piece is cut to the room that is left before it
          // is cleaned, so a long piece costs no more than that room.
          const room = call.maxChars - length;
          const cut = piece.text.length > room;
          const text = cleanAnswer(cut ? piece.text.slice(0, room) : piece.text);
          length += text.length;
          if (text !== '') {
            // Only text counts as progress: bytes without any keep the call to its limits.
            clearTimeout(idle);
            idle = setTimeout(timeOut, rt.timings.idleMs);
            await write('delta', { text });
          }
          if (cut || length >= call.maxChars) {
            truncated = true;
            cutToFit = call.maxChars < OUTPUT_MAX_CHARS;
            break;
          }
        }
      } catch (error) {
        outcome = stoppedByPage
          ? 'stopped'
          : timedOut
            ? 'timed_out'
            : shutDown
              ? 'interrupted'
              : 'refused';
        if (error instanceof ProviderRefusedError) status = error.status ?? null;
        if (error instanceof AddressRefusedError) {
          deps.logger.warn(messages.log.assistantAddressRefused(ctx.requestId, 'draft'));
        }
      } finally {
        clearTimeout(total);
        clearTimeout(idle);
      }
      // A page that went away while the answer was complete still stopped nothing.
      if (outcome === 'ok' && stoppedByPage) outcome = 'stopped';

      try {
        await recordAndTell();
      } finally {
        rt.running.delete(stopForShutdown);
        settle();
      }

      async function recordAndTell() {
        const end: CallEnd = {
          outcome,
          truncated,
          textReturned: length > 0,
          inputTokens,
          outputTokens,
        };
        try {
          await finishCall(ctx, call, end);
        } catch (error) {
          deps.logger.error(
            messages.log.assistantCallFailed(ctx.requestId, call.row.feature, 'unrecorded', null),
            error instanceof Error ? new Error(error.name) : undefined,
          );
        }
        if (outcome !== 'ok' && outcome !== 'stopped') {
          deps.logger.warn(
            messages.log.assistantCallFailed(ctx.requestId, call.row.feature, outcome, status),
          );
        }

        if (outcome === 'ok' || (outcome === 'timed_out' && length > 0)) {
          const done: DraftDone = {
            outcome: outcome === 'ok' ? 'ok' : 'timed_out',
            truncated,
            ...(cutToFit ? { cutToFit: true as const } : {}),
            ...(inputTokens === null ? {} : { inputTokens }),
            ...(outputTokens === null ? {} : { outputTokens }),
          };
          await write('done', done);
        } else if (outcome === 'timed_out' || outcome === 'refused' || outcome === 'interrupted') {
          const error: DraftError = { code: outcome };
          await write('error', error);
        }
      }
    });
    // R71: an answer is never kept by a cache. Set on the answer, after the helper's own.
    response.headers.set('Cache-Control', 'no-store');
    return response;
  });
}
