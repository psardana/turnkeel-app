import { expect, type Locator, type Page } from '@playwright/test';
import { addDays } from './planning-board.ts';
import { seedBoard, type Call, type Seeded } from './seed.ts';

/**
 * Planning on the open card, for its browser
 * tests: the seeded Board with one label and one milestone, so that the open card draws
 * its Milestone and Labels rows, and the workspace's date, which the server gives. The
 * names are made up for the tests.
 */
export interface SeededCardPlan extends Seeded {
  today: string;
  labels: { docs: string };
  milestones: { beta: string };
}

export async function seedCardPlan(
  call: Call,
  workspace: string,
  key: string,
): Promise<SeededCardPlan> {
  // A new workspace starts with recurring cards, time tracking and saved views off;
  // these tests use them, so they turn them on.
  await call('PATCH', `/workspaces/${workspace}`, {
    planning: { recurring: true, timeTracking: true, savedViews: true },
  });
  const seeded = await seedBoard(call, workspace, key);
  const project = `/workspaces/${workspace}/projects/${key}`;
  const { today } = (await call('GET', `${project}/calendar`)) as { today: string };
  const label = (await call('POST', `${project}/labels`, { name: 'Docs', colour: 'green' })) as {
    id: string;
  };
  const milestone = (await call('POST', `${project}/milestones`, {
    key: 'beta',
    name: 'Beta',
    on: addDays(today, 10),
    description: 'The first build that testers outside the team get.',
  })) as { id: string };
  return { ...seeded, today, labels: { docs: label.id }, milestones: { beta: milestone.id } };
}

/**
 * Everything planning draws on one card, for the pictures and the narrow window: a due
 * date, two labels, the milestone, a checklist of three with one ticked, and an hour and
 * twenty minutes of time. The project also gets a second milestone, made the launch
 * milestone, and a rule that repeats another card.
 */
export async function dressCard(
  call: Call,
  workspace: string,
  seeded: SeededCardPlan,
): Promise<void> {
  const { today, cards } = seeded;
  const project = `/workspaces/${workspace}/projects/${seeded.project.key}`;
  const card = cards.first!.id;
  const bug = (await call('POST', `${project}/labels`, { name: 'Bug', colour: 'pink' })) as {
    id: string;
  };
  const launch = (await call('POST', `${project}/milestones`, {
    key: 'release',
    name: 'Release',
    on: addDays(today, 30),
    description: null,
  })) as { id: string };
  await call('PATCH', project, { launchMilestoneId: launch.id });
  await call('POST', `/cards/${card}/plan`, {
    dueOn: addDays(today, 5),
    milestone: 'beta',
    addLabels: [seeded.labels.docs, bug.id],
  });
  const view = (await call('POST', `/cards/${card}/checklist`, {
    texts: ['Draft the text', 'Check the length on a phone', 'Send it for review'],
  })) as { checklist: { id: string }[] };
  await call('PATCH', `/checklist-items/${view.checklist[0]!.id}`, { done: true });
  await call('POST', `/cards/${card}/time`, {
    on: today,
    minutes: 80,
    note: 'Wrote the first draft and cut it down.',
  });
  await call('POST', `${project}/recurring`, {
    fromCard: cards.second!.id,
    rule: { every: 1, unit: 'week', weekdays: [1], startsOn: addDays(today, 1), dueAfterDays: 2 },
  });
}

/** Opens a card of the seeded project in the Board's pane, or its sheet below 560 px. */
export async function openCard(page: Page, project: string, card: { key: string; title: string }) {
  await page.goto(`/w/my-workspace/board?project=${project}&card=${card.key}`);
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(card.title);
}

/**
 * The open card's More: its own button, or under 560 px the overflow button, whose menu
 * holds the entries of More.
 */
export function moreButton(page: Page, cardKey: string): Locator {
  return page
    .getByRole('button', { name: 'More', exact: true })
    .or(page.getByRole('button', { name: `More for ${cardKey}` }));
}

/** Opens More and chooses one of its entries. */
export async function chooseMore(page: Page, cardKey: string, entry: string) {
  await moreButton(page, cardKey).click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}
