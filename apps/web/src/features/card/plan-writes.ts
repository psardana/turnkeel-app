import { useQueryClient } from '@tanstack/react-query';
import type { CardView } from '@turnkeel/protocol';
import { useCallback } from 'react';
import { errorMessage } from '@/lib/api';
import { beginCardWrite } from '@/lib/card-writes';
import { planningKeys } from '@/lib/planning';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

/*
 * The writes of a card's plan and checklist. Each answers with the
 * open card, but none moves the card's `rev` or `updatedAt`, so an answer must not touch
 * what the text save rule reads: only the fields of planning are taken from it,
 * and the title, the body, the column and the rest stay as the cache has them.
 */

/** The open card `into`, with the fields of planning of `from`. */
export function withPlanOf(into: CardView, from: CardView): CardView {
  return {
    ...into,
    card: {
      ...into.card,
      dueOn: from.card.dueOn,
      startOn: from.card.startOn,
      milestoneId: from.card.milestoneId,
      labelIds: from.card.labelIds,
      recurrenceId: from.card.recurrenceId,
    },
    planToday: from.planToday,
    overdue: from.overdue,
    checklist: from.checklist,
    milestone: from.milestone,
    labels: from.labels,
    recurrence: from.recurrence,
    time: from.time,
  };
}

/** Overdue as the server works it out, for a change shown before it answers. */
export function overdueOf(view: CardView, dueOn: string | null): boolean {
  return (
    dueOn !== null &&
    dueOn < view.planToday &&
    view.card.column !== 'done' &&
    view.card.archivedAt === null
  );
}

export type PlanWriteResult = { ok: true; view: CardView } | { ok: false; message: string };

export interface PlanWrite {
  /** What the page shows at once, before the server answers. */
  show?: (view: CardView) => CardView;
  write: () => Promise<CardView>;
  /**
   * The toast's sentence when the server refuses it, from the server's own; `false` for a
   * write whose refusal is shown where it was typed.
   */
  failure?: ((message: string) => string) | false;
}

/**
 * Runs a write of a card's plan or checklist: shows it at once, takes the answer's fields
 * of planning into the card, and on a refusal puts back what was shown, when no later
 * write to the card has started, with a toast.
 */
export function usePlanWrite(slug: string, cardId: string) {
  const queryClient = useQueryClient();
  return useCallback(
    async ({ show, write, failure }: PlanWrite): Promise<PlanWriteResult> => {
      const key = keys.card(slug, cardId);
      const newest = beginCardWrite(slug, cardId);
      const before = queryClient.getQueryData<CardView>(key);
      if (before && show) queryClient.setQueryData<CardView>(key, show(before));
      const others = () => {
        void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
        void queryClient.invalidateQueries({ queryKey: keys.turn(slug) });
        void queryClient.invalidateQueries({ queryKey: planningKeys.all(slug) });
      };
      try {
        const answer = await write();
        queryClient.setQueryData<CardView>(key, (now) =>
          now === undefined ? answer : withPlanOf(now, answer),
        );
        others();
        return { ok: true, view: answer };
      } catch (error) {
        const message = errorMessage(error);
        if (before && newest()) {
          queryClient.setQueryData<CardView>(key, (now) =>
            now === undefined ? before : withPlanOf(now, before),
          );
        }
        void queryClient.invalidateQueries({ queryKey: key });
        others();
        if (failure !== false) {
          toastFailure(failure ? failure(message) : messages.errors.rolledBack(message));
        }
        return { ok: false, message };
      }
    },
    [queryClient, slug, cardId],
  );
}
