import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * A stub model provider for the tests. A small
 * HTTP server on a loopback port that speaks both APIs the adapters use, the Anthropic
 * Messages API and the OpenAI chat API, and records every request it gets. No test calls a
 * real provider. Nothing here is used when Turnkeel runs.
 *
 * - `anthropicUrl` is the base URL for the `anthropic` adapter, `openAiUrl` (with `/v1`)
 *   for `openai-compatible`.
 * - `next(...)` says what the next generating or listing request gets: an answer in
 *   pieces, a status, a stall, a closed connection or a redirect. With nothing queued a
 *   request gets the default answer.
 * - `requests` is everything it received, for the assertions about what is sent
 *   and that nothing was.
 */

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
  /** The body as JSON, or null when it is none. */
  readonly json: Record<string, unknown> | null;
}

export type StubBehaviour =
  | {
      kind: 'answer';
      /** The text, in the pieces it is sent in. */
      pieces: string[];
      inputTokens?: number;
      outputTokens?: number;
      /** Milliseconds between pieces. */
      delayMs?: number;
      /** Says that the provider stopped at its length limit. */
      cutAtLimit?: boolean;
      /** After the pieces, send nothing more and keep the connection open. */
      stallAfter?: boolean;
    }
  | { kind: 'models'; names: string[] }
  | { kind: 'status'; status: number; body?: string }
  | { kind: 'stall' }
  | { kind: 'close' }
  | { kind: 'redirect'; location: string }
  /**
   * A hostile stream: a success that then sends `bytes` bytes as fast as the reader
   * takes them. `lines` is short `data:` lines with no blank line between them, `event` one
   * `data:` line that never ends, `noBreak` bytes with no line break at all.
   */
  | { kind: 'flood'; shape: 'lines' | 'event' | 'noBreak'; bytes: number };

export interface StubProvider {
  /** `http://127.0.0.1:<port>`: the `anthropic` adapter's base URL. */
  readonly anthropicUrl: string;
  /** `http://127.0.0.1:<port>/v1`: the `openai-compatible` adapter's base URL. */
  readonly openAiUrl: string;
  readonly port: number;
  /** Every request received, oldest first. */
  readonly requests: RecordedRequest[];
  /** How many connections were opened to it, requests or not. */
  connections(): number;
  /** Queues what the next generating or listing request gets. */
  next(...behaviours: StubBehaviour[]): void;
  /** The requests that asked for an answer. */
  generations(): RecordedRequest[];
  /** How many bytes the last `flood` wrote before its reader stopped taking them. */
  floodBytes(): number;
  stop(): Promise<void>;
}

export const STUB_MODELS = ['stub-small', 'stub-large'];
export const STUB_ANSWER = ['The card waits on ', 'Party A. ', 'Person A added the last line.'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function anthropicPieces(behaviour: Extract<StubBehaviour, { kind: 'answer' }>): string[] {
  const event = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    event('message_start', {
      type: 'message_start',
      message: { id: 'msg_stub', usage: { input_tokens: behaviour.inputTokens ?? 812 } },
    }),
    event('content_block_start', { type: 'content_block_start', index: 0 }),
    ...behaviour.pieces.map((text) =>
      event('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      }),
    ),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: behaviour.cutAtLimit ? 'max_tokens' : 'end_turn' },
      usage: { output_tokens: behaviour.outputTokens ?? 96 },
    }),
    event('message_stop', { type: 'message_stop' }),
  ];
}

function openAiPieces(behaviour: Extract<StubBehaviour, { kind: 'answer' }>): string[] {
  const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const chunk = (delta: unknown, finish: string | null = null) =>
    data({ id: 'chatcmpl-stub', choices: [{ index: 0, delta, finish_reason: finish }] });
  return [
    chunk({ role: 'assistant', content: '' }),
    ...behaviour.pieces.map((content) => chunk({ content })),
    chunk({}, behaviour.cutAtLimit ? 'length' : 'stop'),
    data({
      id: 'chatcmpl-stub',
      choices: [],
      usage: {
        prompt_tokens: behaviour.inputTokens ?? 812,
        completion_tokens: behaviour.outputTokens ?? 96,
      },
    }),
    'data: [DONE]\n\n',
  ];
}

function floodChunk(shape: 'lines' | 'event' | 'noBreak'): Buffer {
  const size = 64 * 1024;
  if (shape === 'lines') {
    const line = 'data: {"choices":[{"delta":{}}]}\n';
    return Buffer.from(line.repeat(Math.ceil(size / line.length)));
  }
  return Buffer.alloc(size, 'a');
}

export async function startStubProvider(): Promise<StubProvider> {
  const requests: RecordedRequest[] = [];
  let flooded = 0;
  const queue: StubBehaviour[] = [];
  const open = new Set<ServerResponse>();

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    let json: Record<string, unknown> | null;
    try {
      json = body === '' ? null : (JSON.parse(body) as Record<string, unknown>);
    } catch {
      json = null;
    }
    const path = request.url ?? '/';
    requests.push({ method: request.method ?? 'GET', path, headers: request.headers, body, json });

    const listing = request.method === 'GET' && /\/v1\/models(\?|$)/.test(path);
    const anthropic = request.method === 'POST' && path === '/v1/messages';
    const openAi = request.method === 'POST' && path === '/v1/chat/completions';
    if (!listing && !anthropic && !openAi) {
      response.writeHead(404).end();
      return;
    }
    const behaviour: StubBehaviour =
      queue.shift() ??
      (listing ? { kind: 'models', names: STUB_MODELS } : { kind: 'answer', pieces: STUB_ANSWER });

    switch (behaviour.kind) {
      case 'status':
        response.writeHead(behaviour.status, { 'content-type': 'application/json' });
        response.end(behaviour.body ?? '{"error":{"message":"stub refusal"}}');
        return;
      case 'redirect':
        response.writeHead(302, { location: behaviour.location }).end();
        return;
      case 'close':
        request.socket.destroy();
        return;
      case 'stall':
        open.add(response);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        return;
      case 'flood': {
        open.add(response);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        flooded = 0;
        if (behaviour.shape === 'event') {
          response.write('data: ');
          flooded += 6;
        }
        const chunk = floodChunk(behaviour.shape);
        while (flooded < behaviour.bytes && !response.destroyed) {
          flooded += chunk.length;
          if (!response.write(chunk)) {
            await new Promise<void>((resolve) => {
              const done = () => {
                response.off('drain', done);
                response.off('close', done);
                resolve();
              };
              response.on('drain', done);
              response.on('close', done);
            });
          }
        }
        response.end();
        open.delete(response);
        return;
      }
      case 'models':
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ data: behaviour.names.map((id) => ({ id, object: 'model' })) }),
        );
        return;
      case 'answer': {
        if (listing) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ data: STUB_MODELS.map((id) => ({ id })) }));
          return;
        }
        open.add(response);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const pieces = anthropic ? anthropicPieces(behaviour) : openAiPieces(behaviour);
        // With stallAfter, stop before the closing events, so only the text was sent.
        const sent = behaviour.stallAfter
          ? pieces.slice(0, (anthropic ? 2 : 1) + behaviour.pieces.length)
          : pieces;
        for (const piece of sent) {
          if (response.destroyed) return;
          response.write(piece);
          if (behaviour.delayMs) await sleep(behaviour.delayMs);
        }
        if (behaviour.stallAfter) return;
        response.end();
        open.delete(response);
        return;
      }
    }
  };

  const server = http.createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  });
  let connections = 0;
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    anthropicUrl: `http://127.0.0.1:${port}`,
    openAiUrl: `http://127.0.0.1:${port}/v1`,
    port,
    requests,
    connections: () => connections,
    next: (...behaviours) => void queue.push(...behaviours),
    generations: () => requests.filter((entry) => entry.method === 'POST'),
    floodBytes: () => flooded,
    async stop() {
      for (const response of open) response.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
