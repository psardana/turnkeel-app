import { render, screen } from '@testing-library/react';
import type { TurnLine } from '@turnkeel/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { namesOf } from '@/lib/holders';
import { ME } from '@/testing/cards';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { ListLine } from './turn-page';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-12T10:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

function lineOf(context: { dueOn: string | null; overdue: boolean; statusLine?: string | null }) {
  const line: TurnLine = {
    kind: 'card',
    tab: 'board',
    projectId: testId(2),
    ref: { id: testId(100), key: 'APP-12' },
    turn: { holder: ME, reason: 'owner' },
    count: 1,
    title: 'Send the weekly update',
    from: { kind: 'user', id: testId(11) },
    at: '2026-11-11T09:00:00.000Z',
    context: {
      statusLine: context.statusLine === undefined ? 'Drafted, needs numbers' : context.statusLine,
      column: 'todo',
      dueOn: context.dueOn,
      overdue: context.overdue,
    },
  };
  render(
    <ul>
      <ListLine
        line={line}
        form="full"
        viewer={ME}
        names={namesOf(undefined)}
        onChoose={() => undefined}
        href={(item) => `/w/acme/turn?item=${item}`}
        selected={false}
      />
    </ul>,
  );
  return screen.getByRole('link');
}

describe('a Card line of Your turn with a due date', () => {
  it('starts its second line with "Due 18 Nov" and a middle dot', () => {
    const link = lineOf({ dueOn: '2026-11-18', overdue: false });
    expect(link).toHaveTextContent('Due 18 Nov · Drafted, needs numbers');
    expect(link.querySelector('[data-slot="overdue"]')).toBeNull();
  });

  it('starts it with the Overdue tag once its date has passed', () => {
    const link = lineOf({ dueOn: '2026-11-10', overdue: true, statusLine: null });
    const tag = link.querySelector('[data-slot="overdue"]');
    expect(tag).toHaveTextContent('Overdue, due 10 Nov');
    expect(tag).toHaveClass('text-state-changes');
    expect(link).toHaveTextContent(`Overdue, due 10 Nov · ${messages.turn.noStatusLine}`);
  });

  it('shows nothing of planning without a due date', () => {
    const link = lineOf({ dueOn: null, overdue: false });
    expect(link).not.toHaveTextContent('Due');
    expect(link).toHaveTextContent('Drafted, needs numbers');
  });
});
