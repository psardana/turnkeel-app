import { useQueryClient } from '@tanstack/react-query';
import type { Board, CardTile, CardView, MoveCardRequest, Turn } from '@turnkeel/protocol';
import { useCallback } from 'react';
import { useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import {
  moveOnBoard,
  patchOfMove,
  predictTurn,
  restoreOnBoard,
  type Destination,
} from '@/lib/board-move';
import { beginCardWrite } from '@/lib/card-writes';
import { moveCard } from '@/lib/cards';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

/**
 * A move of a card, shown at once on every Board in the cache and in the open card, and
 * put back with a message when the server refuses it. The server's
 * answer then replaces what was shown, and the stream tells every other page. A failed
 * move puts back its own card only, and only when no later write to that card has
 * started; the card, the Board and Your turn are read again in any case.
 */
export function useCardMove() {
  const queryClient = useQueryClient();
  const { slug } = useWorkspace();
  return useCallback(
    async (input: {
      card: CardTile;
      turn: Turn;
      today: string;
      request: MoveCardRequest;
      destination: Destination | null;
    }): Promise<CardView | null> => {
      const { card, turn, today, request, destination } = input;
      const newest = beginCardWrite(slug, card.id);
      await queryClient.cancelQueries({ queryKey: keys.board(slug) });
      const boards = queryClient.getQueriesData<Board>({ queryKey: keys.board(slug) });
      const cardKey = keys.card(slug, card.id);
      const view = queryClient.getQueryData<CardView>(cardKey);

      const next = patchOfMove(card, request, new Date().toISOString());
      const nextTurn = predictTurn(next, turn, today);
      if (destination !== null) {
        for (const [key, board] of boards) {
          if (board)
            queryClient.setQueryData(key, moveOnBoard(board, card.id, destination, next, nextTurn));
        }
      }
      if (view) {
        queryClient.setQueryData<CardView>(cardKey, {
          ...view,
          card: {
            ...view.card,
            owner: next.owner,
            column: next.column,
            waitingFor: next.waitingFor,
            doneAt: next.doneAt,
          },
          turn: nextTurn,
        });
      }
      try {
        const answer = await moveCard(card.id, request);
        queryClient.setQueryData(cardKey, answer);
        return answer;
      } catch (error) {
        // Put back only this card, and only when no later write to it has started;
        // then read it again, since the snapshot may be older than the server's card.
        if (newest()) {
          for (const [key, snapshot] of boards) {
            const now = queryClient.getQueryData<Board>(key);
            if (now && snapshot)
              queryClient.setQueryData(key, restoreOnBoard(now, snapshot, card.id));
          }
          if (view) queryClient.setQueryData(cardKey, view);
        }
        void queryClient.invalidateQueries({ queryKey: cardKey });
        toastFailure(messages.errors.rolledBack(errorMessage(error)));
        return null;
      } finally {
        void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
        void queryClient.invalidateQueries({ queryKey: keys.turn(slug) });
      }
    },
    [queryClient, slug],
  );
}
