import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionContext, WorkspaceContext, type Session } from '@/features/session/session';
import { clearSuggestions } from '@/lib/assistant';
import { abilitiesIn } from '@/lib/permissions';
import { testId } from '@/testing/events';
import {
  draftStream,
  meWith,
  mockApi,
  people,
  BUILDER,
  postView,
  SAM,
  WORKSPACE,
  type Sent,
} from '@/testing/review';
import { PostBlock } from './post-block';
import { patchOf, PostFormDialog } from './post-form';

/*
 * A post's block from the page's side: the buttons each role is
 * offered, Approve with the rev the person saw, the date line, the line about the
 * outbound webhook, and Draft in… with what its Accept clears.
 */

const CALL = testId(700);

// A checkbox in a form measures itself; jsdom has no ResizeObserver.
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoResize);
});

function show(
  view: PostView,
  options: {
    role?: WorkspaceRole;
    publisher?: boolean;
    assistant?: boolean;
    draft?: string;
    /** The post as someone else changed it: every PATCH on an older rev is refused with it. */
    changed?: PostView;
    /** The workspace is the demo's. */
    demo?: boolean;
    /** The people and agents `/people` answers with. */
    people?: typeof people;
  } = {},
) {
  const { role = 'owner', publisher = view.publisher, assistant = false } = options;
  const me: Me = meWith(role);
  if (options.demo) me.workspaces[0]!.workspace.demo = true;
  const sent: Sent[] = mockApi(
    (method, path, body) => {
      if (path.endsWith('/people')) return options.people ?? people;
      if (path.endsWith('/assistant')) {
        return assistant
          ? {
              available: true,
              host: 'example.com',
              hostKind: 'other',
              model: 'm',
              features: ['translate_post'],
            }
          : { available: false };
      }
      if (path.endsWith('/assistant/drafts'))
        return draftStream(CALL, options.draft ?? 'Öffne eine Notiz.');
      if (
        method === 'PATCH' &&
        options.changed &&
        (body as { rev: number }).rev < options.changed.post.rev
      ) {
        return new Response(
          JSON.stringify({
            error: { code: 'rev_mismatch', message: 'The post changed.' },
            current: options.changed,
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'PATCH') {
        return { ...view, post: { ...view.post, ...(body as object), rev: view.post.rev + 1 } };
      }
      if (method === 'POST') return { ...view, post: { ...view.post, status: 'approved' } };
      if (method === 'PUT') {
        return {
          ...view,
          post: {
            ...view.post,
            ...(body as { url: string }),
            postedUrl: (body as { url: string | null }).url,
          },
        };
      }
      return {};
    },
    (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionContext value={{ me, server: {} } as Session}>
        <WorkspaceContext
          value={{ entry: me.workspaces[0]!, slug: 'acme', abilities: abilitiesIn(me, WORKSPACE) }}
        >
          <PostBlock view={view} publisher={publisher} projectKey="APP" locales={['en', 'de']} />
        </WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  clearSuggestions();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The buttons a post's state and the viewer's role allow; the tracked link's Copy is always there. */
const buttonNames = () =>
  within(screen.getByRole('article'))
    .queryAllByRole('button')
    .filter(
      (button) => !button.closest('[data-tracked-link]') && !button.closest('[data-posted-link]'),
    )
    .map((button) => button.textContent);

describe('the buttons of a post, by role', () => {
  it('waits for approval: an Owner approves, edits and skips; a Member edits and skips; a Reviewer approves; a Viewer has none', async () => {
    const view = postView({ status: 'needs_ok' }, false);
    show(view, { role: 'owner' });
    await screen.findByRole('heading', { name: 'Export any note as a PDF' });
    expect(buttonNames()).toEqual(['Approve', 'Edit', 'Skip']);
    vi.restoreAllMocks();
    cleanup();

    show(view, { role: 'member' });
    expect(buttonNames()).toEqual(['Edit', 'Skip']);
    vi.restoreAllMocks();
    cleanup();

    show(view, { role: 'reviewer' });
    expect(buttonNames()).toEqual(['Approve']);
    vi.restoreAllMocks();
    cleanup();

    show(view, { role: 'viewer' });
    expect(buttonNames()).toEqual([]);
  });

  it('approved in a project without an outbound webhook: Mark posted and Copy text for a Member, no Approve', async () => {
    show(postView({ status: 'approved', approvedBy: { kind: 'user', id: SAM } }, false), {
      role: 'member',
    });
    await screen.findByRole('heading', { name: 'Export any note as a PDF' });
    expect(buttonNames()).toEqual(['Mark posted', 'Edit', 'Copy text', 'Skip']);
    expect(screen.getByText('Post it by hand, then mark it posted.')).toBeInTheDocument();
  });

  it('the link is shown with the post as part of what is sent, and no Open channel opens it', async () => {
    show(
      postView(
        {
          status: 'approved',
          manual: true,
          link: 'https://example.com/notes',
          approvedBy: { kind: 'user', id: SAM },
        },
        true,
      ),
      { role: 'member' },
    );
    await screen.findByRole('heading', { name: 'Export any note as a PDF' });
    expect(screen.getByText('Link in the post:')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://example.com/notes' })).toHaveAttribute(
      'href',
      'https://example.com/notes',
    );
    expect(screen.queryByRole('link', { name: /Open channel/ })).toBeNull();
    expect(buttonNames()).not.toContain('Open channel');
  });

  it('Approve sends the rev the person saw, and Try again on a failed post is the same endpoint', async () => {
    const user = userEvent.setup();
    const sent = show(postView({ status: 'needs_ok', rev: 7 }));
    await user.click(
      await screen.findByRole('button', { name: 'Approve: Export any note as a PDF' }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'POST',
      path: `/api/v1/posts/${testId(400)}/approve`,
      body: { rev: 7 },
    });
    vi.restoreAllMocks();
    cleanup();

    const again = show(
      postView({
        status: 'failed',
        rev: 9,
        approvedBy: { kind: 'user', id: SAM },
        error: 'The webhook did not answer.',
      }),
    );
    expect(screen.getByText('The webhook did not answer.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again: Export any note as a PDF' }));
    await waitFor(() => expect(again).toHaveLength(1));
    expect(again[0]).toMatchObject({
      path: `/api/v1/posts/${testId(400)}/approve`,
      body: { rev: 9 },
    });
  });

  it('an approval an agent gave on a person’s word names both, and the quote as the agent’s', async () => {
    show(
      postView({
        status: 'approved',
        approvedBy: { kind: 'user', id: SAM },
        approvedAt: '2026-11-11T09:00:00.000Z',
        approvedAgentId: BUILDER,
        approvedQuote: 'Approve the PDF post.',
      }),
    );
    expect(await screen.findByText("Approved by builder on Sam's word")).toBeInTheDocument();
    expect(screen.getByText('As quoted by builder')).toBeInTheDocument();
    expect(screen.getByText('Approve the PDF post.')).toBeInTheDocument();
    vi.restoreAllMocks();
    cleanup();
    // A person's own approval reads as before, with no such line.
    show(
      postView({
        status: 'approved',
        approvedBy: { kind: 'user', id: SAM },
        approvedAt: '2026-11-11T09:00:00.000Z',
      }),
    );
    // With no date it waits for one, or for Send now.
    await screen.findByText('Approved, no date: set a date or Send now');
    expect(screen.queryByText(/on Sam's word/)).toBeNull();
  });

  it('an approved post for the webhook with no date has Send now for whoever may send', async () => {
    const user = userEvent.setup();
    const approved = postView({
      status: 'approved',
      approvedBy: { kind: 'user', id: SAM },
      approvedAt: '2026-11-11T09:00:00.000Z',
    });
    const sent = show(approved);
    await screen.findByText('Approved, no date: set a date or Send now');
    await user.click(screen.getByRole('button', { name: 'Send now: Export any note as a PDF' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: 'POST', path: `/api/v1/posts/${testId(400)}/send` });
    vi.restoreAllMocks();
    cleanup();
    // With a date it goes at that time, and a Viewer never has Send now.
    show(postView({ ...approved.post, scheduledAt: '2099-01-01T10:00:00.000Z' }));
    await screen.findByText(/The outbound webhook gets it at/);
    expect(screen.queryByRole('button', { name: /^Send now/ })).toBeNull();
    vi.restoreAllMocks();
    cleanup();
    show(approved, { role: 'viewer' });
    await screen.findByText('Approved, no date: set a date or Send now');
    expect(screen.queryByRole('button', { name: /^Send now/ })).toBeNull();
  });

  it('a failed post shows what the receiver said, as text', async () => {
    show(
      postView({
        status: 'failed',
        approvedBy: { kind: 'user', id: SAM },
        error: 'The webhook answered with HTTP 422.',
        receiverSaid: '<b>Text too long</b> for X.',
      }),
    );
    expect(
      await screen.findByText('The webhook said: “<b>Text too long</b> for X.”'),
    ).toBeInTheDocument();
  });

  it('says when the outbound webhook gets it: at its time, or it waits for a date or Send now', async () => {
    show(postView({ status: 'needs_ok' }, true));
    expect(
      await screen.findByText('Once approved, it waits for a date or for Send now.'),
    ).toBeInTheDocument();
    vi.restoreAllMocks();
    cleanup();
    show(postView({ status: 'needs_ok', manual: true }, true));
    expect(screen.queryByText(/outbound webhook gets it|waits for a date/)).toBeNull();
  });

  it('says an imported posted post came from the project hub, not from the outbound webhook', async () => {
    const system = { kind: 'system' as const, id: testId(1) };
    show(
      postView({
        status: 'posted',
        result: { url: 'https://example.com/p/1' },
        updatedBy: system,
        source: { kind: 'import', ref: 'posts/m6-posted' },
      }),
    );
    expect(await screen.findByText('Imported from the project hub')).toBeInTheDocument();
    expect(screen.queryByText('Sent by the outbound webhook')).toBeNull();
    vi.restoreAllMocks();
    cleanup();
    show(
      postView({
        status: 'posted',
        result: { url: 'https://example.com/p/1' },
        updatedBy: system,
        source: null,
      }),
    );
    expect(await screen.findByText('Sent by the outbound webhook')).toBeInTheDocument();
  });
});

describe('the date line', () => {
  it('scheduledAt; else plannedAt with Projected; else No date yet; then plannedNote', async () => {
    show(postView({ scheduledAt: '2026-11-14T10:00:00.000Z' }));
    const line = () => document.querySelector('[data-date-line]')!;
    await waitFor(() => expect(line().textContent).toMatch(/14 Nov, \d\d:00/));
    vi.restoreAllMocks();
    cleanup();
    show(postView({ plannedAt: '2026-12-02', plannedNote: 'on launch day' }));
    expect(line().textContent).toBe('2 DecProjectedon launch day');
    vi.restoreAllMocks();
    cleanup();
    show(postView({}));
    expect(line().textContent).toBe('No date yet');
  });

  it('draws a thread as its parts and a poll as its options', async () => {
    show(postView({ status: 'draft', thread: ['Part two.', 'Part three.'] }));
    expect(await screen.findByText('Part 1 of 3')).toBeInTheDocument();
    expect(screen.getByText('Part three.')).toBeInTheDocument();
    vi.restoreAllMocks();
    cleanup();
    show(postView({ text: 'Which export next?', poll: ['PDF', 'Word'] }));
    expect(screen.getByText('Poll options')).toBeInTheDocument();
    expect(screen.getByText('Word')).toBeInTheDocument();
  });
});

describe('Draft in… on a post', () => {
  it('is drawn only while the assistant is available, for a person who may write posts, on a post with no thread and no poll', async () => {
    show(postView({ status: 'needs_ok' }), { assistant: true });
    expect(await screen.findByRole('button', { name: /Draft in… for/ })).toBeInTheDocument();
    vi.restoreAllMocks();
    cleanup();

    show(postView({ status: 'needs_ok' }), { assistant: false });
    await screen.findByRole('heading', { name: 'Export any note as a PDF' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: /Draft in…/ })).toBeNull();
    vi.restoreAllMocks();
    cleanup();

    show(postView({ status: 'needs_ok', poll: ['PDF', 'Word'] }), { assistant: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: /Draft in…/ })).toBeNull();
    vi.restoreAllMocks();
    cleanup();

    // A Reviewer may not write posts, so starts no call.
    show(postView({ status: 'needs_ok' }), { assistant: true, role: 'reviewer' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: /Draft in…/ })).toBeNull();
  });

  it('on an approved post, says that replacing the text clears the approval, and Accept is the ordinary edit with its rev and the call', async () => {
    const user = userEvent.setup();
    const sent = show(
      postView({ status: 'approved', approvedBy: { kind: 'user', id: SAM }, rev: 4 }),
      { assistant: true },
    );
    await user.click(await screen.findByRole('button', { name: /Draft in… for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'German' }));
    expect(await screen.findByText('Öffne eine Notiz.')).toHaveAttribute('lang', 'de');
    // Beside the source: the post's text under "Text", the draft under the language.
    expect(screen.getByRole('heading', { name: 'German' })).toBeInTheDocument();
    expect(screen.getByText('Replacing the text clears the approval.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "Replace the post's text" }));
    await waitFor(() => expect(sent.some((one) => one.method === 'PATCH')).toBe(true));
    expect(sent.find((one) => one.method === 'PATCH')).toEqual({
      method: 'PATCH',
      path: `/api/v1/posts/${testId(400)}`,
      body: { rev: 4, text: 'Öffne eine Notiz.', draft: CALL },
    });
  });
});

describe('Edit (R22, R51)', () => {
  it('on an approved post the form says first that saving a change to what is sent clears the approval', async () => {
    const me = meWith('member');
    mockApi(
      (_method, path) =>
        path.endsWith('/people') ? people : { groups: [], items: [], seenAt: null },
      (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SessionContext value={{ me, server: {} } as Session}>
          <WorkspaceContext
            value={{
              entry: me.workspaces[0]!,
              slug: 'acme',
              abilities: abilitiesIn(me, WORKSPACE),
            }}
          >
            <PostFormDialog
              open
              onOpenChange={() => undefined}
              project={{ key: 'APP' }}
              view={postView({ status: 'approved', approvedBy: { kind: 'user', id: SAM } })}
              channels={['X']}
              mayUpload
              mayReadAssets
            />
          </WorkspaceContext>
        </SessionContext>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(
        'This post is approved. Saving a change to what is sent clears the approval, and it needs approval again.',
      ),
    ).toBeInTheDocument();
  });

  it('sends only what changed, with the rev it was based on', () => {
    const view = postView({ rev: 5, channel: 'X', text: 'Before' });
    const values = {
      title: 'Export any note as a PDF',
      channel: 'X',
      shape: 'one' as const,
      text: 'After',
      parts: [],
      scheduledAt: '',
      plannedAt: '',
      plannedNote: '',
      manual: false,
      how: '',
      link: '',
      campaign: '',
      assetId: '',
      files: [],
      submit: false,
    };
    expect(patchOf(view, values, 5)).toEqual({ rev: 5, text: 'After' });
    expect(patchOf(view, { ...values, text: 'Before' }, 5)).toBeNull();
    // A campaign is sent when it changed, and an empty one clears it.
    expect(patchOf(view, { ...values, text: 'Before', campaign: ' Launch week ' }, 5)).toEqual({
      rev: 5,
      campaign: 'Launch week',
    });
  });
});

describe('the save rule on a post (R51)', () => {
  it('Accept of Draft in… refused because the post changed shows both texts in its field; Keep mine saves on the new rev', async () => {
    const user = userEvent.setup();
    const changed = postView({ status: 'needs_ok', rev: 5, text: 'Their new text.' });
    const sent = show(postView({ status: 'needs_ok', rev: 4 }), { assistant: true, changed });
    await user.click(await screen.findByRole('button', { name: /Draft in… for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'German' }));
    await user.click(await screen.findByRole('button', { name: "Replace the post's text" }));
    const conflict = await screen.findByRole('region', {
      name: 'Someone else changed the text of this post. Nothing was overwritten.',
    });
    expect(within(conflict).getByText('Their new text.')).toBeInTheDocument();
    expect(within(conflict).getByText('Öffne eine Notiz.')).toBeInTheDocument();
    // The suggestion stays, with the server's sentence.
    expect(screen.getByRole('alert')).toHaveTextContent('The post changed.');
    await user.click(within(conflict).getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(sent.filter((one) => one.method === 'PATCH')).toHaveLength(2));
    expect(sent.filter((one) => one.method === 'PATCH')[1]?.body).toEqual({
      rev: 5,
      text: 'Öffne eine Notiz.',
      draft: CALL,
    });
  });
});

function showForm(view: PostView | null) {
  const me = meWith('member');
  mockApi(
    (_method, path) =>
      path.endsWith('/people') ? people : { groups: [], items: [], seenAt: null },
    (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SessionContext value={{ me, server: {} } as Session}>
        <WorkspaceContext
          value={{ entry: me.workspaces[0]!, slug: 'acme', abilities: abilitiesIn(me, WORKSPACE) }}
        >
          <PostFormDialog
            open
            onOpenChange={() => undefined}
            project={{ key: 'APP' }}
            view={view}
            channels={['X']}
            mayUpload={false}
            mayReadAssets={false}
          />
        </WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>,
  );
}

describe('the post form keeps what was typed on the device', () => {
  it('until it is saved or discarded, and brings it back when the form opens again', async () => {
    const user = userEvent.setup();
    const view = postView({ status: 'draft', text: 'Before' });
    showForm(view);
    const text = await screen.findByRole('textbox', { name: 'Text' });
    await user.clear(text);
    await user.type(text, 'Typed, not saved');
    cleanup();

    showForm(view);
    expect(await screen.findByRole('textbox', { name: 'Text' })).toHaveValue('Typed, not saved');
    expect(
      screen.getByText(
        'What you typed before is kept on this device and shown here. It is not saved yet.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard my changes' }));
    expect(screen.getByRole('textbox', { name: 'Text' })).toHaveValue('Before');
    cleanup();

    showForm(view);
    expect(await screen.findByRole('textbox', { name: 'Text' })).toHaveValue('Before');
    expect(screen.queryByRole('button', { name: 'Discard my changes' })).toBeNull();
  });

  it('a kept edit typed on an older rev of the post shows both texts at once', async () => {
    const user = userEvent.setup();
    showForm(postView({ status: 'draft', text: 'Before', rev: 3 }));
    const text = await screen.findByRole('textbox', { name: 'Text' });
    await user.type(text, ' and more');
    cleanup();
    showForm(postView({ status: 'draft', text: 'Changed elsewhere', rev: 4 }));
    expect(
      await screen.findByText(
        'Someone else changed this post while you edited it. Nothing was overwritten.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Text' })).toHaveValue('Before and more');
  });
});

describe('how a sent post did', () => {
  const sentAt = '2026-11-10T09:00:00.000Z';
  const figure = (
    value: number,
    sources: PostResultSource[] = [{ kind: 'agent', id: BUILDER }],
  ) => ({
    value,
    lastReportedAt: '2026-11-12T08:30:00.000Z',
    sources,
  });

  it('shows the tracked link with the three UTM values and copies it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const view = postView({
      status: 'draft',
      channel: 'LinkedIn',
      link: 'https://example.com/a?x=1',
    });
    show(view);
    const block = await screen.findByText('Tracked link');
    const link = `https://example.com/a?x=1&utm_source=linkedin&utm_medium=social&utm_campaign=${view.trackingKey}`;
    expect(screen.getByText(link)).toBeInTheDocument();
    expect(block).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Copy the tracked link of/ }));
    expect(writeText).toHaveBeenCalledWith(link);
    expect(screen.queryByText(/How it did/)).toBeNull();
  });

  it('puts https:// before a link with no scheme, and says when a link is no web address', async () => {
    const view = postView({ status: 'draft', channel: 'X', link: 'example.com/launch' });
    show(view);
    expect(
      await screen.findByText(
        `https://example.com/launch?utm_source=x&utm_medium=social&utm_campaign=${view.trackingKey}`,
      ),
    ).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();
    show(postView({ status: 'draft', channel: 'X', link: 'mailto:hi@example.com' }));
    expect(
      await screen.findByText(/^The link in the post is not a web address\./),
    ).toBeInTheDocument();
  });

  it('gives the values alone for a post with no link', async () => {
    const view = postView({ status: 'draft', channel: 'X', link: null });
    show(view);
    expect(
      await screen.findByText(`utm_source=x&utm_medium=social&utm_campaign=${view.trackingKey}`),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy the tracked link of/ })).toHaveTextContent(
      'Copy values',
    );
  });

  it('says No figures yet for a sent post nobody reported on, and its date line says Posted', async () => {
    show(postView({ status: 'posted', postedAt: sentAt }, true, { clicks: null, signups: null }));
    expect(await screen.findByText(/^No figures yet\./)).toBeInTheDocument();
    const line = document.querySelector('[data-date-line]');
    expect(line).toHaveTextContent(/^Posted \d+ Nov( \d{4})?, \d{2}:\d{2}$/);
    expect(line).not.toHaveTextContent('No date yet');
    expect(screen.queryByText('Actual')).toBeNull();
  });

  it('shows clicks and sign-ups as Actual with who reported them, and the plain ratio', async () => {
    show(
      postView({ status: 'posted', postedAt: sentAt }, true, {
        clicks: figure(412),
        signups: figure(23),
      }),
    );
    const results = await screen.findByRole('region', { name: 'How it did' });
    expect(within(results).getByText('412')).toBeInTheDocument();
    expect(within(results).getByText('23')).toBeInTheDocument();
    expect(within(results).getAllByText('Actual')).toHaveLength(2);
    expect(within(results).getByText('Sign-ups per 100 clicks')).toBeInTheDocument();
    expect(within(results).getByText('5.6')).toBeInTheDocument();
    expect(await within(results).findAllByText(/^From builder, last reported/)).toHaveLength(2);
    expect(within(results).queryByText('Demo data')).toBeNull();
  });

  it('shows a post’s views, likes, comments and shares beside clicks, each with who reported it', async () => {
    show(
      postView({ status: 'posted', postedAt: sentAt }, true, {
        clicks: figure(412),
        views: figure(9_870),
        likes: figure(311),
        comments: figure(27),
      }),
    );
    const results = await screen.findByRole('region', { name: 'How it did' });
    const network = results.querySelector<HTMLElement>('[data-network-figures]');
    expect(network).not.toBeNull();
    const inNetwork = within(network!);
    expect(inNetwork.getByText('On the network, the newest count measured')).toBeInTheDocument();
    expect(inNetwork.getByText((9_870).toLocaleString())).toBeInTheDocument();
    expect(inNetwork.getByText('311')).toBeInTheDocument();
    expect(inNetwork.getByText('27')).toBeInTheDocument();
    // Shares nobody measured: no figure, nothing made up.
    expect(
      within(network!.querySelector('[data-figure="shares"]') as HTMLElement).getByText(
        'No figure yet',
      ),
    ).toBeInTheDocument();
    expect(await inNetwork.findAllByText(/^From builder, last reported/)).toHaveLength(3);
    expect(within(results).getByText('412')).toBeInTheDocument();
  });

  it('shows the network’s figures alone when no click or sign-up was reported', async () => {
    show(postView({ status: 'posted', postedAt: sentAt }, true, { shares: figure(5) }));
    const results = await screen.findByRole('region', { name: 'How it did' });
    expect(within(results).queryByText(/^No figures yet\./)).toBeNull();
    expect(
      within(results.querySelector('[data-figure="shares"]') as HTMLElement).getByText('5'),
    ).toBeInTheDocument();
  });

  it('shows no ratio when only one figure was measured, and says Demo data in the demo', async () => {
    show(
      postView({ status: 'posted', postedAt: sentAt }, true, {
        clicks: figure(40, [{ kind: 'user', id: SAM }]),
        signups: null,
      }),
      { demo: true },
    );
    const results = await screen.findByRole('region', { name: 'How it did' });
    expect(within(results).getByText('No figure yet')).toBeInTheDocument();
    expect(within(results).queryByText('Sign-ups per 100 clicks')).toBeNull();
    expect(within(results).getByText('Demo data')).toBeInTheDocument();
    expect(await within(results).findByText(/^From Sam, last reported/)).toBeInTheDocument();
  });

  it('draws an agent’s name as text, and an unknown source plainly', async () => {
    const odd = testId(998);
    show(
      postView({ status: 'posted', postedAt: sentAt }, true, {
        clicks: figure(1, [{ kind: 'agent', id: odd }]),
        signups: figure(1, [{ kind: 'agent', id: testId(999) }]),
      }),
      {
        people: {
          ...people,
          agents: [
            ...people.agents,
            { id: odd, name: '<img src=x onerror=alert(1)>', kind: 'claude-code' as const },
          ],
        },
      },
    );
    const results = await screen.findByRole('region', { name: 'How it did' });
    expect(
      await within(results).findByText(/^From <img src=x onerror=alert\(1\)>, last reported/),
    ).toBeInTheDocument();
    expect(within(results).getByText(/^From an agent, last reported/)).toBeInTheDocument();
    expect(results.querySelector('img, script')).toBeNull();
  });
});
