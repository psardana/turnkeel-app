import { act, renderHook } from '@testing-library/react';
import type { CardView } from '@turnkeel/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftOwner, loadDraft } from '@/lib/save-rule';
import { ME, tileOf, viewOf } from '@/testing/cards';
import { testId } from '@/testing/events';
import { useSavedText } from './use-saved-text';

const A = tileOf({ id: testId(201), key: 'APP-1', title: 'Card A' });
const B = tileOf({ id: testId(202), key: 'APP-2', title: 'Card B' });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useSavedText with two cards', () => {
  it('a text typed in one card is saved to that card, and never shown in or sent to the next', async () => {
    vi.useFakeTimers();
    const save = vi.fn((cardId: string, text: string, rev: number) =>
      Promise.resolve(viewOf(tileOf({ id: cardId, title: text, rev: rev + 1 }))),
    );
    const { result, rerender } = renderHook(
      ({ card }: { card: typeof A }) =>
        useSavedText({
          cardId: card.id,
          field: 'title',
          userId: ME.id,
          stored: card.title,
          rev: card.rev,
          save,
        }),
      { initialProps: { card: A } },
    );
    act(() => result.current.setText('Card A, edited'));
    expect(result.current.text).toBe('Card A, edited');

    // B opens before A's save is due.
    rerender({ card: B });
    expect(result.current.text).toBe('Card B');
    expect(result.current.dirty).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    // A's text went to A, once, and nothing to B.
    expect(save.mock.calls.map(([cardId, text]) => [cardId, text])).toEqual([
      [A.id, 'Card A, edited'],
    ]);
    expect(result.current.text).toBe('Card B');
    expect(loadDraft(draftOwner(ME.id), A.id, 'title')).toBeNull();

    // Typing in B saves to B.
    act(() => result.current.setText('Card B, edited'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(save).toHaveBeenLastCalledWith(B.id, 'Card B, edited', B.rev);
  });

  it('an answer for the old card that comes after the switch changes nothing on the new one', async () => {
    let answer: (view: CardView) => void = () => undefined;
    const save = vi.fn(() => new Promise<CardView>((resolve) => (answer = resolve)));
    const { result, rerender } = renderHook(
      ({ card }: { card: typeof A }) =>
        useSavedText({
          cardId: card.id,
          field: 'body',
          userId: ME.id,
          stored: '',
          rev: card.rev,
          save,
        }),
      { initialProps: { card: A } },
    );
    act(() => result.current.setText('Body of A'));
    act(() => result.current.flush());
    rerender({ card: B });
    await act(async () => {
      answer(viewOf(tileOf({ id: A.id, rev: 2 })));
      await Promise.resolve();
    });
    expect(result.current.text).toBe('');
    expect(result.current.state.kind).toBe('idle');
  });
});
