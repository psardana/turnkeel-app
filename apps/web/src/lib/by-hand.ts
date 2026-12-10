import type { ByHandItem, CardColumn, GateState } from '@turnkeel/protocol';
import type { LaunchAbilities } from './permissions';

/*
 * By hand's Done and its ten-second Undo. Done is
 * the ordinary write of the source item's own tab; Undo is another ordinary write that
 * puts the item back. The toast only remembers what the item was before: there is no
 * undo mechanism behind it.
 *
 * | Source      | Done                                   | Undo, for ten seconds                    |
 * |-------------|----------------------------------------|------------------------------------------|
 * | Card        | Moves to Done (`POST /cards/:id/move`) | Moves back to the column it was in       |
 * | Gate        | Set to Passed (`POST /gates/:id/state`)| Set back to the state it had             |
 * |             | none on a `pass: check` gate     |                                          |
 * | Listing     | none: its rows are ticked in Listings  |                                          |
 * | Post        | Marked posted (`POST /posts/:id/posted`)| `POST /posts/:id/unpost`, back to approved|
 */

/** How long the toast offers Undo. */
export const UNDO_MS = 10_000;

/** One ordinary write of By hand. */
export type ByHandWrite =
  | { kind: 'card'; id: string; column: CardColumn }
  | { kind: 'gate'; id: string; state: GateState }
  /** Mark posted (`POST /posts/:id/posted`) and its Undo (`POST /posts/:id/unpost`). */
  | { kind: 'post'; id: string; move: 'posted' | 'unpost' };

/**
 * Done and its Undo for an item, or null when the item has no Done here: a gate that only
 * its check sets, a listing, or an item the viewer may not change. A post's Done is
 * Mark posted, and its Undo puts it back to `approved`.
 */
export function doneAndUndo(
  item: ByHandItem,
  abilities: Pick<LaunchAbilities, 'moveCards' | 'passGates'> & {
    /** Mark posted and its Undo (`post.send`). */
    sendPosts: boolean;
  },
): { done: ByHandWrite; undo: ByHandWrite } | null {
  switch (item.kind) {
    case 'card':
      if (!abilities.moveCards) return null;
      return {
        done: { kind: 'card', id: item.id, column: 'done' },
        undo: { kind: 'card', id: item.id, column: item.column },
      };
    case 'gate':
      if (!abilities.passGates || item.pass === 'check') return null;
      return {
        done: { kind: 'gate', id: item.id, state: 'passed' },
        undo: { kind: 'gate', id: item.id, state: item.state },
      };
    case 'listing':
      return null;
    case 'post':
      // The server takes the Undo only from the person who marked it, within ten minutes;
      // the page offers it for ten seconds.
      if (!abilities.sendPosts) return null;
      return {
        done: { kind: 'post', id: item.id, move: 'posted' },
        undo: { kind: 'post', id: item.id, move: 'unpost' },
      };
  }
}
