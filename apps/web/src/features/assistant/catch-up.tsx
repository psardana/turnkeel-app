import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { useSession } from '@/features/session/session';
import { askForDraft, assistantStateQuery, suggestionKey, useSuggestion } from '@/lib/assistant';
import { addStatusLine, newIdempotencyKey } from '@/lib/cards';
import { keys } from '@/lib/queries';

/**
 * Catch me up on an open card. The control is drawn
 * only when the assistant is available, its step is built, the viewer may use it on this
 * card and the card is open; while its suggestion is open, the box takes its place.
 */
export function useCatchUp(input: {
  ws: string;
  cardId: string;
  /** `assistant.draft` and `card.status.add` on the card, asked of `core.can`. */
  allowed: boolean;
  archived: boolean;
  /** The id of the card's status-line box, which takes focus after Add as status line. */
  statusBoxId: string;
}) {
  const { me } = useSession();
  const queryClient = useQueryClient();
  const state = useQuery({ ...assistantStateQuery(input.ws), enabled: input.allowed });
  const key = suggestionKey(me.user.id, input.ws, 'catch_up', input.cardId);
  const suggestion = useSuggestion(key);
  const available =
    input.allowed &&
    !input.archived &&
    state.data?.available === true &&
    (state.data.features ?? []).includes('catch_up');

  const ask = () =>
    askForDraft(
      key,
      input.ws,
      { feature: 'catch_up', subject: { type: 'card', id: input.cardId } },
      // A 409: the assistant is no longer on. Its controls go away.
      () => void queryClient.invalidateQueries({ queryKey: keys.assistant(input.ws) }),
    );

  /** Add as status line: the card's ordinary write, naming the call. */
  const accept = async (text: string, callId: string) => {
    const answer = await addStatusLine(input.cardId, text, newIdempotencyKey(), callId);
    queryClient.setQueryData(keys.card(input.ws, answer.card.id), answer);
    void queryClient.invalidateQueries({ queryKey: keys.board(input.ws) });
    void queryClient.invalidateQueries({ queryKey: keys.turn(input.ws) });
    // Focus goes to the status-line box.
    document.getElementById(input.statusBoxId)?.focus();
  };

  // After Discard, or Stop with no text, the control is drawn again and takes focus.
  // The ref is given to whatever draws the control: its button, or the
  // overflow menu's trigger on a narrow card.
  const focusPending = useRef(false);
  const attachControl = useCallback((element: HTMLElement | null) => {
    if (element && focusPending.current) {
      focusPending.current = false;
      element.focus();
    }
  }, []);
  const returnFocus = () => {
    focusPending.current = true;
  };

  return {
    key,
    /** Draw the control: available, and no suggestion open. */
    showControl: available && suggestion === null,
    /** Draw the box: a suggestion is kept for this card. */
    showBox: suggestion !== null,
    ask,
    accept,
    attachControl,
    returnFocus,
  };
}
