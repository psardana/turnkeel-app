import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { Board, CardView } from '@turnkeel/protocol';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceContext, type WorkspaceSession } from '@/features/session/session';
import { findOnBoard } from '@/lib/board-move';
import { keys } from '@/lib/queries';
import { boardOf, ME, tileOf, viewOf } from '@/testing/cards';
import { testId } from '@/testing/events';
import { useCardMove } from './use-card-move';

vi.mock('@/lib/toast', () => ({ toastFailure: vi.fn() }));
const { toastFailure } = await import('@/lib/toast');

const workspace = { slug: 'acme' } as WorkspaceSession;
const A = tileOf({ id: testId(101), key: 'APP-1', rank: '0001' });
const B = tileOf({ id: testId(102), key: 'APP-2', rank: '0002' });
const boardKey = [...keys.board('acme'), 'APP', {}];

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(boardKey, boardOf([A, B]));
  client.setQueryData(keys.card('acme', B.id), viewOf(B));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <WorkspaceContext value={workspace}>{children}</WorkspaceContext>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useCardMove(), { wrapper });
  return { client, move: result.current };
}

const respond = (status: number, body: unknown) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a move shown at once and rolled back with a message', () => {
  const destination = {
    group: 'your_turn' as const,
    holder: { kind: 'user' as const, id: ME.id },
    column: 'doing' as const,
    index: 0,
  };

  it("shows the move before the server answers, then keeps the server's card", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { client, move } = setup();
    let done: Promise<CardView | null> = Promise.resolve(null);
    await act(async () => {
      done = move({
        card: B,
        turn: { holder: ME, reason: 'owner' },
        today: '2026-11-11',
        request: { column: 'doing' },
        destination,
      });
      await Promise.resolve();
    });
    // Shown at once, on the Board and in the open card.
    await vi.waitFor(() =>
      expect(findOnBoard(client.getQueryData<Board>(boardKey)!, B.id)?.cell.column).toBe('doing'),
    );
    expect(client.getQueryData<CardView>(keys.card('acme', B.id))?.card.column).toBe('doing');

    const fromServer = viewOf({ ...B, column: 'doing', rank: '0009' });
    await act(async () => {
      answer(
        new Response(JSON.stringify(fromServer), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await done;
    });
    expect(client.getQueryData<CardView>(keys.card('acme', B.id))?.card.rank).toBe('0009');
    expect(toastFailure).not.toHaveBeenCalled();
  });

  it('puts the Board and the card back, and says why, when the server refuses', async () => {
    respond(403, {
      error: { code: 'forbidden', message: 'Your role may not move cards here.', rule: 'R5' },
    });
    const { client, move } = setup();
    let result: CardView | null = viewOf(B);
    await act(async () => {
      result = await move({
        card: B,
        turn: { holder: ME, reason: 'owner' },
        today: '2026-11-11',
        request: { column: 'doing' },
        destination,
      });
    });
    expect(result).toBeNull();
    expect(findOnBoard(client.getQueryData<Board>(boardKey)!, B.id)?.cell.column).toBe('todo');
    expect(client.getQueryData<CardView>(keys.card('acme', B.id))?.card.column).toBe('todo');
    expect(toastFailure).toHaveBeenCalledWith(
      'The change was not saved and has been undone. Your role may not move cards here.',
    );
  });

  it('a failed move reads the card, the Board and Your turn again, and rolls back only when no later move of the card has started', async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const { client, move } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const turn = { holder: ME, reason: 'owner' } as const;
    let first: Promise<CardView | null> = Promise.resolve(null);
    let second: Promise<CardView | null> = Promise.resolve(null);
    await act(async () => {
      first = move({
        card: B,
        turn,
        today: '2026-11-11',
        request: { column: 'doing' },
        destination,
      });
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      second = move({
        card: { ...B, column: 'doing' },
        turn,
        today: '2026-11-11',
        request: { column: 'done' },
        destination: { ...destination, column: 'done' },
      });
      await vi.waitFor(() => expect(answers).toHaveLength(2));
    });
    // The first fails after the second has started: what the second shows stays.
    await act(async () => {
      answers[0]!(
        new Response(JSON.stringify({ error: { code: 'internal', message: 'Down.' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await first;
    });
    expect(findOnBoard(client.getQueryData<Board>(boardKey)!, B.id)?.cell.column).toBe('done');
    expect(client.getQueryData<CardView>(keys.card('acme', B.id))?.card.column).toBe('done');
    const read = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(read).toContain(JSON.stringify(keys.card('acme', B.id)));
    expect(read).toContain(JSON.stringify(keys.board('acme')));
    expect(read).toContain(JSON.stringify(keys.turn('acme')));
    await act(async () => {
      answers[1]!(
        new Response(JSON.stringify(viewOf({ ...B, column: 'done' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await second;
    });
  });

  it('a failed move puts back its own card only, and leaves the move of another card shown', async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const { client, move } = setup();
    const turn = { holder: ME, reason: 'owner' } as const;
    let first: Promise<CardView | null> = Promise.resolve(null);
    await act(async () => {
      first = move({
        card: B,
        turn,
        today: '2026-11-11',
        request: { column: 'doing' },
        destination,
      });
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      void move({ card: A, turn, today: '2026-11-11', request: { column: 'doing' }, destination });
      await vi.waitFor(() => expect(answers).toHaveLength(2));
    });
    await act(async () => {
      answers[0]!(
        new Response(JSON.stringify({ error: { code: 'forbidden', message: 'No.' } }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await first;
    });
    const board = client.getQueryData<Board>(boardKey)!;
    expect(findOnBoard(board, B.id)?.cell.column).toBe('todo');
    expect(findOnBoard(board, A.id)?.cell.column).toBe('doing');
  });

  it('sends the move once, with an Idempotency-Key', async () => {
    const fetch = respond(200, viewOf({ ...B, column: 'doing' }));
    const { move } = setup();
    await act(async () => {
      await move({
        card: B,
        turn: { holder: ME, reason: 'owner' },
        today: '2026-11-11',
        request: { column: 'doing', after: A.id },
        destination,
      });
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`/api/v1/cards/${B.id}/move`);
    expect(JSON.parse(init?.body as string)).toEqual({ column: 'doing', after: A.id });
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
