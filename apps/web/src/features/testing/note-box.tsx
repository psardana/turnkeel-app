import type { PutNoteAnswer, StepNote } from '@turnkeel/protocol';
import { useCallback, useId } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { ConflictBox, KeepYourText, SaveLine, unsavedText } from '@/features/card/card-view';
import { useSavedValue } from '@/features/card/use-saved-text';
import { noteOfConflict, saveNote } from '@/lib/testing';
import { messages } from '@/messages';

/** What a note's draft is kept for on the device: per person and tab. */
export const noteTarget = (stepId: string) => `note.${stepId.toLowerCase()}`;

/**
 * The note box of a step: "What did you see? Saved as
 * you type." It follows the save rule as the card's title and body do: 700 ms after the
 * last keystroke, on blur and when the page is hidden; kept on the device per person and
 * tab and tried again until the server has it; a note another tab or device saved
 * meanwhile shows both texts; a refusal stops and says why.
 */
export function NoteBox({
  stepId,
  n,
  userId,
  note,
  editable,
  onSaved,
}: {
  stepId: string;
  n: number;
  userId: string;
  /** The viewer's own note as the server holds it, or null. */
  note: StepNote | null;
  /** The viewer may write notes here (`step.note`), and the step is not removed. */
  editable: boolean;
  /** The note the server took, or word that it was deleted, so the page shows it at once. */
  onSaved: (answer: PutNoteAnswer) => void;
}) {
  const id = useId();
  const save = useCallback(
    async (text: string, rev: number) => {
      const saved = await saveNote(stepId, text, rev);
      onSaved(saved);
      // A note of white space alone is deleted: there is no note, at rev 0.
      return 'deleted' in saved ? { text: '', rev: 0 } : { text: saved.text, rev: saved.rev };
    },
    [stepId, onSaved],
  );
  const theirsOf = useCallback((error: unknown) => noteOfConflict(error, userId), [userId]);
  const saved = useSavedValue({
    target: noteTarget(stepId),
    userId,
    stored: note?.text ?? '',
    rev: note?.rev ?? 0,
    save,
    theirsOf,
  });
  // A viewer who may not write sees their note as text, unless a text of theirs is not
  // saved yet: then the box stays, read-only, with its save line.
  if (!editable && !unsavedText(saved)) {
    return note === null || note.text === '' ? null : (
      <div className="grid gap-1">
        <p className="text-meta font-medium text-foreground-soft">{messages.testing.yourNote}</p>
        <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">{note.text}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-meta font-medium text-foreground-soft">
        {messages.testing.yourNote}
      </label>
      {saved.state.kind === 'conflict' ? (
        <ConflictBox
          state={saved.state}
          by={{ kind: 'you' }}
          onKeepMine={saved.keepMine}
          onUseTheirs={saved.useTheirs}
          words={{
            label: messages.testing.noteConflictLabel,
            intro: messages.testing.noteConflict,
            keepMine: messages.testing.keepThisOne,
            useTheirs: messages.testing.useTheOther,
          }}
          className="max-w-[64ch]"
        />
      ) : null}
      <Textarea
        id={id}
        aria-label={messages.testing.noteOn(n)}
        value={saved.text}
        rows={3}
        readOnly={!editable}
        placeholder={messages.testing.notePlaceholder}
        onChange={(event) => saved.setText(event.target.value)}
        onBlur={saved.flush}
        className="field-sizing-content max-h-[calc(12*1.3125rem+1.25rem)] min-h-[calc(3*1.3125rem+1.25rem)] max-w-[64ch]"
      />
      <SaveLine state={saved.state} />
      <KeepYourText text={saved.text} editable={editable} state={saved.state} />
    </div>
  );
}
