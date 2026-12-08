import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useSession } from '@/features/session/session';
import { askForDraft, assistantStateQuery, suggestionKey, useSuggestion } from '@/lib/assistant';
import { keys } from '@/lib/queries';

/** The suggestions whose control takes focus when it is drawn again. */
const focusWanted = new Set<string>();

/**
 * Summarise feedback on a build. The control is
 * drawn only when the assistant is available, the feature is built, the viewer may use it
 * here (`assistant.draft`, `feedback.read`, `step.notes.read` and `step.reply`) and the
 * build is not archived. Its suggestion is read and copied: there is no Accept, nothing
 * is saved, no reply is written, `agentReadAt` does not move and no feature is marked
 * seen. While its suggestion is open, the box takes the control's place.
 */
export function useSummarise(input: {
  ws: string;
  buildId: string;
  allowed: boolean;
  archived: boolean;
}) {
  const { me } = useSession();
  const queryClient = useQueryClient();
  const state = useQuery({ ...assistantStateQuery(input.ws), enabled: input.allowed });
  const key = suggestionKey(me.user.id, input.ws, 'summarise_feedback', input.buildId);
  const suggestion = useSuggestion(key);
  const available =
    input.allowed &&
    !input.archived &&
    state.data?.available === true &&
    (state.data.features ?? []).includes('summarise_feedback');

  const ask = () =>
    askForDraft(
      key,
      input.ws,
      { feature: 'summarise_feedback', subject: { type: 'build', id: input.buildId } },
      // A 409: the assistant is no longer on. Its controls go away.
      () => void queryClient.invalidateQueries({ queryKey: keys.assistant(input.ws) }),
    );

  // After Discard, or Stop with no text, the control is drawn again and takes focus.
  // The control and the box are drawn in two places of the view, so whether the control
  // takes focus is kept by the suggestion's key, not by either of them.
  const attachControl = useCallback(
    (element: HTMLElement | null) => {
      if (element && focusWanted.delete(key)) element.focus();
    },
    [key],
  );

  return {
    key,
    showControl: available && suggestion === null,
    showBox: suggestion !== null,
    ask,
    attachControl,
    returnFocus: () => {
      focusWanted.add(key);
    },
  };
}
