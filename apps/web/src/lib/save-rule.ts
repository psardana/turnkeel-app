import { ApiError } from './api';

/*
 * The save rule: text that a person types is saved 700 ms after the last
 * keystroke, when the box loses focus and when the page is hidden. Until the server
 * confirms, the text is kept on the device and tried again with a growing wait. A save
 * carries the `rev` it was based on; when someone else changed the text meanwhile, both
 * texts are shown and nothing is overwritten. A save the server refuses for good stops
 * trying and says so.
 */

/** How long after the last keystroke a text is saved. */
export const SAVE_DELAY_MS = 700;

/** The wait before try number `attempt` (1, 2, …): 1 s, 2 s, 4 s, … up to 30 s. */
export function retryDelay(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1));
}

/**
 * What a failed save means:
 *
 * - `retry`: the server did not answer, failed on its side or may take it later; keep
 *   the text on the device and try again;
 * - `paused`: the person is no longer signed in (401); keep the text on the device and
 *   keep trying, so it is saved once they have signed in again;
 * - `conflict`: the `rev` was out of date; show both texts;
 * - `refused`: the server will not take it, for good: no permission (403), nothing there
 *   (404), a 409 other than a stale `rev` (an archived card or project, a removed step) or
 *   a text it cannot take (422); stop trying and say why.
 */
export type SaveFailure = 'retry' | 'paused' | 'conflict' | 'refused';

export function classifyFailure(error: unknown): SaveFailure {
  if (!(error instanceof ApiError)) return 'retry';
  if (error.code === 'rev_mismatch') return 'conflict';
  if (error.status === 401) return 'paused';
  if ([403, 404, 409, 422].includes(error.status)) return 'refused';
  return 'retry';
}

/**
 * After a 409: whether the text itself was changed by someone else. When the stored
 * text is still the one the edit started from, only another field moved the `rev`, and
 * the edit is saved again on the new `rev` without asking.
 */
export function conflictOnText(base: string, current: string, mine: string): boolean {
  return current !== base && current !== mine;
}

/** A text being typed, kept on the device until the server has it. */
export interface Draft {
  text: string;
  /** The stored text the edit started from. */
  base: string;
  /** The `rev` the edit started from. */
  rev: number;
}

/**
 * Whose drafts these are: the person signed in, in this browser tab. A draft is kept
 * under both, so a person who signs in after another on the same device never sees the
 * other's text, and two tabs of one person never overwrite or clear each other's
 * drafts.
 */
export interface DraftOwner {
  userId: string;
  tabId: string;
}

const DRAFT_PREFIX = 'turnkeel.draft.';
const TAB_KEY = 'turnkeel.tab';
let pageTab: string | null = null;

function newTabId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  }
}

/** This tab's id, kept in `sessionStorage`, so a reload of the tab keeps it. */
export function tabId(): string {
  try {
    const kept = window.sessionStorage.getItem(TAB_KEY);
    if (kept) return kept;
    const made = newTabId();
    window.sessionStorage.setItem(TAB_KEY, made);
    return made;
  } catch {
    // Without session storage the id lives as long as the page.
    pageTab ??= newTabId();
    return pageTab;
  }
}

export function draftOwner(userId: string): DraftOwner {
  return { userId: userId.toLowerCase(), tabId: tabId() };
}

const ownerPrefix = (owner: DraftOwner) => `${DRAFT_PREFIX}${owner.userId}.${owner.tabId}.`;

/**
 * What a draft is kept for: one field of one item, such as `card.<id>.title` or
 * `note.<step id>`, the ids in lower case.
 */
export const cardTarget = (cardId: string, field: string) =>
  `card.${cardId.toLowerCase()}.${field}`;

const targetKey = (owner: DraftOwner, target: string) => `${ownerPrefix(owner)}${target}`;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isDraft(value: unknown): value is Draft {
  if (typeof value !== 'object' || value === null) return false;
  const draft = value as Record<string, unknown>;
  return (
    typeof draft.text === 'string' &&
    typeof draft.base === 'string' &&
    typeof draft.rev === 'number'
  );
}

/** The draft kept for a target, such as `note.<step id>` (`cardTarget` for a card's field). */
export function loadDraftAt(owner: DraftOwner, target: string): Draft | null {
  try {
    const raw = storage()?.getItem(targetKey(owner, target));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return isDraft(value) ? value : null;
  } catch {
    return null;
  }
}

export function storeDraftAt(owner: DraftOwner, target: string, draft: Draft): void {
  try {
    storage()?.setItem(targetKey(owner, target), JSON.stringify(draft));
  } catch {
    // Without storage the draft lives as long as the page.
  }
}

/**
 * Forgets a draft. With `confirmed`, only when the draft kept is still that text: the
 * text the server has, so a text typed since is kept.
 */
export function clearDraftAt(owner: DraftOwner, target: string, confirmed?: string): void {
  try {
    if (confirmed !== undefined) {
      const kept = loadDraftAt(owner, target);
      if (kept !== null && kept.text !== confirmed) return;
    }
    storage()?.removeItem(targetKey(owner, target));
  } catch {
    // Nothing was kept.
  }
}

export function loadDraft(owner: DraftOwner, cardId: string, field: string): Draft | null {
  return loadDraftAt(owner, cardTarget(cardId, field));
}

export function storeDraft(owner: DraftOwner, cardId: string, field: string, draft: Draft): void {
  storeDraftAt(owner, cardTarget(cardId, field), draft);
}

export function clearDraft(
  owner: DraftOwner,
  cardId: string,
  field: string,
  confirmed?: string,
): void {
  clearDraftAt(owner, cardTarget(cardId, field), confirmed);
}

/**
 * Forgets every draft of a person on this device, in every tab, and the drafts kept
 * before drafts had an owner. Called on sign-out.
 */
export function clearDrafts(userId: string | null): void {
  const store = storage();
  if (!store) return;
  try {
    const mine = userId === null ? null : `${DRAFT_PREFIX}${userId.toLowerCase()}.`;
    const legacy = [`${DRAFT_PREFIX}card.`, `${DRAFT_PREFIX}status.`];
    const doomed: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key === null || !key.startsWith(DRAFT_PREFIX)) continue;
      if (mine === null || key.startsWith(mine) || legacy.some((old) => key.startsWith(old))) {
        doomed.push(key);
      }
    }
    for (const key of doomed) store.removeItem(key);
  } catch {
    // Nothing more can be done.
  }
}

/**
 * A status line being written: kept on the device until the line is added.
 * `key` is the `Idempotency-Key` of its add, made when Add line is first pressed and kept
 * with the text, so a retry never adds a second line.
 */
export interface StatusDraft {
  text: string;
  key: string | null;
}

const statusKey = (owner: DraftOwner, cardId: string) =>
  `${ownerPrefix(owner)}status.${cardId.toLowerCase()}`;

export function loadStatusDraft(owner: DraftOwner, cardId: string): StatusDraft | null {
  try {
    const raw = storage()?.getItem(statusKey(owner, cardId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value.text !== 'string') return null;
    return { text: value.text, key: typeof value.key === 'string' ? value.key : null };
  } catch {
    return null;
  }
}

export function storeStatusDraft(owner: DraftOwner, cardId: string, draft: StatusDraft): void {
  try {
    if (draft.text === '' && draft.key === null) storage()?.removeItem(statusKey(owner, cardId));
    else storage()?.setItem(statusKey(owner, cardId), JSON.stringify(draft));
  } catch {
    // Without storage the draft lives as long as the page.
  }
}

/** Forgets a status-line draft; with `added`, only when it is still the line that key added. */
export function clearStatusDraft(owner: DraftOwner, cardId: string, added?: string): void {
  try {
    if (added !== undefined) {
      const kept = loadStatusDraft(owner, cardId);
      if (kept !== null && kept.key !== added) return;
    }
    storage()?.removeItem(statusKey(owner, cardId));
  } catch {
    // Nothing was kept.
  }
}
