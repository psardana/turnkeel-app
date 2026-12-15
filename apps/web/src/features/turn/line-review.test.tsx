import { cleanup, render, screen } from '@testing-library/react';
import type { Ref, TurnLine } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { namesOf } from '@/lib/holders';
import { ME } from '@/testing/cards';
import { testId } from '@/testing/events';
import { ListLine } from './turn-page';

/*
 * Asset and Post lines of Your turn: the kind label, the title, the
 * key where the kind has one, and the one line of context.
 */

const SAM = testId(11);
const names = namesOf({
  people: [{ userId: SAM, name: 'Sam', handle: 'sam' }],
  agents: [{ id: testId(12), name: 'builder', kind: 'claude-code' }],
  parties: [],
});

function show(line: Omit<TurnLine, 'tab' | 'projectId' | 'count' | 'at'>) {
  render(
    <ul>
      <ListLine
        line={{
          ...line,
          tab: 'review',
          projectId: testId(2),
          count: 1,
          at: '2026-11-11T09:00:00.000Z',
        }}
        form="full"
        viewer={ME}
        names={names}
        onChoose={() => undefined}
        href={(item) => `/w/acme/turn?item=${item}`}
        selected={false}
      />
    </ul>,
  );
  return screen.getByRole('link');
}

const assetLine = (given: {
  status: 'waiting' | 'approved' | 'changes';
  decidedBy: Ref | null;
  note: string | null;
  decision?: 'approved' | 'changes' | null;
}) =>
  show({
    kind: 'asset',
    ref: { id: testId(200), key: 'screenshot-3' },
    turn: { holder: { can: 'asset.decide' }, reason: 'decide' },
    title: 'Screenshot 3: Search',
    from: { kind: 'agent', id: testId(12) },
    context: {
      status: given.status,
      decidedBy: given.decidedBy,
      note: given.note,
      decision:
        given.decision !== undefined
          ? given.decision
          : given.status === 'changes'
            ? 'changes'
            : given.decidedBy === null
              ? null
              : 'approved',
    },
  });

describe('an Asset line', () => {
  it('shows its key, its title, and the proposer’s note while it waits for a first decision', () => {
    const link = assetLine({ status: 'waiting', decidedBy: null, note: 'Font one step smaller.' });
    expect(link).toHaveTextContent('Asset');
    expect(link).toHaveTextContent('screenshot-3');
    expect(link).toHaveTextContent('Screenshot 3: Search');
    expect(link).toHaveTextContent('Font one step smaller.');
    expect(link).toHaveAttribute('data-item', 'asset:screenshot-3');
  });

  it('says "Changed since Sam approved" in the Needs changes colour once it changed after a decision', () => {
    const link = assetLine({ status: 'waiting', decidedBy: { kind: 'user', id: SAM }, note: null });
    const label = link.querySelector('.text-state-changes');
    expect(label).toHaveTextContent('Changed since Sam approved');
    cleanup();
    const mine = assetLine({ status: 'waiting', decidedBy: ME, note: null });
    expect(mine).toHaveTextContent('Changed since you approved');
  });

  it('says "Needs changes" while it waits on its proposer', () => {
    const link = assetLine({ status: 'changes', decidedBy: { kind: 'user', id: SAM }, note: 'x' });
    expect(link.querySelector('.text-state-changes')).toHaveTextContent('Needs changes');
    expect(link).not.toHaveTextContent('x');
  });
});

describe('a Post line', () => {
  it('is titled by the post’s title, has no key, and says its channel, its date line and what is asked', () => {
    const link = show({
      kind: 'post',
      ref: { id: testId(400) },
      turn: { holder: { can: 'post.approve' }, reason: 'approve' },
      title: 'Export any note as a PDF',
      from: { kind: 'agent', id: testId(12) },
      context: {
        status: 'needs_ok',
        channel: 'X',
        scheduledAt: null,
        plannedAt: '2026-12-02',
        plannedNote: 'on launch day',
        ask: 'approve',
      },
    });
    expect(link).toHaveTextContent('Post');
    expect(link).toHaveTextContent('Export any note as a PDF');
    expect(link).toHaveTextContent('X · 2 Dec Projected on launch day · Waits for approval');
    expect(link).toHaveAttribute('data-item', `post:${testId(400)}`);
  });

  it('asks for Mark posted, or to try again, by what waits', () => {
    const base = {
      kind: 'post' as const,
      ref: { id: testId(401) },
      title: 'Search inside notes',
      from: { kind: 'system' as const },
    };
    const send = show({
      ...base,
      turn: { holder: { can: 'post.send' }, reason: 'send' },
      context: {
        status: 'approved',
        channel: 'Mastodon',
        scheduledAt: null,
        plannedAt: null,
        plannedNote: null,
        ask: 'mark_posted',
      },
    });
    expect(send).toHaveTextContent('Mastodon · No date yet · Post it by hand, then mark it posted');
  });
});
