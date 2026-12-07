import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssistantProvider as ProviderKind } from '@turnkeel/protocol';
import type { HostClient, HostResponse } from './address.js';
import {
  STREAM_MAX_BYTES,
  STREAM_MAX_EVENT_BYTES,
  STREAM_MAX_LINE_BYTES,
  TEST_MAX_BYTES,
  TEST_MAX_MODEL_NAME,
  TEST_MAX_MODELS,
} from './limits.js';

/*
 * The provider interface and its two adapters. Both use the server's own HTTP client of
 * `address.ts`, with a
 * streamed answer, and no vendor SDK. Each sends the instruction, the data, the model's
 * name and the output limit, and nothing that tells who asks: no `user` field, no
 * referrer or title header, one fixed user agent. The interface has no place for
 * tool definitions, so no adapter can send one.
 *
 * Checked against the providers' documentation when this was built:
 * - Anthropic: `POST /v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`,
 *   `system`, `messages`, `max_tokens` and `stream: true`; the stream's `message_start`
 *   carries the input tokens, `content_block_delta` with `text_delta` the text, and
 *   `message_delta` the output tokens and the stop reason. `GET /v1/models` lists models
 *   as `data[].id`.
 * - OpenAI chat API (OpenAI, OpenRouter, Ollama, LM Studio): `POST <base>/chat/completions`
 *   with `Authorization: Bearer`, `messages`, `max_tokens`, `stream: true` and
 *   `stream_options.include_usage`; each chunk's `choices[0].delta.content` is text, the
 *   last chunk carries `usage`; `GET <base>/models` lists models as `data[].id`.
 */

/** What a provider answered when it was not a success: its status, and nothing of its words. */
export class ProviderRefusedError extends Error {
  override readonly name = 'ProviderRefusedError';
  readonly status: number | undefined;
  constructor(status?: number) {
    super(status === undefined ? 'The provider refused.' : `The provider answered ${status}.`);
    this.status = status;
  }
}

export interface GenerateRequest {
  /** The fixed instruction of the feature, from `prompts.ts`. */
  instruction: string;
  /** The item's text, already between its markers (`frame.ts`). */
  data: string;
  maxOutputTokens: number;
  signal: AbortSignal;
}

/** A piece of an answer: text, the token counts, or that the provider stopped at its length limit. */
export interface GeneratePiece {
  text?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  cutAtLimit?: boolean;
}

export interface AssistantProvider {
  listModels(signal: AbortSignal): Promise<string[]>;
  generate(request: GenerateRequest): AsyncIterable<GeneratePiece>;
}

export interface ProviderSettings {
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  /** The key, decrypted in memory for this request, or null for a provider that needs none. */
  apiKey: string | null;
}

function serverVersion(): string {
  let folder = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')) as {
        name?: string;
        version?: string;
      };
      if (manifest.name === '@turnkeel/server' && manifest.version) return manifest.version;
    } catch {
      // Not here; look one folder up.
    }
    folder = path.dirname(folder);
  }
  return '0.0.0';
}

/** The one user agent every request to a model host carries. */
export const USER_AGENT = `Turnkeel/${serverVersion()}`;

/** A URL under the base URL: `https://api.openai.com/v1` and `models` give `.../v1/models`. */
export function under(baseUrl: string, part: string): URL {
  return new URL(`${baseUrl.replace(/\/+$/, '')}/${part}`);
}

/** Reads at most `max` bytes of an answer and closes it after. */
async function readCapped(response: HostResponse, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      const room = max - size;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(chunk.length, room);
      if (size >= max) break;
    }
  } finally {
    response.close();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A success, or a refusal that keeps nothing of the answer but its status. */
function expectSuccess(response: HostResponse): void {
  if (response.status >= 200 && response.status < 300) return;
  response.close();
  throw new ProviderRefusedError(response.status);
}

/** The model names of a list answer: `data[].id`, at most 200, each cut to 200 characters. */
export function modelNamesOf(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProviderRefusedError();
  }
  const data = (parsed as { data?: unknown }).data;
  if (!Array.isArray(data)) throw new ProviderRefusedError();
  const names: string[] = [];
  for (const entry of data) {
    const id = (entry as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || id === '') continue;
    names.push(id.slice(0, TEST_MAX_MODEL_NAME));
    if (names.length >= TEST_MAX_MODELS) break;
  }
  return names;
}

const LF = 0x0a;
const CR = 0x0d;

/** The first CR or LF in `chunk` from `from` on, or -1. Only the bytes given are looked at. */
function lineBreakIn(chunk: Buffer, from: number): number {
  for (let i = from; i < chunk.length; i += 1) {
    const byte = chunk[i];
    if (byte === LF || byte === CR) return i;
  }
  return -1;
}

/**
 * The server-sent events of an answer, as `{ event, data }`, read within bounds: at
 * most `STREAM_MAX_BYTES` in all, a line and an event of at most 64 KB each. Past any of
 * them the provider is taken to have refused, and nothing more is read. A line break is
 * looked for only in the bytes that arrived since the last one, so a long line sent in
 * small pieces costs no more than its length.
 */
export async function* serverSentEvents(
  body: AsyncIterable<Buffer>,
  limits: { total: number; line: number; event: number } = {
    total: STREAM_MAX_BYTES,
    line: STREAM_MAX_LINE_BYTES,
    event: STREAM_MAX_EVENT_BYTES,
  },
): AsyncGenerator<{ event: string; data: string }> {
  const decoder = new TextDecoder();
  let total = 0;
  /** The bytes of the line that has no break yet. */
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  /** The last line ended with CR, so an LF at the start of the next bytes belongs to it. */
  let afterCr = false;
  let event = '';
  let data: string[] = [];
  let eventBytes = 0;

  const flush = function* () {
    if (data.length > 0) yield { event: event || 'message', data: data.join('\n') };
    event = '';
    data = [];
    eventBytes = 0;
  };
  const lineOf = function* (bytes: Buffer) {
    const line = decoder.decode(bytes);
    if (line === '') {
      yield* flush();
      return;
    }
    if (line.startsWith(':')) return; // A comment.
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') {
      eventBytes += bytes.length;
      if (eventBytes > limits.event) throw new ProviderRefusedError();
      data.push(value);
    }
  };

  for await (const chunk of body) {
    total += chunk.length;
    if (total > limits.total) throw new ProviderRefusedError();
    let start = 0;
    if (afterCr && chunk.length > 0) {
      if (chunk[0] === LF) start = 1;
      afterCr = false;
    }
    let found = lineBreakIn(chunk, start);
    while (found !== -1) {
      const piece = chunk.subarray(start, found);
      if (pendingBytes + piece.length > limits.line) throw new ProviderRefusedError();
      const line = pending.length === 0 ? piece : Buffer.concat([...pending, piece]);
      pending = [];
      pendingBytes = 0;
      yield* lineOf(line);
      start = found + 1;
      if (chunk[found] === CR) {
        if (start < chunk.length) {
          if (chunk[start] === LF) start += 1;
        } else afterCr = true;
      }
      found = lineBreakIn(chunk, start);
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      pendingBytes += rest.length;
      if (pendingBytes > limits.line) throw new ProviderRefusedError();
      pending.push(rest);
    }
  }
  if (pendingBytes > 0) yield* lineOf(Buffer.concat(pending));
  yield* flush();
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The largest count the server keeps: what a 32-bit integer column holds. */
const MAX_COUNT = 2 ** 31 - 1;

/** A token count the provider reported: a whole number from 0 to 2^31-1, or nothing. */
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT
    ? value
    : undefined;

/** The `anthropic` adapter: the Anthropic Messages API. */
export function anthropicProvider(
  settings: ProviderSettings,
  client: HostClient,
): AssistantProvider {
  const headers = (): Record<string, string> => ({
    'user-agent': USER_AGENT,
    'anthropic-version': '2023-06-01',
    accept: 'application/json',
    ...(settings.apiKey === null ? {} : { 'x-api-key': settings.apiKey }),
  });
  return {
    async listModels(signal) {
      const response = await client.request({
        url: under(settings.baseUrl, 'v1/models?limit=1000'),
        method: 'GET',
        headers: headers(),
        signal,
      });
      expectSuccess(response);
      return modelNamesOf(await readCapped(response, TEST_MAX_BYTES));
    },
    async *generate(request) {
      const response = await client.request({
        url: under(settings.baseUrl, 'v1/messages'),
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({
          model: settings.model,
          max_tokens: request.maxOutputTokens,
          system: request.instruction,
          messages: [{ role: 'user', content: request.data }],
          stream: true,
        }),
        signal: request.signal,
      });
      expectSuccess(response);
      try {
        for await (const message of serverSentEvents(response.body)) {
          const value = parseJson(message.data);
          if (!value) continue;
          switch (value.type) {
            case 'message_start': {
              const usage = (value.message as { usage?: Record<string, unknown> } | undefined)
                ?.usage;
              const inputTokens = count(usage?.input_tokens);
              if (inputTokens !== undefined) yield { usage: { inputTokens } };
              break;
            }
            case 'content_block_delta': {
              const delta = value.delta as { type?: unknown; text?: unknown } | undefined;
              if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
                yield { text: delta.text };
              }
              break;
            }
            case 'message_delta': {
              const usage = value.usage as Record<string, unknown> | undefined;
              const outputTokens = count(usage?.output_tokens);
              if (outputTokens !== undefined) yield { usage: { outputTokens } };
              const delta = value.delta as { stop_reason?: unknown } | undefined;
              if (delta?.stop_reason === 'max_tokens') yield { cutAtLimit: true };
              break;
            }
            case 'error':
              throw new ProviderRefusedError();
            default:
              break;
          }
        }
      } finally {
        response.close();
      }
    },
  };
}

/** The `openai-compatible` adapter: the OpenAI chat API at a base URL. */
export function openAiCompatibleProvider(
  settings: ProviderSettings,
  client: HostClient,
): AssistantProvider {
  const headers = (): Record<string, string> => ({
    'user-agent': USER_AGENT,
    accept: 'application/json',
    ...(settings.apiKey === null ? {} : { authorization: `Bearer ${settings.apiKey}` }),
  });
  return {
    async listModels(signal) {
      const response = await client.request({
        url: under(settings.baseUrl, 'models'),
        method: 'GET',
        headers: headers(),
        signal,
      });
      expectSuccess(response);
      return modelNamesOf(await readCapped(response, TEST_MAX_BYTES));
    },
    async *generate(request) {
      const response = await client.request({
        url: under(settings.baseUrl, 'chat/completions'),
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({
          model: settings.model,
          messages: [
            { role: 'system', content: request.instruction },
            { role: 'user', content: request.data },
          ],
          max_tokens: request.maxOutputTokens,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: request.signal,
      });
      expectSuccess(response);
      try {
        for await (const message of serverSentEvents(response.body)) {
          if (message.data.trim() === '[DONE]') break;
          const value = parseJson(message.data);
          if (!value) continue;
          if (value.error !== undefined) throw new ProviderRefusedError();
          const choice = (
            value.choices as
              { delta?: { content?: unknown }; finish_reason?: unknown }[] | undefined
          )?.[0];
          const content = choice?.delta?.content;
          if (typeof content === 'string' && content !== '') yield { text: content };
          if (choice?.finish_reason === 'length') yield { cutAtLimit: true };
          const usage = value.usage as Record<string, unknown> | null | undefined;
          if (usage) {
            const inputTokens = count(usage.prompt_tokens);
            const outputTokens = count(usage.completion_tokens);
            yield {
              usage: {
                ...(inputTokens === undefined ? {} : { inputTokens }),
                ...(outputTokens === undefined ? {} : { outputTokens }),
              },
            };
          }
        }
      } finally {
        response.close();
      }
    },
  };
}

/** The adapter for a provider kind. */
export function providerFor(settings: ProviderSettings, client: HostClient): AssistantProvider {
  return settings.kind === 'anthropic'
    ? anthropicProvider(settings, client)
    : openAiCompatibleProvider(settings, client);
}
