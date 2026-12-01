import { describe, expect, it } from 'vitest';
import { eventOf, testId } from '@/testing/events';
import { ME } from '@/testing/cards';
import { describeCardEvent, historyOf } from './card-history';
import { namesOf } from './holders';

const names = namesOf({
  people: [{ userId: testId(11), name: 'Sam', handle: 'sam', role: 'member' }],
  agents: [
    { id: testId(12), name: 'builder', kind: 'claude-code', ownerUserId: ME.id, disabled: false },
  ],
  parties: [{ id: testId(13), name: 'Apple' }],
});
const card = { type: 'card' as const, id: testId(100) };

describe("a card's History", () => {
  it('says what each move and edit did, in words', () => {
    const moved = eventOf(2, 'card.moved', {
      subject: card,
      data: { column: ['todo', 'doing'], owner: [ME, { kind: 'agent', id: testId(12) }] },
    });
    expect(describeCardEvent(moved, ME, names)).toBe(
      'Moved from To do to In progress. Gave it to builder',
    );
    const waiting = eventOf(3, 'card.moved', {
      subject: card,
      data: { waitingFor: [null, { partyId: testId(13), until: '2099-01-15', note: null }] },
    });
    expect(describeCardEvent(waiting, ME, names)).toBe(
      'Set it waiting on Apple, until 15 Jan 2099',
    );
    expect(
      describeCardEvent(
        eventOf(4, 'card.updated', { subject: card, data: { title: ['a', 'b'], rev: [1, 2] } }),
        ME,
        names,
      ),
    ).toBe('Changed the title');
    expect(
      describeCardEvent(
        eventOf(5, 'card.moved', { subject: card, data: { rank: ['1', '2'] } }),
        ME,
        names,
      ),
    ).toBe('Changed its place in the order');
  });

  it('an archive an agent made on a person’s word names the person and the quote', () => {
    const archived = (data: Record<string, unknown>) =>
      eventOf(8, 'card.archived', {
        subject: card,
        actor: { kind: 'agent', id: testId(12), name: 'builder' },
        data: { archivedAt: [null, '2026-11-14T09:00:00.000Z'], ...data },
      });
    expect(describeCardEvent(archived({}), ME, names)).toBe('Archived the card');
    expect(
      describeCardEvent(archived({ onWordOf: { kind: 'user', id: testId(11) } }), ME, names),
    ).toBe("Archived the card on Sam's word");
    expect(
      describeCardEvent(
        archived({ onWordOf: { kind: 'user', id: testId(11) }, quote: 'Archive it.' }),
        ME,
        names,
      ),
    ).toBe("Archived the card on Sam's word, as quoted: “Archive it.”");
  });

  it('the import of the card says so; the import of a status line is not listed twice', () => {
    const imported = (object: string) =>
      eventOf(7, 'import.item', { subject: card, data: { object, source: 'tickets/a' } });
    expect(describeCardEvent(imported('card'), ME, names)).toBe('Imported from the project hub');
    expect(describeCardEvent(imported('status_line'), ME, names)).toBeNull();
  });

  it('shows a call of the assistant, with how it ended and who pressed, also when the job closed it', () => {
    const pressed = eventOf(6, 'assistant.called', {
      subject: card,
      data: { callId: testId(300), feature: 'catch_up', outcome: 'ok' },
    });
    expect(describeCardEvent(pressed, ME, names)).toBe('Asked the assistant to catch up');
    const closed = eventOf(7, 'assistant.called', {
      subject: card,
      actor: { kind: 'system', id: testId(0), name: 'System' },
      via: 'job',
      data: {
        callId: testId(301),
        feature: 'catch_up',
        outcome: 'interrupted',
        startedBy: testId(11),
      },
    });
    const entries = historyOf([], [pressed, closed], ME, names);
    expect(entries.map((entry) => [entry.kind, entry.text])).toEqual([
      ['assistant', 'Asked the assistant to catch up, and a stopped server cut it short'],
      ['assistant', 'Asked the assistant to catch up'],
    ]);
    // Who pressed: the person, not the system that closed the call.
    expect(entries[0]).toMatchObject({ actor: { kind: 'user', id: testId(11), name: 'Sam' } });
    expect(entries[1]).toMatchObject({ actor: { kind: 'user', id: pressed.actor.id } });
  });

  it('lists status lines and events newest first, and a status line once', () => {
    const entries = historyOf(
      [
        {
          id: testId(201),
          workspaceId: testId(1),
          cardId: card.id,
          at: '2026-11-11T09:00:03.000Z',
          text: 'Second',
          by: ME,
          source: null,
          draft: null,
        },
      ],
      [
        eventOf(1, 'card.created', { subject: card, data: {} }),
        eventOf(4, 'card.status_added', { subject: card, data: { text: 'Second' } }),
        eventOf(5, 'card.moved', { subject: card, data: { column: ['todo', 'done'] } }),
      ],
      ME,
      names,
    );
    expect(entries.map((entry) => [entry.kind, entry.text])).toEqual([
      ['move', 'Moved from To do to Done'],
      ['status', 'Second'],
      ['move', 'Created the card'],
    ]);
  });
});
