import type { Calendar, PlanCard } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  arrowPath,
  arrowsOf,
  barOf,
  calendarRange,
  calendarWeeks,
  cellEntries,
  datesInWords,
  daysBetween,
  daysOfPixels,
  draggedDates,
  entriesByDay,
  ganttShift,
  ganttWeeks,
  ganttWindow,
  listDays,
  mayChangeView,
  milestoneKeyFrom,
  mondayOf,
  monthName,
  monthRange,
  openingOf,
  queryOfSearch,
  shiftMonth,
  stripScale,
  viewsShown,
  weekdayOf,
  ROW_HEIGHT,
} from './board-views';

const NOW = new Date('2026-11-12T12:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function card(n: number, fields: Partial<PlanCard> = {}): PlanCard {
  return {
    id: id(n),
    key: `APP-${n}`,
    title: `Card ${n}`,
    column: 'todo',
    doneAt: null,
    dueOn: null,
    startOn: null,
    milestoneId: null,
    labels: [],
    blockedBy: [],
    turn: { holder: null, reason: 'unassigned' },
    overdue: false,
    ...fields,
  };
}

describe('dates as calendar days', () => {
  it('counts days across a month, a year and a change of summer time', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-29', -1)).toBe('2026-03-28');
    expect(daysBetween('2026-10-24', '2026-10-26')).toBe(2);
    expect(daysBetween('2026-11-12', '2026-11-02')).toBe(-10);
  });

  it('knows Monday to Sunday', () => {
    expect(weekdayOf('2026-11-09')).toBe(1);
    expect(weekdayOf('2026-11-15')).toBe(7);
    expect(mondayOf('2026-11-15')).toBe('2026-11-09');
    expect(mondayOf('2026-11-09')).toBe('2026-11-09');
  });
});

describe('the Calendar’s month', () => {
  it('moves by months across a year', () => {
    expect(shiftMonth('2026-11', 1)).toBe('2026-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(monthRange('2026-02')).toEqual({ first: '2026-02-01', last: '2026-02-28' });
    expect(monthName('2026-11')).toBe('November 2026');
  });

  it('draws weeks from Monday, with the days of the months around it to fill them', () => {
    // November 2026 begins on a Sunday and ends on a Monday.
    const weeks = calendarWeeks('2026-11');
    expect(weeks).toHaveLength(6);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]![0]).toEqual({ date: '2026-10-26', inMonth: false });
    expect(weeks[0]![6]).toEqual({ date: '2026-11-01', inMonth: true });
    expect(weeks[5]![0]).toEqual({ date: '2026-11-30', inMonth: true });
    expect(weeks[5]![6]).toEqual({ date: '2026-12-06', inMonth: false });
    expect(
      weeks.flat().every((day) => weekdayOf(day.date) === (weeks.flat().indexOf(day) % 7) + 1),
    ).toBe(true);
    expect(calendarRange('2026-11')).toEqual({ from: '2026-10-26', to: '2026-12-06' });
  });

  it('a month that begins on a Monday starts on its first day', () => {
    const weeks = calendarWeeks('2027-02');
    expect(weeks[0]![0]).toEqual({ date: '2027-02-01', inMonth: true });
    expect(weeks).toHaveLength(4);
  });

  it('puts each entry on its day: the launch and milestones first, then cards and gates', () => {
    const calendar: Calendar = {
      today: '2026-11-12',
      from: '2026-10-26',
      to: '2026-12-06',
      cards: [
        card(1, { dueOn: '2026-11-18' }),
        card(2, { dueOn: '2026-11-18' }),
        card(3, { dueOn: '2026-11-03' }),
      ],
      gates: [
        {
          id: id(10),
          key: 'store-review',
          title: 'Store review',
          area: 'Store',
          state: 'open',
          due: '2026-11-18',
          milestoneId: null,
          turn: { holder: null, reason: 'waits_on' },
          overdue: false,
        },
      ],
      milestones: [
        {
          id: id(20),
          key: 'beta',
          name: 'Beta',
          on: '2026-11-18',
          description: null,
          launch: false,
        },
      ],
      launchDate: '2026-11-18',
      posts: [],
    };
    const days = entriesByDay(calendar);
    expect(days.get('2026-11-18')!.map((entry) => entry.kind)).toEqual([
      'launch',
      'milestone',
      'card',
      'card',
      'gate',
    ]);
    expect(days.get('2026-11-03')).toHaveLength(1);
    expect(listDays(days, '2026-11')).toEqual(['2026-11-03', '2026-11-18']);
    expect(listDays(days, '2026-12')).toEqual([]);
  });

  it('draws the launch milestone once, for the launch date', () => {
    const calendar: Calendar = {
      today: '2026-11-12',
      from: '2026-10-26',
      to: '2026-12-06',
      cards: [],
      gates: [],
      milestones: [
        {
          id: id(20),
          key: 'launch',
          name: 'Launch',
          on: '2026-12-01',
          description: null,
          launch: true,
        },
      ],
      launchDate: '2026-12-01',
      posts: [],
    };
    expect(
      entriesByDay(calendar)
        .get('2026-12-01')!
        .map((entry) => entry.kind),
    ).toEqual(['milestone']);
  });

  it('puts a post on the day of its time in the viewer’s zone, or on its planned date as Projected', () => {
    const post = (n: number, fields: { scheduledAt?: string; plannedAt?: string }) => ({
      id: id(n),
      title: null,
      channel: 'X',
      status: 'needs_ok' as const,
      scheduledAt: fields.scheduledAt ?? null,
      plannedAt: fields.plannedAt ?? null,
      turn: { holder: { can: 'post.approve' }, reason: 'approve' as const },
    });
    const calendar: Calendar = {
      today: '2026-11-12',
      from: '2026-10-26',
      to: '2026-12-06',
      cards: [],
      gates: [],
      milestones: [],
      launchDate: null,
      posts: [
        // 23:30 in UTC on 14 Nov is 00:30 on 15 Nov in Berlin, and 18:30 on 14 Nov in New York.
        post(30, { scheduledAt: '2026-11-14T23:30:00.000Z' }),
        post(31, { plannedAt: '2026-12-02' }),
        post(32, {}),
      ],
    };
    const berlin = entriesByDay(calendar, 'Europe/Berlin');
    expect(berlin.get('2026-11-15')?.map((entry) => entry.kind)).toEqual(['post']);
    expect(berlin.get('2026-11-14')).toBeUndefined();
    const newYork = entriesByDay(calendar, 'America/New_York');
    expect(newYork.get('2026-11-14')?.map((entry) => entry.kind)).toEqual(['post']);
    const planned = berlin.get('2026-12-02')?.[0];
    expect(planned).toMatchObject({ kind: 'post', projected: true });
    // A post with no date is on no day.
    expect([...berlin.values()].flat()).toHaveLength(2);
  });

  it('a cell shows three entries, then N more', () => {
    expect(cellEntries([1, 2, 3])).toEqual({ shown: [1, 2, 3], more: 0 });
    expect(cellEntries([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], more: 2 });
    expect(cellEntries([])).toEqual({ shown: [], more: 0 });
  });
});

describe('the Timeline', () => {
  it('places the milestones and today on one axis', () => {
    const at = stripScale(['2026-11-22', '2026-12-02'], '2026-11-12');
    expect(at('2026-11-12')).toBe(0);
    expect(at('2026-11-22')).toBe(0.5);
    expect(at('2026-12-02')).toBe(1);
    expect(stripScale([], '2026-11-12')('2026-11-12')).toBe(0.5);
  });

  it('suggests a milestone’s key from its name', () => {
    expect(milestoneKeyFrom('Beta 1')).toBe('beta-1');
    expect(milestoneKeyFrom('  Public launch — Café!  ')).toBe('public-launch-cafe');
    expect(milestoneKeyFrom('X')).toBe('');
    expect(milestoneKeyFrom('a'.repeat(39) + ' b')).toBe('a'.repeat(39));
  });
});

describe('the Gantt’s geometry', () => {
  it('shows eight weeks from the Monday a week before today, or the URL’s first day', () => {
    expect(ganttWindow('2026-11-12', undefined, 'week')).toEqual({
      from: '2026-11-02',
      to: '2026-12-27',
      days: 56,
    });
    expect(ganttWindow('2026-11-12', '2026-12-01', 'month').days).toBe(182);
    expect(ganttShift('2026-11-02', 'week', 1)).toBe('2026-11-30');
    expect(ganttShift('2026-11-02', 'month', -1)).toBe('2026-08-03');
  });

  it('draws a bar from the start of its first day to the end of its last', () => {
    expect(barOf('2026-11-03', '2026-11-05', '2026-11-02', 32)).toEqual({ left: 32, width: 96 });
    expect(barOf('2026-11-02', '2026-11-02', '2026-11-02', 8)).toEqual({ left: 0, width: 8 });
    // A bar that begins before the chart starts left of it.
    expect(barOf('2026-10-30', '2026-11-03', '2026-11-02', 32).left).toBe(-96);
  });

  it('snaps a drag to whole days', () => {
    expect(daysOfPixels(15, 32)).toBe(0);
    expect(daysOfPixels(17, 32)).toBe(1);
    expect(daysOfPixels(-70, 32)).toBe(-2);
    expect(daysOfPixels(-3, 8)).toBe(0);
    expect(Object.is(daysOfPixels(-3, 8), -0)).toBe(false);
  });

  it('the body moves both dates and each end moves one, never past the other', () => {
    const dates = { startOn: '2026-11-03', dueOn: '2026-11-14' };
    expect(draggedDates(dates, 'move', 3)).toEqual({ startOn: '2026-11-06', dueOn: '2026-11-17' });
    expect(draggedDates(dates, 'move', -7)).toEqual({
      startOn: '2026-10-27',
      dueOn: '2026-11-07',
    });
    expect(draggedDates(dates, 'start', 2)).toEqual({ startOn: '2026-11-05', dueOn: '2026-11-14' });
    expect(draggedDates(dates, 'start', 30)).toEqual({
      startOn: '2026-11-14',
      dueOn: '2026-11-14',
    });
    expect(draggedDates(dates, 'end', -2)).toEqual({ startOn: '2026-11-03', dueOn: '2026-11-12' });
    expect(draggedDates(dates, 'end', -30)).toEqual({ startOn: '2026-11-03', dueOn: '2026-11-03' });
    expect(draggedDates(dates, 'end', 0)).toEqual(dates);
  });

  it('heads the weeks from each Monday, the first cut at the chart’s start', () => {
    const weeks = ganttWeeks('2026-11-04', 14, 8);
    expect(weeks.map((week) => week.date)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16']);
    expect(weeks[0]).toEqual({ date: '2026-11-02', left: 0, width: 40 });
    expect(weeks[1]).toEqual({ date: '2026-11-09', left: 40, width: 56 });
    expect(weeks[2]).toEqual({ date: '2026-11-16', left: 96, width: 16 });
  });

  it('draws an arrow from each blocker’s end to the card’s start, dashed when it starts early', () => {
    const rows = [
      {
        id: id(12),
        key: 'APP-12',
        startOn: '2026-11-02',
        dueOn: '2026-11-06',
        blockedBy: [],
        startsBeforeDue: [],
      },
      {
        id: id(13),
        key: 'APP-13',
        startOn: '2026-11-09',
        dueOn: '2026-11-10',
        blockedBy: [id(12)],
        startsBeforeDue: [],
      },
      {
        id: id(14),
        key: 'APP-14',
        startOn: '2026-11-04',
        dueOn: '2026-11-12',
        blockedBy: [id(12).toUpperCase(), id(99)],
        startsBeforeDue: ['APP-12'],
      },
    ];
    const arrows = arrowsOf(rows, '2026-11-02', 32);
    expect(arrows).toHaveLength(2);
    expect(arrows[0]).toEqual({
      from: id(12),
      to: id(13),
      start: { x: 160, y: ROW_HEIGHT / 2 },
      end: { x: 224, y: ROW_HEIGHT + ROW_HEIGHT / 2 },
      early: false,
    });
    expect(arrows[1]!.early).toBe(true);
    expect(arrowPath(arrows[0]!)).toBe('M 160 18 H 166 V 54 H 224');
    // The card starts before the blocker ends: the arrow goes back under the blocker's row.
    expect(arrowPath(arrows[1]!)).toBe('M 160 18 H 166 V 36 H 58 V 90 H 64');
  });

  it('crosses the rows between clear of their bars', () => {
    const rows = [
      {
        id: id(21),
        key: 'APP-21',
        startOn: '2026-11-02',
        dueOn: '2026-11-08',
        blockedBy: [],
        startsBeforeDue: [],
      },
      // Its bar covers both the blocker's end and the card's start.
      {
        id: id(22),
        key: 'APP-22',
        startOn: '2026-11-04',
        dueOn: '2026-11-12',
        blockedBy: [],
        startsBeforeDue: [],
      },
      {
        id: id(23),
        key: 'APP-23',
        startOn: '2026-11-06',
        dueOn: '2026-11-14',
        blockedBy: [id(21)],
        startsBeforeDue: ['APP-21'],
      },
    ];
    const [arrow] = arrowsOf(rows, '2026-11-02', 32);
    // APP-22's bar is 64 to 352: the leg goes down just before it.
    expect(arrow!.via).toBe(58);
    expect(arrowPath(arrow!)).toBe('M 224 18 H 230 V 36 H 58 V 72 H 122 V 90 H 128');
    // Nothing in the way: no via, the plain path.
    const clear = arrowsOf([rows[0]!, rows[2]!], '2026-11-02', 32);
    expect(clear[0]!.via).toBeUndefined();
  });

  it('says in words what a card has of its dates', () => {
    expect(datesInWords({ startOn: null, dueOn: '2026-11-18' }, NOW)).toBe(
      'Due 18 Nov, no start date',
    );
    expect(datesInWords({ startOn: '2026-11-20', dueOn: '2026-11-18' }, NOW)).toBe(
      'Starts 20 Nov, due 18 Nov',
    );
    expect(datesInWords({ startOn: '2026-11-20', dueOn: null }, NOW)).toBe(
      'Starts 20 Nov, no due date',
    );
    expect(datesInWords({ startOn: null, dueOn: null }, NOW)).toBe('No start date, no due date');
  });
});

describe('saved views', () => {
  const view = {
    id: id(50),
    view: 'gantt' as const,
    query: {
      owner: `user:${id(1)}`,
      label: `${id(30)},${id(31)}`,
      milestone: 'beta',
      due: 'week' as const,
    },
  };

  it('a view opens at its view’s URL with its filters and saved', () => {
    expect(
      openingOf(view, 'APP', {
        gantt: true,
        labels: new Set([id(30), id(31)]),
        milestones: new Set(['beta']),
      }),
    ).toEqual({
      view: 'gantt',
      search: {
        project: 'APP',
        saved: id(50),
        owner: `user:${id(1)}`,
        label: `${id(30)},${id(31)}`,
        milestone: 'beta',
        due: 'week',
      },
    });
  });

  it('a view of the Gantt opens as Lanes while the Gantt is off (R79)', () => {
    expect(openingOf(view, 'APP', { gantt: false, labels: null, milestones: null }).view).toBe(
      'lanes',
    );
  });

  it('drops a label or a milestone the project no longer has (R74)', () => {
    const opened = openingOf(view, 'APP', {
      gantt: true,
      labels: new Set([id(31)]),
      milestones: new Set(['launch']),
    });
    expect(opened.search.label).toBe(id(31));
    expect(opened.search.milestone).toBeUndefined();
    const none = openingOf(view, 'APP', {
      gantt: true,
      labels: new Set(),
      milestones: new Set(),
    });
    expect(none.search.label).toBeUndefined();
    expect(none.search).toEqual({
      project: 'APP',
      saved: id(50),
      owner: `user:${id(1)}`,
      due: 'week',
    });
  });

  it('keeps the filters of the URL, and nothing that belongs to one view', () => {
    expect(
      queryOfSearch({
        project: 'APP',
        q: 'sync',
        due: 'overdue',
        month: '2026-11',
        card: 'APP-1',
        saved: id(50),
      }),
    ).toEqual({ q: 'sync', due: 'overdue' });
  });

  it('draws Views once a filter is set, the view is not Lanes, or there is a view', () => {
    expect(viewsShown(false, 'lanes', 0)).toBe(false);
    expect(viewsShown(true, 'lanes', 0)).toBe(true);
    expect(viewsShown(false, 'calendar', 0)).toBe(true);
    expect(viewsShown(false, 'lanes', 1)).toBe(true);
  });

  it('a person changes their own view, and a shared one only with view.share', () => {
    const own = { ownerUserId: id(1), shared: false };
    expect(mayChangeView(own, id(1), false)).toBe(true);
    expect(mayChangeView(own, id(2), true)).toBe(false);
    expect(mayChangeView({ ...own, shared: true }, id(1), false)).toBe(false);
    expect(mayChangeView({ ...own, shared: true }, id(2), true)).toBe(true);
  });
});
