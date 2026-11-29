import { describe, expect, it } from 'vitest';
import { checkBlockedBy, type BlockingEdge } from './index.js';

const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const p2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(edges: BlockingEdge[]) {
  const byId = new Map(edges.map((edge) => [edge.id, edge]));
  return (cardId: string) => byId.get(cardId.toLowerCase());
}

describe('a blockedBy that makes a cycle or names another project is refused', () => {
  const a = { id: id(1), projectId: p1, blockedBy: [] };
  const b = { id: id(2), projectId: p1, blockedBy: [id(1)] };
  const c = { id: id(3), projectId: p1, blockedBy: [id(2)] };
  const elsewhere = { id: id(9), projectId: p2, blockedBy: [] };
  const cards = world([a, b, c, elsewhere]);

  it('takes blockers of the same project that make no cycle', () => {
    expect(checkBlockedBy(c, [id(1), id(2)], cards)).toBeNull();
    expect(checkBlockedBy(a, [], cards)).toBeNull();
  });

  it('refuses a card that blocks itself', () => {
    expect(checkBlockedBy(a, [id(1)], cards)).toEqual({ code: 'blocked_cycle', cardId: id(1) });
  });

  it('refuses a cycle of two cards and a longer one, naming the blocker that closes it', () => {
    expect(checkBlockedBy(a, [id(2)], cards)).toEqual({ code: 'blocked_cycle', cardId: id(2) });
    expect(checkBlockedBy(a, [id(3)], cards)).toEqual({ code: 'blocked_cycle', cardId: id(3) });
  });

  it('a cycle through a done or archived card is still a cycle', () => {
    // The check has no field for done or archived: every card's edges count.
    const done = { id: id(4), projectId: p1, blockedBy: [id(5)] };
    const top = { id: id(5), projectId: p1, blockedBy: [] };
    expect(checkBlockedBy(top, [id(4)], world([done, top]))).toEqual({
      code: 'blocked_cycle',
      cardId: id(4),
    });
  });

  it('refuses a card of another project, and says when no card has the id', () => {
    expect(checkBlockedBy(a, [id(9)], cards)).toEqual({
      code: 'blocked_other_project',
      cardId: id(9),
    });
    expect(checkBlockedBy(a, [id(77)], cards)).toEqual({
      code: 'blocked_unknown',
      cardId: id(77),
    });
  });
});
