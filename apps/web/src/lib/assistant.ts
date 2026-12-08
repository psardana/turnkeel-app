import { queryOptions } from '@tanstack/react-query';
import {
  assistantSettingsSchema,
  assistantStateSchema,
  draftDeltaSchema,
  draftDoneSchema,
  draftErrorSchema,
  draftStartSchema,
  testAssistantResponseSchema,
  type AssistantProvider,
  type DraftDone,
  type DraftStart,
  type StartDraftRequest,
  type TestAssistantRequest,
  type UpdateAssistantSettingsRequest,
} from '@turnkeel/protocol';
import { useSyncExternalStore } from 'react';
import { api, apiResponse, ApiError, errorMessage, seg } from '@/lib/api';
import { keys } from '@/lib/queries';
import { messages } from '@/messages';

/*
 * The assistant in the page: its state and settings, Test connection, and the
 * suggestions. A suggestion is kept in this browser tab, in memory, for the person who
 * asked, until it is accepted or discarded; leaving the line keeps it, and signing out or
 * closing the tab drops it. The server keeps no copy.
 */

export const assistantStateQuery = (ws: string) =>
  queryOptions({
    queryKey: keys.assistant(ws),
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/assistant`, assistantStateSchema, { signal }),
    // Read again when the tab is shown again.
    refetchOnWindowFocus: 'always',
  });

export const assistantSettingsQuery = (ws: string) =>
  queryOptions({
    queryKey: keys.assistantSettings(ws),
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/assistant/settings`, assistantSettingsSchema, { signal }),
  });

export function saveAssistantSettings(ws: string, body: UpdateAssistantSettingsRequest) {
  return api('PUT', `/workspaces/${seg(ws)}/assistant/settings`, assistantSettingsSchema, { body });
}

export function testAssistant(ws: string, body: TestAssistantRequest) {
  return api('POST', `/workspaces/${seg(ws)}/assistant/test`, testAssistantResponseSchema, {
    body,
  });
}

/** The presets of the settings page: each fills the provider and the base URL, nothing else. */
export const presets = [
  { id: 'anthropic', provider: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  { id: 'openai', provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' },
  { id: 'openrouter', provider: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'ollama', provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' },
  { id: 'other', provider: 'openai-compatible', baseUrl: '' },
] as const satisfies readonly {
  id: keyof typeof messages.assistant.presets;
  provider: AssistantProvider;
  baseUrl: string;
}[];

export type PresetId = (typeof presets)[number]['id'];

/** The preset a provider and base URL match, or Other. */
export function presetOf(provider: AssistantProvider | null, baseUrl: string | null): PresetId {
  return (
    presets.find(
      (preset) =>
        preset.provider === provider && preset.baseUrl === baseUrl && preset.id !== 'other',
    )?.id ?? 'other'
  );
}

/**
 * What a base URL is, read from its text as the server reads it (`hostKind`), so
 * the sentence about where the text goes changes as it is typed. Null for no URL yet.
 */
export function hostOfText(
  text: string,
): { host: string; kind: 'this_machine' | 'private' | 'other' } | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.host.toLowerCase();
  const name = url.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (name === 'localhost' || name.endsWith('.localhost') || name === '::1') {
    return { host, kind: 'this_machine' };
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(name);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return { host, kind: 'this_machine' };
    if (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { host, kind: 'private' };
    }
  }
  if (/^f[cd][0-9a-f]{0,2}:/.test(name)) return { host, kind: 'private' };
  return { host, kind: 'other' };
}

/**
 * Whether a suggestion holds a web address: a link with a scheme, an address
 * that starts with `www.`, or a Markdown link, any of which can be live once the text is in
 * a field that is drawn as Markdown.
 */
export function holdsWebAddress(text: string): boolean {
  return /\b[a-z][a-z0-9+.-]*:\/\/\S|\bwww\.\S|\]\([^)]*\)|\bmailto:/i.test(text);
}

// --- Suggestions ---------------------------------------------------------------------

export type FailureKind =
  'notSetUp' | 'refused' | 'timedOut' | 'interrupted' | 'overCap' | 'busy' | 'other';

export interface Suggestion {
  readonly phase: 'asking' | 'writing' | 'ready' | 'failed';
  readonly text: string;
  readonly start: DraftStart | null;
  readonly done: DraftDone | null;
  /**
   * Why the text is not the whole answer, when it is not: stopped by the person, cut at the
   * provider's or the server's length limit, cut to what the field holds, or timed out.
   */
  readonly incomplete: 'stopped' | 'cut' | 'fit' | 'timed_out' | null;
  readonly failure: { kind: FailureKind; message: string } | null;
  /** The text as the person edited it, or null while it is the answer as it came. */
  readonly edited: string | null;
  readonly editing: boolean;
  readonly accepting: boolean;
  /** The server's sentence when Accept was refused; the suggestion stays. */
  readonly acceptError: string | null;
  /** The box takes focus on its label when it next draws: a control or Ask again was pressed. */
  readonly focusRequested: boolean;
  /** When the call ended, on the clock of `suggestionClock`, or null while it runs. */
  readonly endedAt: number | null;
}

interface Entry {
  suggestion: Suggestion;
  abort: AbortController | null;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;
let clock = 0;

/**
 * A counter that moves on when a call ends. A box that was drawn before a call ended
 * says so in its status line; one drawn after says nothing.
 */
export function suggestionClock(): number {
  return clock;
}

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

function set(key: string, patch: Partial<Suggestion>) {
  const entry = entries.get(key);
  if (!entry) return;
  const ends =
    (patch.phase === 'ready' || patch.phase === 'failed') && entry.suggestion.endedAt === null;
  if (ends) clock += 1;
  entry.suggestion = { ...entry.suggestion, ...patch, ...(ends ? { endedAt: clock } : {}) };
  emit();
}

/** The key of one control's suggestion: the person, the workspace, the feature and the item. */
export function suggestionKey(
  userId: string,
  ws: string,
  feature: StartDraftRequest['feature'],
  subjectId: string,
): string {
  return [userId.toLowerCase(), ws, feature, subjectId.toLowerCase()].join('|');
}

/** The suggestion of a control, kept while the tab lives. */
export function useSuggestion(key: string): Suggestion | null {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return entries.get(key)?.suggestion ?? null;
}

const empty: Suggestion = {
  phase: 'asking',
  text: '',
  start: null,
  done: null,
  incomplete: null,
  failure: null,
  edited: null,
  editing: false,
  accepting: false,
  acceptError: null,
  focusRequested: true,
  endedAt: null,
};

const failures = {
  refused: () => ({ kind: 'refused' as const, message: messages.assistant.failure.refused }),
  timedOut: () => ({ kind: 'timedOut' as const, message: messages.assistant.failure.timedOut }),
  interrupted: () => ({
    kind: 'interrupted' as const,
    message: messages.assistant.failure.interrupted,
  }),
};

function failureOf(error: unknown): { kind: FailureKind; message: string } {
  if (error instanceof ApiError) {
    if (error.code === 'assistant_unavailable')
      return { kind: 'notSetUp', message: messages.assistant.failure.notSetUp };
    if (error.code === 'assistant_cap_reached')
      return { kind: 'overCap', message: messages.assistant.failure.overCap };
    if (error.code === 'assistant_busy')
      return { kind: 'busy', message: messages.assistant.failure.busy };
  }
  return { kind: 'other', message: errorMessage(error) };
}

/** Reads the events of a draft's stream as they arrive. */
async function* readEvents(response: Response): AsyncGenerator<{ event: string; data: unknown }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length > 0) yield { event, data: JSON.parse(data.join('\n')) as unknown };
      end = buffer.indexOf('\n\n');
    }
  }
}

/**
 * Asks for a draft (`POST /workspaces/:ws/assistant/drafts`) and keeps what arrives under
 * `key`. Asking again discards the suggestion that was there. `onUnavailable` runs after a
 * 409, so the page reads the assistant's state again and hides its controls.
 */
export function askForDraft(
  key: string,
  ws: string,
  request: StartDraftRequest,
  onUnavailable: () => void,
): void {
  entries.get(key)?.abort?.abort();
  const abort = new AbortController();
  entries.set(key, { suggestion: empty, abort });
  emit();
  const mine = () => entries.get(key)?.abort === abort;
  void (async () => {
    let response: Response;
    try {
      response = await apiResponse('POST', `/workspaces/${seg(ws)}/assistant/drafts`, {
        body: request,
        signal: abort.signal,
      });
    } catch (error) {
      if (!mine()) return;
      if (error instanceof ApiError && error.code === 'assistant_unavailable') onUnavailable();
      set(key, { phase: 'failed', failure: failureOf(error) });
      return;
    }
    let text = '';
    let ended = false;
    try {
      for await (const message of readEvents(response)) {
        if (!mine()) return;
        if (message.event === 'start') {
          // Still asking: the box says so until the first piece of text arrives.
          set(key, { start: draftStartSchema.parse(message.data) });
        } else if (message.event === 'delta') {
          const piece = draftDeltaSchema.parse(message.data).text;
          if (piece === '') continue;
          text += piece;
          set(key, { phase: 'writing', text });
        } else if (message.event === 'done') {
          const done = draftDoneSchema.parse(message.data);
          ended = true;
          set(key, {
            phase: 'ready',
            done,
            incomplete:
              done.outcome === 'timed_out'
                ? 'timed_out'
                : done.cutToFit
                  ? 'fit'
                  : done.truncated
                    ? 'cut'
                    : null,
          });
        } else if (message.event === 'error') {
          const { code } = draftErrorSchema.parse(message.data);
          ended = true;
          set(key, {
            phase: 'failed',
            text: '',
            failure:
              code === 'timed_out'
                ? failures.timedOut()
                : code === 'interrupted'
                  ? failures.interrupted()
                  : failures.refused(),
          });
        }
      }
    } catch {
      if (!mine()) return;
      const current = entries.get(key)?.suggestion;
      // Stopped by the person: what arrived stays, marked as incomplete.
      if (abort.signal.aborted && current && current.text !== '') {
        set(key, { phase: 'ready', incomplete: 'stopped' });
        return;
      }
      set(key, { phase: 'failed', text: '', failure: failures.interrupted() });
      return;
    }
    // The stream ended with neither done nor error: the server stopped, or the connection
    // went. The page says so with the sentence of an interrupted call.
    if (mine() && !ended) set(key, { phase: 'failed', text: '', failure: failures.interrupted() });
  })();
}

/** Stop: ends a call that is still writing. What arrived stays, marked as incomplete. */
export function stopDraft(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entry.abort?.abort();
  if (entry.suggestion.text === '') {
    entries.delete(key);
    emit();
    return;
  }
  set(key, { phase: 'ready', incomplete: 'stopped' });
}

/** Changes what the box shows: editing, the edited text, the state of Accept. */
export function updateSuggestion(key: string, patch: Partial<Suggestion>): void {
  set(key, patch);
}

/** Discard: drops the suggestion. Nothing was written, so nothing is undone. */
export function discardSuggestion(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entry.abort?.abort();
  entries.delete(key);
  emit();
}

/** Drops every suggestion of the tab: at sign-out. */
export function clearSuggestions(): void {
  for (const entry of entries.values()) entry.abort?.abort();
  entries.clear();
  emit();
}

/** The text Accept and Copy use: the edited one, or the answer as it came. */
export const textOf = (suggestion: Suggestion) => suggestion.edited ?? suggestion.text;
