import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CardView, ChecklistItem } from '@turnkeel/protocol';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { namesOf } from '@/lib/holders';
import { keys } from '@/lib/queries';
import { ME, tileOf, viewOf } from '@/testing/cards';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { Checklist } from './checklist';

const CARD = testId(100);

const itemOf = (n: number, overrides: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id: testId(500 + n),
  cardId: CARD,
  text: `Item number ${n}`,
  rank: String(n).padStart(4, '0'),
  done: false,
  doneBy: null,
  doneAt: null,
  textBy: 'user',
  ...overrides,
});

const viewWith = (items: ChecklistItem[]): CardView => ({
  ...viewOf(tileOf({ id: CARD })),
  checklist: items,
});

const answer = (view: CardView, status = 200) =>
  new Response(JSON.stringify(view), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const refusal = (message: string) =>
  new Response(JSON.stringify({ error: { code: 'forbidden', message } }), {
    status: 403,
    headers: { 'Content-Type': 'application/json' },
  });

/** The checklist of the card in the cache, as the open card draws it. */
function Harness({ client, editable }: { client: QueryClient; editable: boolean }) {
  const key = keys.card('acme', CARD);
  const view = useQuery({
    queryKey: key,
    queryFn: () => client.getQueryData<CardView>(key) ?? viewWith([]),
    staleTime: Infinity,
  });
  return (
    <Checklist
      slug="acme"
      cardId={CARD}
      items={view.data?.checklist ?? []}
      editable={editable}
      viewer={ME}
      names={namesOf(undefined)}
    />
  );
}

function setup(items: ChecklistItem[], editable = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(keys.card('acme', CARD), viewWith(items));
  render(
    <QueryClientProvider client={client}>
      <Harness client={client} editable={editable} />
    </QueryClientProvider>,
  );
  return { client, user: userEvent.setup() };
}

afterEach(() => vi.restoreAllMocks());

describe('the checklist', () => {
  it('adds an item with Enter, leaves the field empty and keeps the focus in it', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(answer(viewWith([itemOf(1), itemOf(2, { text: 'Write the notes' })])));
    const { user } = setup([itemOf(1)]);
    const field = screen.getByRole('textbox', { name: messages.planning.addItem });
    await user.type(field, 'Write the notes{Enter}');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.getByText('Write the notes')).toBeInTheDocument();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const [url, init] = fetch.mock.calls[0]!;
    expect(url as string).toContain(`/cards/${CARD}/checklist`);
    expect(JSON.parse(init?.body as string)).toEqual({ texts: ['Write the notes'] });
    await vi.waitFor(() =>
      expect(screen.getByText(messages.planning.count(0, 2))).toBeInTheDocument(),
    );
    expect(field).toHaveFocus();
  });

  it('shows a tick at once, and puts it back with "The tick was not saved." when it is refused', async () => {
    const error = vi.spyOn(toast, 'error');
    let refuse: (response: Response) => void = () => undefined;
    vi.spyOn(globalThis, 'fetch').mockReturnValue(
      new Promise<Response>((resolve) => {
        refuse = resolve;
      }),
    );
    const { user } = setup([itemOf(1), itemOf(2)]);
    const box = screen.getByRole('checkbox', { name: 'Item number 1' });
    await user.click(box);
    expect(box).toBeChecked();
    expect(screen.getByText(messages.planning.count(1, 2))).toBeInTheDocument();
    refuse(refusal('You may not change this card.'));
    await vi.waitFor(() => expect(box).not.toBeChecked());
    expect(screen.getByText(messages.planning.count(0, 2))).toBeInTheDocument();
    expect(error).toHaveBeenCalledWith(
      `${messages.planning.tickNotSaved} You may not change this card.`,
      expect.anything(),
    );
  });

  it('is text for a viewer who may not edit the card: no box, no field, no menu, and done said in words', () => {
    setup(
      [itemOf(1, { done: true, doneBy: ME, doneAt: '2026-11-12T09:00:00.000Z' }), itemOf(2)],
      false,
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(`Item number 1, ${messages.planning.itemDone}`);
    expect(items[1]).toHaveTextContent(`Item number 2, ${messages.planning.itemNotDone}`);
    // Who ticked it and when.
    expect(within(items[0]!).getByText(messages.holder.you)).toBeInTheDocument();
  });

  it('gives way to "A card holds at most 50 items." at 50 items', () => {
    setup(Array.from({ length: 50 }, (_, index) => itemOf(index + 1)));
    expect(screen.getByText(messages.planning.checklistFull)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: messages.planning.addItem })).toBeNull();
    expect(screen.getByText(messages.planning.count(0, 50))).toBeInTheDocument();
  });

  it('moves the focus to the item after a removed one', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(answer(viewWith([itemOf(2)])));
    const { user } = setup([itemOf(1), itemOf(2)]);
    await user.click(screen.getByRole('button', { name: messages.planning.itemOptions(1) }));
    await user.click(await screen.findByRole('menuitem', { name: messages.common.remove }));
    await vi.waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Item number 2' })).toHaveFocus(),
    );
    expect(screen.queryByText('Item number 1')).toBeNull();
  });
});
