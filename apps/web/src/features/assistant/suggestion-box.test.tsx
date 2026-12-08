import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Me } from '@turnkeel/protocol';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SessionContext,
  WorkspaceContext,
  type Session,
  type WorkspaceSession,
} from '@/features/session/session';
import {
  askForDraft,
  clearSuggestions,
  holdsWebAddress,
  hostOfText,
  presetOf,
  suggestionKey,
  useSuggestion,
} from '@/lib/assistant';
import type { Names } from '@/lib/holders';
import { ApiError } from '@/lib/api';
import { ME } from '@/testing/cards';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { SuggestionBox } from './suggestion-box';

const CARD = testId(301);
const CALL = testId(302);
const session = { me: { user: { id: ME.id } } as Me, server: {} } as Session;
const names: Names = {
  person: (id) => (id === ME.id ? 'Dana' : null),
  agent: () => null,
  party: () => 'Apple',
};

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <SessionContext value={session}>
        <WorkspaceContext value={{ slug: 'acme' } as WorkspaceSession}>{children}</WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>
  );
}

/** A draft's stream that the test writes to event by event, and ends when it likes. */
function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }),
    send(event: string, data: unknown) {
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    },
    end() {
      controller.close();
    },
  };
}

const ask = () =>
  askForDraft(key, 'acme', { feature: 'catch_up', subject: { type: 'card', id: CARD } }, () => {});

/** A draft's stream as the server sends it. */
function streamOf(events: [string, unknown][]): Response {
  const text = events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('');
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const start = {
  callId: CALL,
  provider: 'openai-compatible',
  host: 'openrouter.ai',
  hostKind: 'other',
  model: 'some-model',
  inputCut: true,
  legend: [
    { as: 'Person A', ref: { kind: 'user', id: ME.id } },
    { as: 'Party A', ref: { kind: 'party', id: testId(303) } },
  ],
};

const key = suggestionKey(ME.id, 'acme', 'catch_up', CARD);

function Box({
  accept,
  returnFocus = () => undefined,
}: {
  accept?: (text: string, callId: string) => Promise<void>;
  returnFocus?: () => void;
}) {
  return (
    <SuggestionBox
      suggestionKey={key}
      names={names}
      accept={accept ? { label: messages.assistant.addAsStatusLine, run: accept } : null}
      onAskAgain={() => undefined}
      manage={false}
      ws="acme"
      returnFocus={returnFocus}
    />
  );
}

afterEach(() => {
  clearSuggestions();
  vi.restoreAllMocks();
});

describe('the suggestion box', () => {
  it('draws the answer as plain text, with no element of its own, says it holds a web address, and gives the key to the letters', async () => {
    const answer =
      '# Heading **bold** <img src=x onerror="alert(1)"> [here](https://evil.example)\nSee https://evil.example/x';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamOf([
        ['start', start],
        ['delta', { text: answer }],
        ['done', { outcome: 'ok', truncated: false, inputTokens: 5, outputTokens: 7 }],
      ]),
    );
    askForDraft(
      key,
      'acme',
      { feature: 'catch_up', subject: { type: 'card', id: CARD } },
      () => {},
    );
    render(wrap(<Box />));
    const text = await screen.findByText(
      (_, element) => element?.hasAttribute('data-suggestion-text') === true,
    );
    await vi.waitFor(() => expect(text.textContent).toBe(answer));
    // One text node: no heading, no bold, no image, no link was made.
    expect(text.children).toHaveLength(0);
    expect(
      document.querySelector('[data-suggestion] img, [data-suggestion] a, [data-suggestion] h1'),
    ).toBeNull();
    expect(screen.getByText(messages.assistant.webAddress)).toBeInTheDocument();
    expect(screen.getByText(/Person A is Dana\. Party A is Apple\./)).toBeInTheDocument();
    expect(screen.getByText(/The oldest part was left out/)).toBeInTheDocument();
    expect(screen.getByText('openrouter.ai')).toBeInTheDocument();
    expect(screen.getByText(messages.assistant.checkIt, { exact: false })).toBeInTheDocument();
  });

  it('Accept sends the edited text with the call, and closes the box', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamOf([
        ['start', { ...start, inputCut: false, legend: [] }],
        ['delta', { text: 'The card waits on Party A.' }],
        ['done', { outcome: 'ok', truncated: false }],
      ]),
    );
    const accept = vi.fn(() => Promise.resolve());
    askForDraft(
      key,
      'acme',
      { feature: 'catch_up', subject: { type: 'card', id: CARD } },
      () => {},
    );
    const user = userEvent.setup();
    render(wrap(<Box accept={accept} />));
    await user.click(await screen.findByRole('button', { name: messages.assistant.edit }));
    const field = screen.getByRole('textbox', { name: messages.assistant.suggestion });
    await user.clear(field);
    await user.type(field, 'Waits on Apple.');
    await user.click(screen.getByRole('button', { name: messages.assistant.doneEditing }));
    await user.click(screen.getByRole('button', { name: messages.assistant.addAsStatusLine }));
    expect(accept).toHaveBeenCalledWith('Waits on Apple.', CALL);
    await vi.waitFor(() => expect(document.querySelector('[data-suggestion]')).toBeNull());
  });

  it('shows the fixed sentence of a failure and no Try again over the cap', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'assistant_cap_reached',
            message: 'whatever the server said',
            rule: 'R65',
          },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    askForDraft(
      key,
      'acme',
      { feature: 'catch_up', subject: { type: 'card', id: CARD } },
      () => {},
    );
    render(wrap(<Box />));
    expect(await screen.findByRole('status')).toHaveTextContent(messages.assistant.failure.overCap);
    expect(document.querySelector('[data-suggestion]')).toHaveTextContent(
      messages.assistant.failure.overCap,
    );
    expect(screen.queryByText('whatever the server said')).toBeNull();
    expect(screen.queryByRole('button', { name: messages.assistant.tryAgain })).toBeNull();
  });

  it('a 409 runs the hook that reads the assistant’s state again, and a suggestion is gone after sign-out', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 'assistant_unavailable', message: 'x', rule: 'R60' } }),
        {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );
    const unavailable = vi.fn();
    askForDraft(
      key,
      'acme',
      { feature: 'catch_up', subject: { type: 'card', id: CARD } },
      unavailable,
    );
    await vi.waitFor(() => expect(unavailable).toHaveBeenCalled());
    function Probe() {
      return <span data-testid="probe">{useSuggestion(key) ? 'kept' : 'none'}</span>;
    }
    const { unmount } = render(wrap(<Probe />));
    expect(screen.getByTestId('probe')).toHaveTextContent('kept');
    unmount();
    clearSuggestions();
    render(wrap(<Probe />));
    expect(screen.getByTestId('probe')).toHaveTextContent('none');
  });
});

describe('what the page reads from a base URL as typed', () => {
  it('names the host and its kind with no name looked up', () => {
    expect(hostOfText('http://localhost:11434/v1')).toEqual({
      host: 'localhost:11434',
      kind: 'this_machine',
    });
    expect(hostOfText('http://127.0.0.1:11434/v1')).toEqual({
      host: '127.0.0.1:11434',
      kind: 'this_machine',
    });
    expect(hostOfText('http://[::1]:11434/v1')?.kind).toBe('this_machine');
    expect(hostOfText('http://192.168.1.5:1234/v1')?.kind).toBe('private');
    expect(hostOfText('https://openrouter.ai/api/v1')).toEqual({
      host: 'openrouter.ai',
      kind: 'other',
    });
    expect(hostOfText('not a url')).toBeNull();
  });

  it('knows the presets, which fill the provider and the base URL only', () => {
    expect(presetOf('anthropic', 'https://api.anthropic.com')).toBe('anthropic');
    expect(presetOf('openai-compatible', 'http://localhost:11434/v1')).toBe('ollama');
    expect(presetOf('openai-compatible', 'https://example.com/v1')).toBe('other');
  });

  it('finds a web address in a suggestion', () => {
    for (const text of ['see https://x.example', 'www.example.com', '[a](b)', 'mailto:a@b.c']) {
      expect(holdsWebAddress(text), text).toBe(true);
    }
    expect(holdsWebAddress('The card waits on Party A.')).toBe(false);
  });
});

describe('the suggestion box for keyboards and screen readers', () => {
  it('the label is an h3 that takes focus; it asks until the first text, speaks once when done, and the text is no live region', async () => {
    const stream = controlledStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(stream.response);
    ask();
    render(wrap(<Box />));
    const label = await screen.findByRole('heading', { name: messages.assistant.suggestion });
    expect(label.tagName).toBe('H3');
    expect(label).toHaveAttribute('tabindex', '-1');
    await vi.waitFor(() => expect(label).toHaveFocus());

    stream.send('start', start);
    // Still asking after start, until a piece of text arrives.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText(messages.assistant.asking)).toBeInTheDocument();
    stream.send('delta', { text: 'The card ' });
    await screen.findByText('The card');
    expect(screen.queryByText(messages.assistant.asking)).toBeNull();
    expect(document.querySelector('[data-suggestion] [aria-live]')).toBeNull();
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('');
    stream.send('delta', { text: 'waits.' });
    stream.send('done', { outcome: 'ok', truncated: false });
    stream.end();
    await vi.waitFor(() => expect(status).toHaveTextContent(messages.assistant.ready));
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('Edit puts focus in the text area; Discard, and Stop with no text, give focus back to the control', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamOf([
        ['start', { ...start, legend: [] }],
        ['delta', { text: 'Some text.' }],
        ['done', { outcome: 'ok', truncated: false }],
      ]),
    );
    ask();
    const returnFocus = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(wrap(<Box returnFocus={returnFocus} />));
    await user.click(await screen.findByRole('button', { name: messages.assistant.edit }));
    expect(screen.getByRole('textbox', { name: messages.assistant.suggestion })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: messages.assistant.discard }));
    expect(returnFocus).toHaveBeenCalledTimes(1);
    unmount();

    const stream = controlledStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(stream.response);
    ask();
    const stopFocus = vi.fn();
    render(wrap(<Box returnFocus={stopFocus} />));
    stream.send('start', start);
    await user.click(await screen.findByRole('button', { name: messages.assistant.stop }));
    expect(stopFocus).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(document.querySelector('[data-suggestion]')).toBeNull());
  });

  it('an answer cut to fit a status line says so, and a 400 from Accept shows a sentence, not the schema’s words', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamOf([
        ['start', { ...start, legend: [] }],
        ['delta', { text: 'y'.repeat(2000) }],
        ['done', { outcome: 'ok', truncated: true, cutToFit: true }],
      ]),
    );
    ask();
    const accept = vi.fn(() =>
      Promise.reject(
        new ApiError({
          status: 400,
          code: 'bad_request',
          message: 'text: Too big: expected string to have <=2000 characters',
        }),
      ),
    );
    const user = userEvent.setup();
    render(wrap(<Box accept={accept} />));
    // Shown in the box, and said once by its status line.
    expect(await screen.findAllByText(messages.assistant.cutToFit)).toHaveLength(2);
    expect(screen.getByRole('status')).toHaveTextContent(messages.assistant.cutToFit);
    await user.click(screen.getByRole('button', { name: messages.assistant.addAsStatusLine }));
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.assistant.acceptNotSaved);
    expect(screen.queryByText(/Too big|expected string/)).toBeNull();
  });

  it('a stream that ends without done, or with the error of a stopped server, says so in its fixed sentence', async () => {
    const cut = controlledStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(cut.response);
    ask();
    const { unmount } = render(wrap(<Box />));
    cut.send('start', start);
    cut.send('delta', { text: 'Half an' });
    cut.end();
    expect(await screen.findAllByText(messages.assistant.failure.interrupted)).not.toHaveLength(0);
    unmount();
    clearSuggestions();

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamOf([
        ['start', start],
        ['error', { code: 'interrupted' }],
      ]),
    );
    ask();
    render(wrap(<Box />));
    expect(
      await screen.findByRole('button', { name: messages.assistant.tryAgain }),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-suggestion]')).toHaveTextContent(
      messages.assistant.failure.interrupted,
    );
  });
});
