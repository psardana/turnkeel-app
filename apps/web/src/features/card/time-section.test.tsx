import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { CardTime, TimeEntry } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { namesOf } from '@/lib/holders';
import { ME } from '@/testing/cards';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { entriesNewestFirst, TimeSection } from './time-section';

const SAM = testId(11);
const stamp = { kind: 'user' as const, id: ME.id };

const entryOf = (n: number, userId: string, on: string, minutes: number): TimeEntry => ({
  id: testId(700 + n),
  workspaceId: testId(1),
  createdAt: `${on}T12:00:00.000Z`,
  createdBy: stamp,
  updatedAt: `${on}T12:00:00.000Z`,
  updatedBy: stamp,
  projectId: testId(2),
  cardId: testId(100),
  userId,
  on,
  minutes,
  note: n === 1 ? 'Wrote the store text' : null,
});

const names = namesOf({
  people: [{ userId: SAM, name: 'Sam', role: 'member' }],
  agents: [],
  parties: [],
} as unknown as Parameters<typeof namesOf>[0]);

function setup(time: CardTime, can: { writeTime: boolean; manageTime: boolean }) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TimeSection
        slug="acme"
        cardId={testId(100)}
        time={time}
        today="2026-11-12"
        viewer={ME}
        names={names}
        {...can}
      />
    </QueryClientProvider>,
  );
}

const mine = entryOf(1, ME.id, '2026-11-10', 80);
const sams = entryOf(2, SAM, '2026-11-11', 120);
const everyone: CardTime = { totalMinutes: 200, everyone: true, entries: [mine, sams] };

describe("a card's time (R76)", () => {
  it('shows the total as "3 h 20 min" and the entries newest first', () => {
    setup(everyone, { writeTime: true, manageTime: true });
    expect(screen.getByText('3 h 20 min')).toBeInTheDocument();
    const lines = screen.getAllByRole('listitem');
    expect(lines[0]).toHaveTextContent('11 Nov');
    expect(lines[0]).toHaveTextContent('Sam');
    expect(lines[0]).toHaveTextContent('2 h');
    expect(lines[1]).toHaveTextContent('10 Nov');
    expect(lines[1]).toHaveTextContent(messages.holder.you);
    expect(lines[1]).toHaveTextContent('1 h 20 min');
    expect(lines[1]).toHaveTextContent('Wrote the store text');
    expect(entriesNewestFirst([mine, sams]).map((entry) => entry.id)).toEqual([sams.id, mine.id]);
  });

  it('offers Edit and Remove on the viewer’s own entries only, without time.manage', () => {
    setup(everyone, { writeTime: true, manageTime: false });
    expect(
      screen.getByRole('button', { name: messages.planning.entryOptions('10 Nov') }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: messages.planning.entryOptions('11 Nov') }),
    ).toBeNull();
  });

  it('offers them on everyone’s entries with time.manage', () => {
    setup(everyone, { writeTime: true, manageTime: true });
    expect(screen.getAllByRole('button', { name: /^Options for the time of/ })).toHaveLength(2);
  });

  it('offers none to a person who may not write time', () => {
    setup(
      { totalMinutes: 80, everyone: false, entries: [mine] },
      {
        writeTime: false,
        manageTime: false,
      },
    );
    expect(screen.getByText('1 h 20 min', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
