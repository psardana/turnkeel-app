import type { CardView } from '@turnkeel/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tileOf, viewOf } from '@/testing/cards';
import { ApiError } from './api';
import {
  classifyFailure,
  clearDrafts,
  draftOwner,
  loadDraft as loadOwned,
  loadDraftAt,
  retryDelay,
  SAVE_DELAY_MS,
  storeDraft,
  type DraftOwner,
} from './save-rule';
import { noteOfConflict } from './testing';
import { createSaver, createTextSaver, type SaveState } from './text-saver';

const CARD = tileOf();
const USER = '00000000-0000-4000-8000-0000000000aa';
const OWNER: DraftOwner = { userId: USER, tabId: 'tab-a' };
const loadDraft = (cardId: string, field: string, owner: DraftOwner = OWNER) =>
  loadOwned(owner, cardId, field);

/** A saver whose timers the test runs by hand, with what it shows. */
function saverWith(
  save: (text: string, rev: number) => Promise<CardView>,
  owner: DraftOwner = OWNER,
) {
  const timers: { run: () => void; ms: number }[] = [];
  const shown = { text: '', state: { kind: 'idle' } as SaveState };
  const saver = createTextSaver({
    cardId: CARD.id,
    field: 'title',
    owner,
    save,
    onText: (text) => (shown.text = text),
    onState: (state) => (shown.state = state),
    setTimer: (run, ms) => {
      timers.push({ run, ms });
      return timers.length;
    },
    clearTimer: () => undefined,
  });
  saver.setStored(CARD.title, 3);
  const tick = async () => {
    const next = timers.shift();
    next?.run();
    await vi.waitFor(() => expect(shown.state.kind).not.toBe('saving'));
    return next?.ms;
  };
  return { saver, shown, timers, tick };
}

const conflict = (title: string, rev: number) =>
  new ApiError({
    status: 409,
    code: 'rev_mismatch',
    message: 'Someone changed it.',
    rule: 'R51',
    body: {
      error: { code: 'rev_mismatch', message: 'Someone changed it.', rule: 'R51' },
      current: { ...viewOf(tileOf({ title, rev })).card },
    },
  });

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the save rule', () => {
  it('saves 700 ms after the last keystroke, with the rev it was based on, and keeps nothing after', async () => {
    const save = vi.fn((text: string) => Promise.resolve(viewOf(tileOf({ title: text, rev: 4 }))));
    const { saver, shown, tick } = saverWith(save);
    saver.type('Write the short store description');
    expect(loadDraft(CARD.id, 'title')?.text).toBe('Write the short store description');
    expect(await tick()).toBe(SAVE_DELAY_MS);
    expect(save).toHaveBeenCalledWith('Write the short store description', 3);
    expect(shown.state.kind).toBe('saved');
    expect(loadDraft(CARD.id, 'title')).toBeNull();
  });

  it('keeps the text on the device and tries again with a growing wait when the server cannot be reached', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(new ApiError({ status: 0, code: 'network', message: 'No answer.' }))
      .mockRejectedValueOnce(new ApiError({ status: 503, code: 'internal', message: 'Down.' }))
      .mockResolvedValue(viewOf(tileOf({ title: 'New', rev: 4 })));
    const { saver, shown, tick } = saverWith(save);
    saver.type('New');
    await tick();
    expect(shown.state).toEqual({ kind: 'retrying' });
    expect(loadDraft(CARD.id, 'title')?.text).toBe('New');
    expect(await tick()).toBe(retryDelay(1));
    expect(await tick()).toBe(retryDelay(2));
    expect(shown.state.kind).toBe('saved');
    expect(save).toHaveBeenCalledTimes(3);
    expect(retryDelay(1)).toBeLessThan(retryDelay(2));
  });

  it('shows both texts when someone else changed the text, and overwrites nothing', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(conflict('Theirs', 5));
    const { saver, shown, tick, timers } = saverWith(save);
    saver.type('Mine');
    await tick();
    expect(shown.state).toMatchObject({ kind: 'conflict', theirs: 'Theirs', rev: 5 });
    // Nothing more is sent until the person chooses, and the draft stays on the device.
    expect(timers).toHaveLength(0);
    expect(loadDraft(CARD.id, 'title')?.text).toBe('Mine');

    save.mockResolvedValueOnce(viewOf(tileOf({ title: 'Mine', rev: 6 })));
    saver.keepMine('Mine');
    await vi.waitFor(() => expect(shown.state.kind).toBe('saved'));
    expect(save).toHaveBeenLastCalledWith('Mine', 5);
  });

  it('takes their text and drops the draft on Use theirs', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(conflict('Theirs', 5));
    const { saver, shown, tick } = saverWith(save);
    saver.type('Mine');
    await tick();
    saver.useTheirs();
    expect(shown.text).toBe('Theirs');
    expect(shown.state.kind).toBe('idle');
    expect(loadDraft(CARD.id, 'title')).toBeNull();
  });

  it('saves again on the new rev when only another field moved it', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(conflict(CARD.title, 7))
      .mockResolvedValueOnce(viewOf(tileOf({ title: 'Mine', rev: 8 })));
    const { saver, shown, tick } = saverWith(save);
    saver.type('Mine');
    await tick();
    await vi.waitFor(() => expect(shown.state.kind).toBe('saved'));
    expect(save).toHaveBeenLastCalledWith('Mine', 7);
  });

  it('stops for good and says why when the server refuses, keeping the text in the box', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(
        new ApiError({ status: 409, code: 'card_archived', message: 'This card is archived.' }),
      );
    const { saver, shown, tick, timers } = saverWith(save);
    saver.type('Mine');
    await tick();
    expect(shown.state).toEqual({ kind: 'refused', message: 'This card is archived.' });
    expect(timers).toHaveLength(0);
  });

  it('tries a draft that an earlier page left on the device again', async () => {
    storeDraft(OWNER, CARD.id, 'title', { text: 'Left behind', base: CARD.title, rev: 3 });
    const save = vi.fn((text: string) => Promise.resolve(viewOf(tileOf({ title: text, rev: 4 }))));
    const { saver, shown } = saverWith(save);
    saver.resume();
    await vi.waitFor(() => expect(shown.state.kind).toBe('saved'));
    expect(save).toHaveBeenCalledWith('Left behind', 3);
  });

  it('after Use theirs, the next edit starts from their text and rev, so the conflict does not come back', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(conflict('Theirs', 5))
      .mockResolvedValueOnce(viewOf(tileOf({ title: 'Theirs, edited', rev: 6 })));
    const { saver, shown, tick } = saverWith(save);
    saver.type('Mine');
    await tick();
    saver.useTheirs();
    saver.type('Theirs, edited');
    expect(loadDraft(CARD.id, 'title')).toEqual({
      text: 'Theirs, edited',
      base: 'Theirs',
      rev: 5,
    });
    await tick();
    expect(save).toHaveBeenLastCalledWith('Theirs, edited', 5);
    expect(shown.state.kind).toBe('saved');
  });

  it('a draft belongs to one person and one tab: another tab neither sees nor clears it', async () => {
    let answer: (view: CardView) => void = () => undefined;
    const held = vi.fn(() => new Promise<CardView>((resolve) => (answer = resolve)));
    const first = saverWith(held, { userId: USER, tabId: 'tab-a' });
    first.saver.type('Typed in tab A');
    void first.tick();
    const other = saverWith((text) => Promise.resolve(viewOf(tileOf({ title: text, rev: 4 }))), {
      userId: USER,
      tabId: 'tab-b',
    });
    expect(other.shown.text).toBe(CARD.title);
    other.saver.type('Typed in tab B');
    await other.tick();
    expect(other.shown.state.kind).toBe('saved');
    // Tab B's save cleared tab B's draft only.
    expect(loadDraft(CARD.id, 'title', { userId: USER, tabId: 'tab-a' })?.text).toBe(
      'Typed in tab A',
    );
    // Another person on the same device sees nothing of it.
    expect(loadDraft(CARD.id, 'title', { userId: 'someone-else', tabId: 'tab-a' })).toBeNull();
    answer(viewOf(tileOf({ title: 'Typed in tab A', rev: 5 })));
    await vi.waitFor(() => expect(first.shown.state.kind).toBe('saved'));
    expect(loadDraft(CARD.id, 'title', { userId: USER, tabId: 'tab-a' })).toBeNull();
  });

  it('forgets a draft only when it is still the text the server took', async () => {
    let answer: (view: CardView) => void = () => undefined;
    const save = vi.fn(() => new Promise<CardView>((resolve) => (answer = resolve)));
    const { saver, shown, tick } = saverWith(save);
    saver.type('First');
    void tick();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    // Another page of this tab kept a newer text meanwhile.
    storeDraft(OWNER, CARD.id, 'title', { text: 'Newer', base: CARD.title, rev: 3 });
    answer(viewOf(tileOf({ title: 'First', rev: 4 })));
    await vi.waitFor(() => expect(shown.state.kind).toBe('saved'));
    expect(loadDraft(CARD.id, 'title')?.text).toBe('Newer');
  });

  it('a disposed saver starts nothing and tells nobody, and its draft waits on the device', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValue(new ApiError({ status: 0, code: 'network', message: 'No answer.' }));
    const { saver, shown, timers } = saverWith(save);
    saver.type('Mine');
    saver.flush();
    saver.dispose();
    const atDispose = shown.state.kind;
    const planned = timers.length;
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The failure that followed was told to nobody, and no retry was planned.
    expect(shown.state.kind).toBe(atDispose);
    expect(timers).toHaveLength(planned);
    saver.type('More');
    saver.flush();
    saver.setStored('Theirs', 9);
    expect(timers).toHaveLength(planned);
    expect(save).toHaveBeenCalledTimes(1);
    expect(shown.text).toBe(CARD.title);
    expect(loadDraft(CARD.id, 'title')?.text).toBe('Mine');
  });

  it('sign-out forgets every draft of that person, in every tab, and nobody else’s', () => {
    const draft = { text: 'x', base: '', rev: 1 };
    storeDraft({ userId: USER, tabId: 'tab-a' }, CARD.id, 'title', draft);
    storeDraft({ userId: USER, tabId: 'tab-b' }, CARD.id, 'body', draft);
    storeDraft({ userId: 'someone-else', tabId: 'tab-a' }, CARD.id, 'title', draft);
    window.localStorage.setItem(`turnkeel.draft.card.${CARD.id}.title`, JSON.stringify(draft));
    window.localStorage.setItem('turnkeel.theme', 'dark');
    clearDrafts(USER);
    expect(loadDraft(CARD.id, 'title', { userId: USER, tabId: 'tab-a' })).toBeNull();
    expect(loadDraft(CARD.id, 'body', { userId: USER, tabId: 'tab-b' })).toBeNull();
    expect(loadDraft(CARD.id, 'title', { userId: 'someone-else', tabId: 'tab-a' })).not.toBeNull();
    expect(window.localStorage.getItem(`turnkeel.draft.card.${CARD.id}.title`)).toBeNull();
    expect(window.localStorage.getItem('turnkeel.theme')).toBe('dark');
  });

  it('keeps one tab id per tab, across reloads', () => {
    window.sessionStorage.clear();
    const one = draftOwner(USER);
    expect(draftOwner(USER)).toEqual(one);
    window.sessionStorage.clear();
    expect(draftOwner(USER).tabId).not.toBe(one.tabId);
  });

  it('sorts failures: retry what may pass, show both texts on a stale rev, stop on a refusal', () => {
    expect(classifyFailure(new ApiError({ status: 0, code: 'network', message: '' }))).toBe(
      'retry',
    );
    expect(classifyFailure(new ApiError({ status: 500, code: 'internal', message: '' }))).toBe(
      'retry',
    );
    expect(classifyFailure(new ApiError({ status: 409, code: 'rev_mismatch', message: '' }))).toBe(
      'conflict',
    );
    expect(classifyFailure(new ApiError({ status: 403, code: 'forbidden', message: '' }))).toBe(
      'refused',
    );
    expect(classifyFailure(new TypeError('offline'))).toBe('retry');
  });

  it('a 401 pauses and keeps the text; only 403, 404, 422 and a 409 other than a stale rev refuse for good', () => {
    const failure = (status: number, code: ApiError['code']) =>
      classifyFailure(new ApiError({ status, code, message: '' }));
    expect(failure(401, 'unauthorized')).toBe('paused');
    expect(failure(403, 'forbidden')).toBe('refused');
    expect(failure(404, 'not_found')).toBe('refused');
    expect(failure(409, 'step_removed')).toBe('refused');
    expect(failure(409, 'project_archived')).toBe('refused');
    expect(failure(422, 'unprocessable')).toBe('refused');
    expect(failure(409, 'rev_mismatch')).toBe('conflict');
    // Anything else may pass: the text stays on the device and is tried again.
    expect(failure(400, 'bad_request')).toBe('retry');
    expect(failure(413, 'payload_too_large')).toBe('retry');
    expect(failure(429, 'too_many_requests')).toBe('retry');
  });

  it('a save answered 401 keeps the device copy, says to sign in again, and saves once the person has', async () => {
    const save = vi
      .fn<(text: string, rev: number) => Promise<CardView>>()
      .mockRejectedValueOnce(
        new ApiError({ status: 401, code: 'unauthorized', message: 'Sign in first.' }),
      )
      .mockRejectedValueOnce(
        new ApiError({ status: 401, code: 'unauthorized', message: 'Sign in first.' }),
      )
      .mockResolvedValue(viewOf(tileOf({ title: 'Mine', rev: 4 })));
    const { saver, shown, tick, timers } = saverWith(save);
    saver.type('Mine');
    await tick();
    expect(shown.state).toEqual({ kind: 'paused' });
    expect(saver.dirty).toBe(true);
    expect(loadDraft(CARD.id, 'title')?.text).toBe('Mine');
    expect(timers).toHaveLength(1);
    await tick();
    expect(shown.state).toEqual({ kind: 'paused' });
    // Signed in again: the next try is saved and the device copy forgotten.
    await tick();
    expect(shown.state.kind).toBe('saved');
    expect(loadDraft(CARD.id, 'title')).toBeNull();
  });
});

describe('the save rule for a note on a step', () => {
  const STEP = '00000000-0000-4000-8000-0000000000bb';

  function noteSaver(save: (text: string, rev: number) => Promise<{ text: string; rev: number }>) {
    const timers: (() => void)[] = [];
    const shown = { text: '', state: { kind: 'idle' } as SaveState };
    const saver = createSaver({
      target: `note.${STEP}`,
      owner: OWNER,
      save,
      theirsOf: noteOfConflict,
      onText: (text) => (shown.text = text),
      onState: (state) => (shown.state = state),
      setTimer: (run) => timers.push(run),
      clearTimer: () => undefined,
    });
    const tick = async () => {
      timers.shift()?.();
      await vi.waitFor(() => expect(shown.state.kind).not.toBe('saving'));
    };
    return { saver, shown, tick };
  }

  it('a first note is saved on rev 0, kept per person and tab under its step, and forgotten once saved', async () => {
    const save = vi.fn((text: string) => Promise.resolve({ text, rev: 1 }));
    const { saver, tick } = noteSaver(save);
    saver.setStored('', 0);
    saver.type('Closes by itself.');
    expect(loadDraftAt(OWNER, `note.${STEP}`)?.text).toBe('Closes by itself.');
    expect(loadDraftAt({ ...OWNER, tabId: 'tab-b' }, `note.${STEP}`)).toBeNull();
    await tick();
    expect(save).toHaveBeenCalledWith('Closes by itself.', 0);
    expect(loadDraftAt(OWNER, `note.${STEP}`)).toBeNull();
  });

  it('a note another tab saved meanwhile shows both texts and overwrites nothing', async () => {
    const theirs = new ApiError({
      status: 409,
      code: 'rev_mismatch',
      message: 'Changed elsewhere.',
      body: {
        error: { code: 'rev_mismatch', message: 'Changed elsewhere.' },
        current: {
          id: '00000000-0000-4000-8000-0000000000cc',
          stepId: STEP,
          userId: USER,
          text: 'From the other tab',
          rev: 1,
          at: '2026-11-12T10:00:00.000Z',
          agentId: null,
          quote: null,
        },
      },
    });
    const save = vi.fn(() => Promise.reject(theirs));
    const { saver, shown, tick } = noteSaver(save);
    saver.setStored('', 0);
    saver.type('From this tab');
    await tick();
    expect(shown.state).toMatchObject({ kind: 'conflict', theirs: 'From the other tab', rev: 1 });
    expect(loadDraftAt(OWNER, `note.${STEP}`)?.text).toBe('From this tab');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a refusal for good, such as a removed step, stops and says why', async () => {
    const save = vi.fn(() =>
      Promise.reject(
        new ApiError({ status: 409, code: 'conflict', message: 'This step was removed.' }),
      ),
    );
    const { saver, shown, tick } = noteSaver(save);
    saver.setStored('', 0);
    saver.type('Too late');
    await tick();
    expect(shown.state).toEqual({ kind: 'refused', message: 'This step was removed.' });
  });
});
