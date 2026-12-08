import type { CardView, PrincipalRef } from '@turnkeel/protocol';
import { errorMessage } from './api';
import { currentOfConflict } from './cards';
import {
  SAVE_DELAY_MS,
  cardTarget,
  classifyFailure,
  clearDraftAt,
  conflictOnText,
  loadDraftAt,
  retryDelay,
  storeDraftAt,
  type Draft,
  type DraftOwner,
} from './save-rule';

/** Where a text being typed stands. */
export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: Date }
  /** "Not saved yet. It stays on this device and keeps trying." */
  | { kind: 'retrying' }
  /** Signed out (401): "Sign in again to save. Your text stays on this device." */
  | { kind: 'paused' }
  /** "Not saved. <message> It will not try again." */
  | { kind: 'refused'; message: string }
  /** Someone else changed the text: both texts are shown, nothing is overwritten. */
  | { kind: 'conflict'; theirs: string; by: PrincipalRef; at: string; rev: number };

export type TextField = 'title' | 'body';

/** A text as the server holds it, with the `rev` it has there. */
export interface StoredText {
  text: string;
  rev: number;
}

/** The text someone else saved meanwhile, from a 409 `rev_mismatch`: who, when and at which rev. */
export interface TheirText extends StoredText {
  by: PrincipalRef;
  at: string;
}

export interface SaverOptions {
  /** What the draft is kept for on the device, such as `card.<id>.title` or `note.<step id>`. */
  target: string;
  /** Whose drafts: the person signed in, in this tab. */
  owner: DraftOwner;
  /** Sends the text with the `rev` it was based on, and answers with the text the server took. */
  save: (text: string, rev: number) => Promise<StoredText>;
  /** The text as it is now, from a 409 of a stale `rev`; null for any other error. */
  theirsOf: (error: unknown) => TheirText | null;
  /** The text the box shows changed (a draft kept on the device, or theirs taken). */
  onText: (text: string) => void;
  onState: (state: SaveState, dirty: boolean) => void;
  /** Timers, for tests. */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface TextSaverOptions extends Omit<SaverOptions, 'target' | 'save' | 'theirsOf'> {
  cardId: string;
  field: TextField;
  /** Sends the PATCH with the `rev` it was based on, and answers with the open card. */
  save: (text: string, rev: number) => Promise<CardView>;
}

/**
 * The save rule for one field of one card: `createSaver` with the card's PATCH, which
 * answers with the open card, and the card of a 409.
 */
export function createTextSaver(options: TextSaverOptions) {
  const { cardId, field, save, ...rest } = options;
  let send = save;
  const saver = createSaver({
    ...rest,
    target: cardTarget(cardId, field),
    save: async (text, rev) => {
      const view = await send(text, rev);
      return { text: view.card[field], rev: view.card.rev };
    },
    theirsOf: (error) => {
      const current = currentOfConflict(error);
      return current === null
        ? null
        : { text: current[field], rev: current.rev, by: current.updatedBy, at: current.updatedAt };
    },
  });
  return {
    ...saver,
    get state() {
      return saver.state;
    },
    get dirty() {
      return saver.dirty;
    },
    setSave(next: TextSaverOptions['save']) {
      send = next;
    },
  };
}

/**
 * The save rule for one text, without React: the draft is kept on the
 * device until the server has it; a save goes 700 ms after the last keystroke, on
 * `flush` (blur, page hidden); a failure that may pass is tried again with a growing
 * wait; a 409 whose text changed shows both texts; a refusal for good stops trying and
 * says so. A saver belongs to one text of one item, and once disposed it starts nothing
 * and tells nobody anything; a save already on its way can still clear the draft it
 * sent, when the server confirms it.
 */
export function createSaver(options: SaverOptions) {
  const { target, owner } = options;
  let theirsOf = options.theirsOf;
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let save = options.save;
  let draft: Draft | null = loadDraftAt(owner, target);
  let timer: unknown = null;
  let inFlight = false;
  let attempts = 0;
  let state: SaveState = { kind: 'idle' };
  let stored = { text: '', rev: 0 };
  let disposed = false;

  const set = (next: SaveState) => {
    state = next;
    if (!disposed) options.onState(state, draft !== null);
  };
  /** Keeps a draft, or forgets it; `confirmed` is the text the server has just taken. */
  const keep = (next: Draft | null, confirmed?: string) => {
    draft = next;
    if (next === null) clearDraftAt(owner, target, confirmed);
    else storeDraftAt(owner, target, next);
  };
  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const later = (ms: number) => {
    stop();
    if (disposed) return;
    timer = setTimer(() => {
      timer = null;
      void saveNow();
    }, ms);
  };

  async function saveNow(): Promise<void> {
    stop();
    const sent = draft;
    if (sent === null || inFlight || state.kind === 'conflict') return;
    if (sent.text === sent.base) {
      keep(null);
      set({ kind: 'idle' });
      return;
    }
    inFlight = true;
    set({ kind: 'saving' });
    try {
      const answer = await save(sent.text, sent.rev);
      attempts = 0;
      if (draft !== null && draft.text !== sent.text) {
        // More was typed while this save was on its way: it goes next, on the new rev.
        keep({ text: draft.text, base: answer.text, rev: answer.rev });
        later(SAVE_DELAY_MS);
      } else {
        keep(null, sent.text);
      }
      inFlight = false;
      set({ kind: 'saved', at: new Date() });
    } catch (error) {
      inFlight = false;
      const failure = classifyFailure(error);
      if (failure === 'retry' || failure === 'paused') {
        // The text stays on the device and is tried again, signed out included: once the
        // person has signed in again, the next try saves it.
        attempts += 1;
        set({ kind: failure === 'paused' ? 'paused' : 'retrying' });
        later(retryDelay(attempts));
        return;
      }
      if (failure === 'conflict') {
        const current = theirsOf(error);
        const mine = draft ?? sent;
        if (current === null) {
          set({ kind: 'refused', message: errorMessage(error) });
        } else if (!conflictOnText(mine.base, current.text, mine.text)) {
          // Only another field moved the rev: the text is saved again on the new one.
          keep({ ...mine, base: current.text, rev: current.rev });
          if (!disposed) await saveNow();
        } else {
          set({
            kind: 'conflict',
            theirs: current.text,
            by: current.by,
            at: current.at,
            rev: current.rev,
          });
        }
        return;
      }
      // Refused for good: the text stays in the box, and the device stops keeping it.
      draft = null;
      clearDraftAt(owner, target, sent.text);
      set({ kind: 'refused', message: errorMessage(error) });
    }
  }

  return {
    get state() {
      return state;
    },
    get dirty() {
      return draft !== null;
    },
    /** The text and rev as the server holds them now. */
    setStored(text: string, rev: number) {
      if (disposed) return;
      stored = { text, rev };
      if (draft === null) options.onText(text);
    },
    setSave(next: SaverOptions['save']) {
      save = next;
    },
    setTheirsOf(next: SaverOptions['theirsOf']) {
      theirsOf = next;
    },
    /** A draft left by an earlier page is tried again, or dropped when it is saved already. */
    resume() {
      if (draft === null || disposed) return;
      if (draft.text === stored.text) keep(null, draft.text);
      else void saveNow();
    },
    type(text: string) {
      if (disposed) return;
      keep(draft === null ? { text, base: stored.text, rev: stored.rev } : { ...draft, text });
      if (state.kind !== 'conflict' && state.kind !== 'refused') set({ kind: 'idle' });
      else options.onState(state, true);
      if (state.kind !== 'conflict') later(SAVE_DELAY_MS);
    },
    flush() {
      if (draft !== null && !disposed) void saveNow();
    },
    /** Both texts were shown: save mine over theirs, now that theirs has been seen. */
    keepMine(text: string) {
      if (state.kind !== 'conflict') return;
      keep({ text: draft?.text ?? text, base: state.theirs, rev: state.rev });
      set({ kind: 'idle' });
      void saveNow();
    },
    /**
     * Both texts were shown: drop mine and take theirs. Theirs, at the `rev` the 409
     * gave, is the stored text from now on, so the next edit starts from it and the
     * same conflict does not come back.
     */
    useTheirs() {
      if (state.kind !== 'conflict') return;
      const theirs = state.theirs;
      stored = { text: theirs, rev: state.rev };
      keep(null);
      options.onText(theirs);
      set({ kind: 'idle' });
    },
    /** Stops for good: no timer, no further save, and no word to the page. */
    dispose() {
      disposed = true;
      stop();
    },
  };
}

export type TextSaver = ReturnType<typeof createTextSaver>;
export type Saver = ReturnType<typeof createSaver>;
