import type { CardView } from '@turnkeel/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { currentOfConflict } from '@/lib/cards';
import { cardTarget, draftOwner, loadDraftAt } from '@/lib/save-rule';
import {
  createSaver,
  type SaveState,
  type Saver,
  type SaverOptions,
  type TextField,
} from '@/lib/text-saver';

export type { SaveState, TextField };

/** What a box shows, for one saver. */
interface Shown {
  saver: Saver | null;
  text: string;
  state: SaveState;
  dirty: boolean;
}

const notReady = () => Promise.reject(new Error('The saver has no save yet.'));

/**
 * The save rule for one text, as a hook over `createSaver`: the text the box
 * shows, where its save stands, and what the box calls on typing, on blur and to settle
 * two texts.
 *
 * A saver belongs to one target (one field of one item) and one person in one tab. When
 * the target changes under the hook, a new saver is made, and the old one is flushed and
 * disposed: the old item's text goes to the old item, and nothing of it reaches the new
 * one. Only the saver in use changes what the box shows. `save` is the write of the
 * target the hook shows now; each saver keeps the one it was given last while it was in
 * use, so it writes its own item.
 */
export function useSavedValue({
  target,
  userId,
  stored,
  rev,
  save,
  theirsOf,
}: {
  target: string;
  /** The person signed in, whose drafts these are. */
  userId: string;
  stored: string;
  rev: number;
  save: SaverOptions['save'];
  theirsOf: SaverOptions['theirsOf'];
}) {
  const [shown, setShown] = useState<Shown>({
    saver: null,
    text: stored,
    state: { kind: 'idle' },
    dirty: false,
  });
  const saver = useMemo(() => {
    let made: Saver | null = null;
    const mine = (now: Shown) => now.saver === made;
    made = createSaver({
      target,
      owner: draftOwner(userId),
      save: notReady,
      theirsOf: () => null,
      onText: (text) => setShown((now) => (mine(now) ? { ...now, text } : now)),
      onState: (state, dirty) => setShown((now) => (mine(now) ? { ...now, state, dirty } : now)),
    });
    return made;
  }, [target, userId]);

  let current = shown;
  if (shown.saver !== saver) {
    // Another target or person: its own text, a draft of its own when one is kept.
    const draft = loadDraftAt(draftOwner(userId), target);
    current = {
      saver,
      text: draft?.text ?? stored,
      state: { kind: 'idle' },
      dirty: draft !== null,
    };
    setShown(current);
  }

  // The saver writes its own item, whatever item the hook shows by then.
  useEffect(() => saver.setSave(save), [saver, save]);
  useEffect(() => saver.setTheirsOf(theirsOf), [saver, theirsOf]);
  useEffect(() => saver.setStored(stored, rev), [saver, stored, rev]);

  // The dispose that the cleanup below plans, kept so that an effect run again at once
  // for the same saver (React's StrictMode does that) can call it off.
  const disposing = useRef<{ saver: Saver; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    if (disposing.current?.saver === saver) {
      clearTimeout(disposing.current.timer);
      disposing.current = null;
    }
    saver.resume();
    const onHide = () => {
      if (document.visibilityState === 'hidden') saver.flush();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      // A draft that still waits is sent once more, to its own item, and stays on the
      // device until the server has it; the saver then stops for good.
      saver.flush();
      disposing.current = { saver, timer: setTimeout(() => saver.dispose(), 0) };
    };
  }, [saver]);

  return {
    text: current.text,
    state: current.state,
    dirty: current.dirty,
    setText: (next: string) => {
      setShown((now) => (now.saver === saver ? { ...now, text: next } : now));
      saver.type(next);
    },
    flush: () => saver.flush(),
    keepMine: () => saver.keepMine(current.text),
    useTheirs: () => saver.useTheirs(),
  };
}

/**
 * The save rule for a card's title or body: `useSavedValue` with the card's
 * PATCH, which answers with the open card, and the card of a 409. `save` names the
 * card it writes, and each saver passes its own.
 */
export function useSavedText({
  cardId,
  field,
  userId,
  stored,
  rev,
  save,
}: {
  cardId: string;
  field: TextField;
  userId: string;
  stored: string;
  rev: number;
  save: (cardId: string, text: string, rev: number) => Promise<CardView>;
}) {
  const bound = useMemo(
    () => async (text: string, base: number) => {
      const view = await save(cardId, text, base);
      return { text: view.card[field], rev: view.card.rev };
    },
    [save, cardId, field],
  );
  const theirsOf = useMemo(
    () => (error: unknown) => {
      const card = currentOfConflict(error);
      return card === null
        ? null
        : { text: card[field], rev: card.rev, by: card.updatedBy, at: card.updatedAt };
    },
    [field],
  );
  return useSavedValue({
    target: cardTarget(cardId, field),
    userId,
    stored,
    rev,
    save: bound,
    theirsOf,
  });
}
