import { seedBoard, type Call, type Seeded } from './seed.ts';

/**
 * Planning on the seeded Board, for the browser tests of the Board's views:
 * three labels, two milestones (one past its date), due and start dates, a checklist,
 * and a card that starts before its blocker is due. The dates are counted from the
 * workspace's date, which the server gives. The names are made up for the tests.
 */
export interface SeededPlan extends Seeded {
  today: string;
  labels: { bug: string; store: string; docs: string };
  milestones: { beta: string; alpha: string };
}

const DAY = 24 * 60 * 60 * 1000;

export function addDays(date: string, days: number): string {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * DAY).toISOString().slice(0, 10);
}

/** "18 Nov", or "18 Nov 2027" in another year, as the page writes a date. */
export function shortDate(date: string, today: string): string {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export async function seedPlan(call: Call, workspace: string, key: string): Promise<SeededPlan> {
  // A new workspace starts with recurring cards, time tracking and saved views off;
  // these tests use them, so they turn them on.
  await call('PATCH', `/workspaces/${workspace}`, {
    planning: { recurring: true, timeTracking: true, savedViews: true },
  });
  const seeded = await seedBoard(call, workspace, key);
  const project = `/workspaces/${workspace}/projects/${key}`;
  const { today } = (await call('GET', `${project}/calendar`)) as { today: string };
  const label = async (name: string, colour: string) =>
    ((await call('POST', `${project}/labels`, { name, colour })) as { id: string }).id;
  const labels = {
    bug: await label('Bug', 'pink'),
    store: await label('Store', 'blue'),
    docs: await label('Docs', 'green'),
  };
  const milestone = async (key_: string, name: string, on: string, description: string | null) =>
    (
      (await call('POST', `${project}/milestones`, { key: key_, name, on, description })) as {
        id: string;
      }
    ).id;
  const milestones = {
    alpha: await milestone('alpha', 'Alpha', addDays(today, -3), null),
    beta: await milestone(
      'beta',
      'Beta',
      addDays(today, 10),
      'The first build that testers outside the team get.',
    ),
  };
  const { cards } = seeded;
  const plan = (name: string, body: Record<string, unknown>) =>
    call('POST', `/cards/${cards[name]!.id}/plan`, body);
  await plan('first', {
    startOn: addDays(today, -2),
    dueOn: addDays(today, 5),
    milestone: 'beta',
    addLabels: [labels.store, labels.bug, labels.docs],
  });
  await plan('second', {
    startOn: addDays(today, -6),
    dueOn: addDays(today, -2),
    milestone: 'beta',
    addLabels: [labels.bug],
  });
  await plan('doing', { startOn: addDays(today, 1), dueOn: addDays(today, 8) });
  // It starts before its blocker, the first card, is due.
  await plan('blocked', { startOn: addDays(today, 3), dueOn: addDays(today, 12) });
  await plan('agent', { dueOn: today, milestone: 'alpha' });
  await plan('unassigned', { startOn: addDays(today, 2) });
  await plan('done', { dueOn: addDays(today, -1), milestone: 'alpha' });
  const view = (await call('POST', `/cards/${cards.first!.id}/checklist`, {
    texts: ['Draft the text', 'Check the length', 'Send it for review'],
  })) as { checklist: { id: string }[] };
  await call('PATCH', `/checklist-items/${view.checklist[0]!.id}`, { done: true });
  return { ...seeded, today, labels, milestones };
}
