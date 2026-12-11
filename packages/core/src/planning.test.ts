import {
  planningAtStart,
  planningFeatures,
  planningOn,
  type PrincipalRef,
  type Ref,
} from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  can,
  canReadEvent,
  cardLookup,
  cardTurn,
  dayIn,
  dueMatches,
  featureOn,
  firstRuleDateOnOrAfter,
  gateDueMatches,
  isCardOverdue,
  isGateOverdue,
  isKnownTimeZone,
  offeredTimeZones,
  milestoneProgress,
  nextRuleDates,
  pastItsDate,
  personPrincipal,
  recurrenceStep,
  turnCounts,
  turnLines,
  weekdayOf,
  type AgentPrincipal,
  type CardForLine,
  type RuleOfDates,
} from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const today = '2026-11-12';

const person = (role: 'owner' | 'admin' | 'member' | 'reviewer' | 'viewer' | 'tester') =>
  role === 'tester'
    ? personPrincipal({
        userId,
        memberships: [{ workspaceId: ws, role: null, projectRoles: { [p1]: 'tester' } }],
      })
    : personPrincipal({ userId, memberships: [{ workspaceId: ws, role, projectRoles: {} }] });

const everyScope: AgentPrincipal = {
  kind: 'agent',
  agentId: '55555555-5555-4555-8555-555555555555',
  tokenId: '66666666-6666-4666-8666-666666666666',
  workspaceId: ws,
  scopes: [
    'cards:read',
    'cards:write',
    'planning:write',
    'gates:read',
    'testing:read',
    'money:read',
  ],
  projectIds: [p1],
  workspaceWide: true,
};

describe('a date never changes whose turn it is', () => {
  const me: Ref = { kind: 'user', id: userId };
  const apple: Ref = { kind: 'party', id: '77777777-7777-4777-8777-777777777777' };
  const by: PrincipalRef = { kind: 'user', id: userId };
  const base = (fields: Partial<CardForLine>): CardForLine => ({
    id: fields.id ?? 'c0000000-0000-4000-8000-000000000001',
    projectId: p1,
    number: 1,
    rank: 'V',
    owner: me,
    waitingFor: null,
    blockedBy: [],
    doneAt: null,
    archivedAt: null,
    key: 'APP-1',
    title: 'A card',
    column: 'todo',
    updatedAt: '2026-11-01T09:00:00.000Z',
    updatedBy: by,
    ...fields,
  });
  const rows: [string, Partial<CardForLine>][] = [
    ['none (done)', { doneAt: '2026-11-02T09:00:00.000Z', column: 'done' }],
    ['party', { waitingFor: { partyId: apple.id, until: null } }],
    ['until', { waitingFor: { partyId: null, until: '2099-01-01' } }],
    ['owner', {}],
    ['unassigned', { owner: null }],
  ];
  const dates = [null, '2026-11-01', today, '2026-12-01'];

  it.each(rows)(
    'a %s card has the same turn with a due date before, on and after today, or none',
    (_name, fields) => {
      const without = base(fields);
      const turn = cardTurn(without, today, cardLookup([without]));
      for (const dueOn of dates) {
        for (const startOn of dates) {
          const card = { ...base(fields), dueOn, startOn } as CardForLine;
          expect(cardTurn(card, today, cardLookup([card]))).toEqual(turn);
        }
      }
    },
  );

  it('a blocked card keeps its turn whatever the dates of either card', () => {
    const blocker = base({
      id: 'c0000000-0000-4000-8000-000000000002',
      owner: { kind: 'user', id: otherId },
    });
    const card = base({ blockedBy: [blocker.id] });
    const turn = cardTurn(card, today, cardLookup([card, blocker]));
    const dated = { ...card, dueOn: '2026-01-01' } as CardForLine;
    const datedBlocker = { ...blocker, dueOn: '2026-01-01' } as CardForLine;
    expect(cardTurn(dated, today, cardLookup([dated, datedBlocker]))).toEqual(turn);
  });

  it('the lines and counts do not change with a due date; the context says due and overdue', () => {
    const viewer = person('member');
    const plain = base({});
    const dated = { ...plain, dueOn: '2026-11-01' };
    const linesOf = (card: CardForLine) =>
      turnLines({
        viewer,
        workspaceId: ws,
        today,
        planToday: today,
        items: [{ kind: 'card', card, newestStatus: null }],
      });
    const without = linesOf(plain);
    const withDate = linesOf(dated);
    expect(withDate.mine.map((line) => line.turn)).toEqual(without.mine.map((line) => line.turn));
    expect(turnCounts(withDate.mine)).toEqual(turnCounts(without.mine));
    expect(withDate.mine[0]?.context).toMatchObject({ dueOn: '2026-11-01', overdue: true });
    expect(without.mine[0]?.context).toMatchObject({ dueOn: null, overdue: false });
  });
});

describe('overdue is worked out from the workspace date', () => {
  it('a card due yesterday is overdue; due today, done or archived is not', () => {
    const open = { doneAt: null, archivedAt: null };
    expect(isCardOverdue({ ...open, dueOn: '2026-11-11' }, today)).toBe(true);
    expect(isCardOverdue({ ...open, dueOn: today }, today)).toBe(false);
    expect(isCardOverdue({ ...open, dueOn: null }, today)).toBe(false);
    expect(
      isCardOverdue({ dueOn: '2026-11-11', doneAt: new Date(), archivedAt: null }, today),
    ).toBe(false);
    expect(
      isCardOverdue({ dueOn: '2026-11-11', doneAt: null, archivedAt: new Date() }, today),
    ).toBe(false);
  });

  it('a gate that is open or failed is overdue after its due date; passed, not applicable or removed is not', () => {
    const due = '2026-11-11';
    expect(isGateOverdue({ due, state: 'open', removedAt: null }, today)).toBe(true);
    expect(isGateOverdue({ due, state: 'failed', removedAt: null }, today)).toBe(true);
    expect(isGateOverdue({ due, state: 'passed', removedAt: null }, today)).toBe(false);
    expect(isGateOverdue({ due, state: 'na', removedAt: null }, today)).toBe(false);
    expect(isGateOverdue({ due, state: 'open', removedAt: new Date() }, today)).toBe(false);
    expect(isGateOverdue({ due: today, state: 'open', removedAt: null }, today)).toBe(false);
  });

  it('the date is that of the workspace time zone: near midnight UTC it differs by a day', () => {
    const at = new Date('2026-11-12T23:30:00.000Z');
    expect(dayIn(at, 'UTC')).toBe('2026-11-12');
    expect(dayIn(at, 'Europe/Berlin')).toBe('2026-11-13');
    expect(dayIn(at, 'America/Los_Angeles')).toBe('2026-11-12');
    expect(dayIn(new Date('2026-11-12T05:00:00.000Z'), 'America/Los_Angeles')).toBe('2026-11-11');
    expect(isKnownTimeZone('Europe/Berlin')).toBe(true);
    expect(isKnownTimeZone('Mars/Olympus')).toBe(false);
  });

  it('offers the canonical IANA names, UTC first and sorted', () => {
    const zones = offeredTimeZones();
    expect(zones[0]).toBe('UTC');
    expect(zones).toContain('Asia/Kolkata');
    expect(zones).toContain('Europe/Kyiv');
    expect(zones).not.toContain('Asia/Calcutta');
    expect(zones).not.toContain('Europe/Kiev');
    expect(zones.slice(1)).toEqual([...zones.slice(1)].sort());
    expect(new Set(zones).size).toBe(zones.length);
    // An alias stored before is still a known zone.
    expect(isKnownTimeZone('Asia/Calcutta')).toBe(true);
    expect(offeredTimeZones(['Europe/Kiev', 'UTC', 'Europe/Berlin'])).toEqual([
      'UTC',
      'Europe/Berlin',
      'Europe/Kyiv',
    ]);
  });

  it('the due filter: overdue, today, the week, none and any', () => {
    const card = (dueOn: string | null) => ({ dueOn, doneAt: null, archivedAt: null });
    expect(dueMatches('overdue', card('2026-11-01'), today)).toBe(true);
    expect(dueMatches('today', card(today), today)).toBe(true);
    expect(dueMatches('week', card(addDays(today, 6)), today)).toBe(true);
    expect(dueMatches('week', card(addDays(today, 7)), today)).toBe(false);
    expect(dueMatches('week', card('2026-11-11'), today)).toBe(false);
    expect(dueMatches('none', card(null), today)).toBe(true);
    expect(dueMatches('any', card(null), today)).toBe(false);
    expect(dueMatches('any', card('2027-01-01'), today)).toBe(true);
  });

  it('the due filter on a gate: overdue only while open or failed', () => {
    const gate = (due: string | null, state: 'open' | 'passed' | 'failed' | 'na' = 'open') => ({
      due,
      state,
      removedAt: null,
    });
    expect(gateDueMatches('overdue', gate('2026-11-01'), today)).toBe(true);
    expect(gateDueMatches('overdue', gate('2026-11-01', 'failed'), today)).toBe(true);
    expect(gateDueMatches('overdue', gate('2026-11-01', 'passed'), today)).toBe(false);
    expect(gateDueMatches('overdue', { ...gate('2026-11-01'), removedAt: 'x' }, today)).toBe(false);
    expect(gateDueMatches('overdue', gate(today), today)).toBe(false);
    expect(gateDueMatches('today', gate(today), today)).toBe(true);
    expect(gateDueMatches('week', gate(addDays(today, 6)), today)).toBe(true);
    expect(gateDueMatches('week', gate(addDays(today, 7)), today)).toBe(false);
    expect(gateDueMatches('none', gate(null), today)).toBe(true);
    expect(gateDueMatches('none', gate(today), today)).toBe(false);
    expect(gateDueMatches('any', gate(null), today)).toBe(false);
  });
});

describe('the dates of a recurrence rule', () => {
  const weekly: RuleOfDates = {
    every: 1,
    unit: 'week',
    weekdays: [1],
    monthDay: null,
    startsOn: '2026-11-01',
  };

  it('every N days from the first date', () => {
    const rule: RuleOfDates = {
      every: 3,
      unit: 'day',
      weekdays: [],
      monthDay: null,
      startsOn: '2026-11-10',
    };
    expect(nextRuleDates(rule, '2026-11-01', 3)).toEqual([
      '2026-11-10',
      '2026-11-13',
      '2026-11-16',
    ]);
  });

  it('every two weeks on Monday and Thursday', () => {
    const rule: RuleOfDates = {
      every: 2,
      unit: 'week',
      weekdays: [1, 4],
      monthDay: null,
      startsOn: '2026-11-02',
    };
    expect(nextRuleDates(rule, '2026-11-02', 4)).toEqual([
      '2026-11-02',
      '2026-11-05',
      '2026-11-16',
      '2026-11-19',
    ]);
  });

  it('a rule for the 31st makes its card on the last day of a shorter month', () => {
    const rule: RuleOfDates = {
      every: 1,
      unit: 'month',
      weekdays: [],
      monthDay: 31,
      startsOn: '2027-01-01',
    };
    expect(nextRuleDates(rule, '2027-01-01', 4)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
  });

  it('a weekly rule keeps its weekday across a change of summer time', () => {
    // Europe changes on 2027-03-28 and 2027-10-31; the dates are counted as dates.
    const dates = nextRuleDates({ ...weekly, startsOn: '2027-03-15' }, '2027-03-15', 4);
    expect(dates.map(weekdayOf)).toEqual([1, 1, 1, 1]);
    expect(dates).toEqual(['2027-03-15', '2027-03-22', '2027-03-29', '2027-04-05']);
    // The day in the zone at the start of Monday after the change is still Monday.
    expect(dayIn(new Date('2027-03-28T22:05:00.000Z'), 'Europe/Berlin')).toBe('2027-03-29');
    expect(dayIn(new Date('2027-11-01T00:05:00.000Z'), 'Europe/Berlin')).toBe('2027-11-01');
  });

  it('makes the first card on the first date on or after startsOn, and not before today', () => {
    expect(recurrenceStep({ rule: weekly, nextOn: null, last: null, today: '2026-11-02' })).toEqual(
      { nextOn: null, make: true },
    );
    expect(recurrenceStep({ rule: weekly, nextOn: null, last: null, today: '2026-10-30' })).toEqual(
      { nextOn: '2026-11-02', make: false },
    );
  });

  it('a startsOn in the past makes no card for the dates already gone', () => {
    expect(recurrenceStep({ rule: weekly, nextOn: null, last: null, today: '2026-11-18' })).toEqual(
      { nextOn: '2026-11-23', make: false },
    );
  });

  it('makes no second card while the one it made last is open, and empties the next date', () => {
    expect(
      recurrenceStep({
        rule: weekly,
        nextOn: '2026-11-16',
        last: { open: true, closedOn: null },
        today: '2026-11-16',
      }),
    ).toEqual({ nextOn: null, make: false });
  });

  it('makes the next card on the first date after the day the last one was done', () => {
    const last = { open: false, closedOn: '2026-11-03' };
    expect(recurrenceStep({ rule: weekly, nextOn: null, last, today: '2026-11-03' })).toEqual({
      nextOn: '2026-11-09',
      make: false,
    });
    expect(
      recurrenceStep({ rule: weekly, nextOn: '2026-11-09', last, today: '2026-11-09' }),
    ).toEqual({ nextOn: null, make: true });
  });

  it('a card done on a date of the rule brings the next one on the next date, not that day (mutation M32)', () => {
    // 2 November 2026 is a Monday, a date of the rule.
    const last = { open: false, closedOn: '2026-11-02' };
    expect(recurrenceStep({ rule: weekly, nextOn: null, last, today: '2026-11-02' })).toEqual({
      nextOn: '2026-11-09',
      make: false,
    });
  });

  it('never makes the dates it missed: a passed date moves to the first date on or after today', () => {
    const last = { open: false, closedOn: '2026-10-01' };
    expect(
      recurrenceStep({ rule: weekly, nextOn: '2026-10-05', last, today: '2026-11-11' }),
    ).toEqual({ nextOn: '2026-11-16', make: false });
    expect(
      recurrenceStep({ rule: weekly, nextOn: '2026-10-05', last, today: '2026-11-16' }),
    ).toEqual({ nextOn: null, make: true });
  });

  it('the first date on or after a day is that day when it is one', () => {
    expect(firstRuleDateOnOrAfter(weekly, '2026-11-09')).toBe('2026-11-09');
    expect(firstRuleDateOnOrAfter(weekly, '2026-11-10')).toBe('2026-11-16');
  });
});

describe('milestones and switches', () => {
  it('counts done cards and passed or not applicable gates, and leaves out archived cards and removed gates', () => {
    const progress = milestoneProgress(
      [
        { doneAt: new Date(), archivedAt: null },
        { doneAt: null, archivedAt: null },
        { doneAt: null, archivedAt: new Date() },
      ],
      [
        { state: 'passed', removedAt: null },
        { state: 'na', removedAt: null },
        { state: 'failed', removedAt: null },
        { state: 'open', removedAt: new Date() },
      ],
    );
    expect(progress).toEqual({ done: 3, of: 5 });
    expect(pastItsDate('2026-11-01', progress, today)).toBe(true);
    expect(pastItsDate('2026-11-01', { done: 5, of: 5 }, today)).toBe(false);
    expect(pastItsDate(today, progress, today)).toBe(false);
  });

  it('a switch says whether its feature is on', () => {
    const planning = { recurring: true, timeTracking: false, gantt: true, savedViews: false };
    expect(featureOn(planning, 'recurring')).toBe(true);
    expect(featureOn(planning, 'timeTracking')).toBe(false);
    expect(featureOn(planning, 'savedViews')).toBe(false);
  });

  it('a new workspace starts with the Gantt on and the other three off; the demo with all four', () => {
    expect(planningAtStart).toEqual({
      recurring: false,
      timeTracking: false,
      gantt: true,
      savedViews: false,
    });
    for (const feature of planningFeatures) expect(featureOn(planningOn, feature)).toBe(true);
  });
});

describe('who may plan', () => {
  const where = { workspaceId: ws, projectId: p1 };

  it('a Member changes a milestone, and not the date of the launch milestone or its removal', () => {
    expect(can(person('member'), 'milestone.write', where).allowed).toBe(true);
    expect(can(person('member'), 'milestone.write', { ...where, launch: true })).toMatchObject({
      allowed: false,
      rule: 'R75',
    });
    expect(can(person('member'), 'planning.remove', { ...where, launch: true })).toMatchObject({
      allowed: false,
      rule: 'R75',
    });
    expect(can(person('admin'), 'milestone.write', { ...where, launch: true }).allowed).toBe(true);
    expect(can(person('owner'), 'planning.remove', { ...where, launch: true }).allowed).toBe(true);
  });

  it('an agent with planning:write makes milestones and labels, and removes none, and never the launch date', () => {
    expect(can(everyScope, 'milestone.write', where).allowed).toBe(true);
    expect(can(everyScope, 'label.write', where).allowed).toBe(true);
    expect(can(everyScope, 'milestone.write', { ...where, launch: true })).toMatchObject({
      allowed: false,
      rule: 'R75',
    });
    expect(can(everyScope, 'planning.remove', where)).toMatchObject({
      allowed: false,
      rule: 'R75',
    });
  });

  it('no agent token records, changes or reads time, whatever its scopes', () => {
    expect(can(everyScope, 'time.read', where).allowed).toBe(false);
    expect(can(everyScope, 'time.write', where)).toMatchObject({ allowed: false, rule: 'R76' });
    expect(can(everyScope, 'time.manage', where)).toMatchObject({ allowed: false, rule: 'R76' });
  });

  it("Owner and Admin read everyone's time and change another person's entry; a Member records only their own", () => {
    expect(can(person('admin'), 'time.read', where).allowed).toBe(true);
    expect(can(person('member'), 'time.read', where).allowed).toBe(false);
    expect(can(person('member'), 'time.write', where).allowed).toBe(true);
    expect(can(person('member'), 'time.manage', where).allowed).toBe(false);
    expect(can(person('admin'), 'time.manage', where).allowed).toBe(true);
    expect(can(person('reviewer'), 'time.write', where)).toMatchObject({
      allowed: false,
      rule: 'R6',
    });
    expect(can(person('viewer'), 'time.write', where)).toMatchObject({
      allowed: false,
      rule: 'R5',
    });
    expect(can(person('tester'), 'time.read', where)).toMatchObject({ allowed: false, rule: 'R3' });
  });

  it('only a person makes a recurrence rule', () => {
    expect(can(person('member'), 'recurrence.write', where).allowed).toBe(true);
    expect(can(person('reviewer'), 'recurrence.write', where).allowed).toBe(false);
    expect(can(everyScope, 'recurrence.write', where)).toMatchObject({
      allowed: false,
      rule: 'R78',
    });
  });

  it("sharing a view is a person's, never an agent token's", () => {
    expect(can(person('member'), 'view.share', where).allowed).toBe(true);
    expect(can(person('viewer'), 'view.share', where).allowed).toBe(false);
    expect(can(everyScope, 'view.share', where)).toMatchObject({ allowed: false, rule: 'R80' });
  });

  it("a card's plan and checklist are card.update: a Member and an agent with cards:write, not a Reviewer", () => {
    expect(can(person('member'), 'card.update', where).allowed).toBe(true);
    expect(can(everyScope, 'card.update', where).allowed).toBe(true);
    expect(can(person('reviewer'), 'card.update', where)).toMatchObject({
      allowed: false,
      rule: 'R6',
    });
  });
});

describe('who hears planning events (R27, R76, R80)', () => {
  const event = (type: 'time_entry.changed' | 'view.changed' | 'card.planned', owner?: string) => ({
    workspaceId: ws,
    projectId: p1,
    type,
    subject:
      owner === undefined
        ? { type: 'card' }
        : { type: 'time_entry', owner: { kind: 'user' as const, id: owner } },
  });

  it('a time entry reaches its person and Owner or Admin, never another Member or an agent token', () => {
    expect(canReadEvent(person('member'), event('time_entry.changed', userId)).allowed).toBe(true);
    expect(canReadEvent(person('member'), event('time_entry.changed', otherId)).allowed).toBe(
      false,
    );
    expect(canReadEvent(person('admin'), event('time_entry.changed', otherId)).allowed).toBe(true);
    expect(canReadEvent(everyScope, event('time_entry.changed', otherId)).allowed).toBe(false);
  });

  it('a shared view reaches the people who read the cards, never an agent token', () => {
    expect(canReadEvent(person('viewer'), event('view.changed')).allowed).toBe(true);
    expect(canReadEvent(everyScope, event('view.changed')).allowed).toBe(false);
    expect(canReadEvent(person('tester'), event('view.changed')).allowed).toBe(false);
  });

  it('a plan reaches whoever reads the card, an agent with cards:read included', () => {
    expect(canReadEvent(everyScope, event('card.planned')).allowed).toBe(true);
    expect(canReadEvent(person('tester'), event('card.planned')).allowed).toBe(false);
  });
});
