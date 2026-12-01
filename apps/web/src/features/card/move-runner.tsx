import type { CardTile, CardView, Ref, Turn } from '@turnkeel/protocol';
import { useCallback, useState } from 'react';
import { destinationOf } from '@/lib/board-move';
import type { Cell, DropPlan, WaitingPreset } from '@/lib/drop';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';
import { useCardMove } from './use-card-move';
import { WaitingDialog } from './waiting-dialog';

/** What a plan is run on: the card as the page shows it, and where it is. */
export interface MoveSubject {
  card: CardTile;
  turn: Turn;
  today: string;
  place: Cell;
  /** The key of its first open blocker, when the page knows it. */
  blockerKey: string | null;
  /** Where in the target cell it lands, for a drop between two cards. */
  index?: number | null;
  /** For a drag: where the focus goes when the dialog of Waiting closes, the card's tile. */
  returnFocus?: () => HTMLElement | null;
}

/**
 * Runs what a drop or an entry of Move to… plans: a move shown at once, the
 * dialog "Waiting on whom, or until when?", or a refusal that names the blocker. The page
 * draws `dialog` once.
 */
export function useMoveRunner({
  viewer,
  parties,
  onMoved,
}: {
  viewer: Ref;
  parties: readonly { id: string; name: string }[];
  onMoved?: (answer: CardView) => void;
}) {
  const move = useCardMove();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<{
    subject: MoveSubject;
    request: Extract<DropPlan, { kind: 'ask_waiting' }>['request'];
    preset: WaitingPreset;
  } | null>(null);

  const send = useCallback(
    async (subject: MoveSubject, request: Extract<DropPlan, { kind: 'move' }>['request']) => {
      const answer = await move({
        card: subject.card,
        turn: subject.turn,
        today: subject.today,
        request,
        destination: destinationOf(
          subject.card,
          subject.place,
          request,
          viewer,
          subject.index ?? null,
        ),
      });
      if (answer) onMoved?.(answer);
    },
    [move, onMoved, viewer],
  );

  const run = useCallback(
    (plan: DropPlan, subject: MoveSubject) => {
      switch (plan.kind) {
        case 'none':
          return;
        case 'refuse':
          toastFailure(
            subject.blockerKey
              ? messages.board.refused(subject.card.key, subject.blockerKey)
              : messages.board.refusedUnknown(subject.card.key),
          );
          return;
        case 'move':
          void send(subject, plan.request);
          return;
        case 'ask_waiting':
          setAsking({ subject, request: plan.request, preset: plan.preset });
          setOpen(true);
      }
    },
    [send],
  );

  const dialog = (
    <WaitingDialog
      // `asking` outlives the dialog's close, so that where the focus goes back to is
      // still known when the dialog has closed.
      open={open && asking !== null}
      preset={asking?.preset ?? null}
      parties={parties}
      returnFocus={asking?.subject.returnFocus}
      // Cancel writes nothing; the card stays where it was.
      onCancel={() => setOpen(false)}
      onSubmit={(waitingFor) => {
        if (!asking) return;
        setOpen(false);
        void send(asking.subject, { ...asking.request, waitingFor });
      }}
    />
  );

  return { run, dialog };
}
