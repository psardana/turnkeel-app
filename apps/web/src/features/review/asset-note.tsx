import type { AssetNote } from '@turnkeel/protocol';
import { useCallback, useId } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { ConflictBox, KeepYourText, SaveLine, unsavedText } from '@/features/card/card-view';
import { useSavedValue } from '@/features/card/use-saved-text';
import { assetNoteOfConflict, putAssetNote } from '@/lib/review';
import { messages } from '@/messages';

/** What a note's draft is kept for on the device: per person and tab. */
export const assetNoteTarget = (assetId: string) => `asset-note.${assetId.toLowerCase()}`;

/**
 * A reviewer's note on an asset, under the save rule: saved 700 ms after the last
 * keystroke, on blur and when the page is hidden; kept
 * on the device and tried again until the server has it; a note another tab or device
 * saved meanwhile shows both texts; a refusal stops and says why.
 */
export function AssetNoteBox({
  assetId,
  title,
  userId,
  note,
  editable,
  onSaved,
}: {
  assetId: string;
  title: string;
  userId: string;
  /** The viewer's own note as the server holds it, or null. */
  note: AssetNote | null;
  /** The viewer may write notes here (`asset.note`), and the asset is not archived. */
  editable: boolean;
  onSaved: (note: AssetNote) => void;
}) {
  const id = useId();
  const save = useCallback(
    async (text: string, rev: number) => {
      const saved = await putAssetNote(assetId, text, rev);
      onSaved(saved);
      return { text: saved.text, rev: saved.rev };
    },
    [assetId, onSaved],
  );
  const theirsOf = useCallback((error: unknown) => assetNoteOfConflict(error, userId), [userId]);
  const saved = useSavedValue({
    target: assetNoteTarget(assetId),
    userId,
    stored: note?.text ?? '',
    rev: note?.rev ?? 0,
    save,
    theirsOf,
  });
  if (!editable && !unsavedText(saved)) {
    return note === null || note.text.trim() === '' ? null : (
      <div className="grid gap-1">
        <p className="text-meta font-medium text-foreground-soft">{messages.review.yourNote}</p>
        <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">{note.text}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-meta font-medium text-foreground-soft">
        {messages.review.yourNote}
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
        aria-label={messages.review.noteOn(title)}
        value={saved.text}
        rows={3}
        readOnly={!editable}
        placeholder={messages.review.notePlaceholder}
        onChange={(event) => saved.setText(event.target.value)}
        onBlur={saved.flush}
        className="field-sizing-content max-h-[calc(12*1.3125rem+1.25rem)] min-h-[calc(3*1.3125rem+1.25rem)] max-w-[64ch]"
      />
      <SaveLine state={saved.state} />
      <KeepYourText text={saved.text} editable={editable} state={saved.state} />
    </div>
  );
}
