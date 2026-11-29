/** What the check of `blockedBy` needs of a card: its project and what it is blocked by. */
export interface BlockingEdge {
  readonly id: string;
  readonly projectId: string;
  readonly blockedBy: readonly string[];
}

/**
 * Why a new `blockedBy` cannot be stored, with the card it names:
 *
 * - `blocked_cycle`: the card would wait on itself, through one blocker or a chain of them;
 * - `blocked_other_project`: a blocker is a card of another project;
 * - `blocked_unknown`: no card of the workspace has the id.
 */
export type BlockedByProblem = {
  readonly code: 'blocked_cycle' | 'blocked_other_project' | 'blocked_unknown';
  readonly cardId: string;
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * R41: a change to a card's `blockedBy` that would make a cycle, or that names a card in
 * another project, is refused, on every channel. `cards` finds any card of the
 * workspace by id, with the `blockedBy` it has now; the card being changed is read with
 * its new list. Done and archived cards count: a cycle through them is still a cycle.
 * Answers null when the list may be stored.
 */
export function checkBlockedBy(
  card: { readonly id: string; readonly projectId: string },
  blockedBy: readonly string[],
  cards: (id: string) => BlockingEdge | undefined,
): BlockedByProblem | null {
  for (const id of blockedBy) {
    if (same(id, card.id)) return { code: 'blocked_cycle', cardId: id };
    const blocker = cards(id);
    if (!blocker) return { code: 'blocked_unknown', cardId: id };
    if (!same(blocker.projectId, card.projectId)) {
      return { code: 'blocked_other_project', cardId: id };
    }
  }

  // A cycle: a new blocker waits, through its own blockers, on the card itself. The
  // answer names that blocker, which is the one the request added.
  const edgesOf = (id: string): readonly string[] =>
    same(id, card.id) ? blockedBy : (cards(id)?.blockedBy ?? []);
  const seen = new Set<string>();
  for (const start of blockedBy) {
    const stack = [start];
    while (stack.length > 0) {
      const id = stack.pop()!.toLowerCase();
      if (same(id, card.id)) return { code: 'blocked_cycle', cardId: start };
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...edgesOf(id));
    }
  }
  return null;
}
