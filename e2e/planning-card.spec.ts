import type { Page } from '@playwright/test';
import { expect, fitsViewport, test } from './support/fixtures.ts';
import { callFrom, tile, uniqueKey } from './support/cards.ts';
import { addDays, shortDate } from './support/planning-board.ts';
import {
  chooseMore,
  dressCard,
  moreButton,
  openCard,
  seedCardPlan,
  type SeededCardPlan,
} from './support/planning-card.ts';

/**
 * Planning on the open card and in the settings:
 * a due date set, made overdue and cleared, with the tile and the line of Your turn; the
 * checklist from More, by keyboard, with its count on the tile; a milestone and a label
 * made with New label…; Repeat… and the rule in the project's settings; time added,
 * edited and removed; the three switches and the time zone of the workspace; a launch
 * milestone that Launch names; and no sideways scroll at 390 px. All as the local owner.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'These tests set their own window sizes.');
});

// Tall enough that the open card's fields and its tile are both in the window.
test.use({ viewport: { width: 1280, height: 1100 } });

const WS = 'my-workspace';

async function start(page: Page, enter: (page: Page) => Promise<void>): Promise<SeededCardPlan> {
  await enter(page);
  await expect(page.getByRole('heading', { name: 'Your turn', level: 1 })).toBeVisible();
  return seedCardPlan(callFrom(page), WS, uniqueKey());
}

interface CardRead {
  card: { dueOn: string | null; milestoneId: string | null; labelIds: string[] };
  checklist: { text: string; done: boolean }[];
  time: { totalMinutes: number; entries: { minutes: number; note: string | null }[] } | null;
}

const readPlan = async (page: Page, id: string) =>
  (await callFrom(page)('GET', `/cards/${id}`)) as CardRead;

const menuItems = (page: Page) => page.getByRole('menu').getByRole('menuitem');

test('a due date set, made overdue and cleared, on the tile and in Your turn', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { today } = seeded;
  const card = seeded.cards.second!;
  await openCard(page, key, card);
  const due = page.getByLabel('Due date', { exact: true });
  await expect(due).toHaveValue('');
  await expect(page.getByRole('button', { name: 'No due date' })).toHaveCount(0);

  const soon = addDays(today, 5);
  await due.fill(soon);
  await expect.poll(async () => (await readPlan(page, card.id)).card.dueOn).toBe(soon);
  await expect(tile(page, card.key)).toContainText(`Due ${shortDate(soon, today)}`);
  await expect(tile(page, card.key)).not.toContainText('Overdue');

  await page.goto(`/w/${WS}/turn?project=${key}`);
  const line = page.getByRole('link', { name: new RegExp(card.title) });
  await expect(line).toContainText(`Due ${shortDate(soon, today)}`);

  // A date before today: the tile, the line and the open card say Overdue.
  const late = addDays(today, -2);
  await openCard(page, key, card);
  await due.fill(late);
  await due.press('Enter');
  await expect.poll(async () => (await readPlan(page, card.id)).card.dueOn).toBe(late);
  const overdue = `Overdue, due ${shortDate(late, today)}`;
  await expect(tile(page, card.key)).toContainText(overdue);
  await expect(page.locator('dd [data-slot="overdue"]')).toHaveText(overdue);
  await page.goto(`/w/${WS}/turn?project=${key}`);
  await expect(line).toContainText(overdue);

  // No due date clears it.
  await openCard(page, key, card);
  await page.getByRole('button', { name: 'No due date' }).click();
  await expect.poll(async () => (await readPlan(page, card.id)).card.dueOn).toBeNull();
  await expect(due).toHaveValue('');
  await expect(tile(page, card.key)).not.toContainText('Due ');
  await page.goto(`/w/${WS}/turn?project=${key}`);
  await expect(line).toBeVisible();
  await expect(line).not.toContainText('Due ');
});

test('a checklist from More: Enter adds items, tick, edit, move and remove', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const card = seeded.cards.second!;
  await openCard(page, key, card);

  await chooseMore(page, card.key, 'Add checklist');
  const checklist = page.locator('[data-checklist]');
  const add = checklist.getByLabel('Add an item');
  await expect(add).toBeFocused();
  await page.keyboard.type('Draft the text');
  await page.keyboard.press('Enter');
  await expect(add).toHaveValue('');
  await expect(add).toBeFocused();
  await page.keyboard.type('Check the length');
  await page.keyboard.press('Enter');
  await expect(add).toBeFocused();
  const boxes = checklist.getByRole('checkbox');
  await expect(boxes).toHaveCount(2);
  await expect(boxes.nth(1)).toBeEnabled();
  await expect(checklist.locator('li label')).toHaveText(['Draft the text', 'Check the length']);
  await expect(checklist).toContainText('0 of 2');
  await expect(tile(page, card.key)).toContainText('0 of 2');
  // More no longer offers it.
  await moreButton(page, card.key).click();
  await expect(page.getByRole('menuitem', { name: 'Add checklist' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Tick and untick.
  const first = checklist.getByRole('checkbox', { name: 'Draft the text' });
  await first.click();
  await expect(first).toBeChecked();
  await expect(checklist).toContainText('1 of 2');
  await expect(tile(page, card.key)).toContainText('1 of 2');
  await expect
    .poll(async () => (await readPlan(page, card.id)).checklist.map((item) => item.done))
    .toEqual([true, false]);
  await first.click();
  await expect(first).not.toBeChecked();
  await expect(tile(page, card.key)).toContainText('0 of 2');
  await expect
    .poll(async () => (await readPlan(page, card.id)).checklist.map((item) => item.done))
    .toEqual([false, false]);

  // Edit: the field takes the focus, Enter saves.
  await checklist.getByRole('button', { name: 'Options for item 1' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const field = checklist.getByRole('textbox', { name: 'Item 1' });
  await expect(field).toBeFocused();
  await field.fill('Draft the short text');
  await field.press('Enter');
  await expect(checklist.locator('li label')).toHaveText([
    'Draft the short text',
    'Check the length',
  ]);
  await expect
    .poll(async () => (await readPlan(page, card.id)).checklist.map((item) => item.text))
    .toEqual(['Draft the short text', 'Check the length']);

  // Move down: the first item has no Move up.
  await checklist.getByRole('button', { name: 'Options for item 1' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect(checklist.locator('li label')).toHaveText([
    'Check the length',
    'Draft the short text',
  ]);
  await expect
    .poll(async () => (await readPlan(page, card.id)).checklist.map((item) => item.text))
    .toEqual(['Check the length', 'Draft the short text']);

  // Remove: the focus moves to the item that took its place.
  await checklist.getByRole('button', { name: 'Options for item 1' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(checklist.locator('li label')).toHaveText(['Draft the short text']);
  await expect(checklist.getByRole('checkbox', { name: 'Draft the short text' })).toBeFocused();
  await expect(tile(page, card.key)).toContainText('0 of 1');
  await expect
    .poll(async () => (await readPlan(page, card.id)).checklist.map((item) => item.text))
    .toEqual(['Draft the short text']);
});

test('a milestone picked, and a label made with New label…, then taken off', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const card = seeded.cards.second!;
  await openCard(page, key, card);

  await page.getByRole('button', { name: 'Milestone: No milestone' }).click();
  await page.getByRole('menuitemradio', { name: /^Beta/ }).click();
  await expect(page.getByRole('button', { name: 'Milestone: Beta' })).toBeVisible();
  await expect
    .poll(async () => (await readPlan(page, card.id)).card.milestoneId?.toLowerCase())
    .toBe(seeded.milestones.beta.toLowerCase());

  const labels = page.getByRole('list', { name: 'Labels' });
  await expect(labels).toHaveCount(0);
  await page.getByRole('button', { name: 'Labels…' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Docs' })).not.toBeChecked();
  await page.getByRole('menuitem', { name: 'New label…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New label' });
  await dialog.getByLabel('Name').fill('Urgent');
  await dialog.getByRole('radio', { name: 'Pink' }).check();
  await dialog.getByRole('button', { name: 'Add label' }).click();
  await expect(dialog).toBeHidden();
  // A label made from a card is put on it.
  await expect(labels).toHaveText('Urgent');
  await expect(tile(page, card.key).locator('[data-slot="label-tag"]')).toHaveText('Urgent');
  await expect.poll(async () => (await readPlan(page, card.id)).card.labelIds).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Labels…' })).toBeFocused();

  // Taken off from the same menu.
  await page.getByRole('button', { name: 'Labels…' }).click();
  const urgent = page.getByRole('menuitemcheckbox', { name: 'Urgent' });
  await expect(urgent).toBeChecked();
  await urgent.click();
  await expect(urgent).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(labels).toHaveCount(0);
  await expect(tile(page, card.key).locator('[data-slot="label-tag"]')).toHaveCount(0);
  await expect.poll(async () => (await readPlan(page, card.id)).card.labelIds).toEqual([]);
});

test('Repeat… makes a rule, which the project settings pause, resume and remove', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key, name } = seeded.project;
  const card = seeded.cards.second!;
  await openCard(page, key, card);

  await chooseMore(page, card.key, 'Repeat…');
  const dialog = page.getByRole('dialog', { name: 'Repeat this card' });
  await expect(dialog.getByText(/^Next cards: /)).toBeVisible();
  // Every 1 week on today's weekday, as a new rule starts.
  await expect(dialog.getByRole('combobox', { name: 'Unit' })).toHaveValue('week');
  await dialog.getByRole('button', { name: 'Make rule' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Made a rule from this card.')).toBeVisible();
  // The card it was made from stays as it was.
  await expect(page.getByText('From a rule')).toHaveCount(0);

  await page.goto(`/w/${WS}/settings/projects/${key.toLowerCase()}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
  const rules = page.getByRole('region', { name: 'Recurring cards' });
  const rule = rules.getByRole('listitem').filter({ hasText: card.title });
  await expect(rule).toContainText('Active');
  await expect(rule).toContainText(/Every week/i);

  await rule.getByRole('button', { name: 'Pause' }).click();
  await expect(rule).toContainText('Paused');
  await expect(rule.getByRole('button', { name: 'Resume' })).toBeVisible();
  await page.reload();
  await expect(rule).toContainText('Paused');
  await rule.getByRole('button', { name: 'Resume' }).click();
  await expect(rule).toContainText('Active');
  await expect(rule.getByRole('button', { name: 'Pause' })).toBeVisible();

  // Settings' list of sections at the side makes the column narrower, so the rule sits
  // lower, where the toasts of Pause and Resume are: wait for them to go, with the pointer
  // off them, since a toast under the pointer stays.
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });
  await rule.getByRole('button', { name: `Options for the rule ${card.title}` }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  const confirm = page.getByRole('alertdialog', { name: `Remove the rule ${card.title}?` });
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(confirm).toBeHidden();
  await expect(rule).toHaveCount(0);
  await expect(rules).toContainText('No recurring cards yet');
});

test('time added on a card, then edited and removed', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { today } = seeded;
  const card = seeded.cards.second!;
  await openCard(page, key, card);
  await expect(page.locator('[data-time]')).toHaveCount(0);

  await chooseMore(page, card.key, 'Add time');
  const dialog = page.getByRole('dialog', { name: 'Add time' });
  await expect(dialog.getByLabel('Date')).toHaveValue(today);
  await dialog.getByLabel('Hours').fill('1');
  await dialog.getByLabel('Minutes').fill('30');
  await dialog.getByLabel('Note').fill('Tried it on two phones.');
  await dialog.getByRole('button', { name: 'Add time' }).click();
  await expect(dialog).toBeHidden();
  const time = page.locator('[data-time]');
  await expect(time).toContainText('1 h 30 min');
  await expect(time).toContainText('Tried it on two phones.');
  await expect.poll(async () => (await readPlan(page, card.id)).time?.totalMinutes).toBe(90);

  const options = time.getByRole('button', {
    name: `Options for the time of ${shortDate(today, today)}`,
  });
  await options.click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit time' });
  await expect(edit.getByLabel('Hours')).toHaveValue('1');
  await expect(edit.getByLabel('Minutes')).toHaveValue('30');
  await edit.getByLabel('Minutes').fill('45');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  await expect(time).toContainText('1 h 45 min');
  await expect(options).toBeFocused();
  await expect.poll(async () => (await readPlan(page, card.id)).time?.totalMinutes).toBe(105);

  await options.click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove this time?' });
  await expect(confirm).toContainText(`1 h 45 min on ${shortDate(today, today)}`);
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(confirm).toBeHidden();
  await expect(time).toHaveCount(0);
  await expect.poll(async () => (await readPlan(page, card.id)).time?.entries.length ?? 0).toBe(0);
});

test('the workspace switches hide Repeat…, Add time and the Gantt, and the time zone stays', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { today } = seeded;
  const card = seeded.cards.second!;
  await callFrom(page)('POST', `/cards/${card.id}/time`, { on: today, minutes: 20, note: null });
  const views = page.getByRole('navigation', { name: 'Board views' });

  await openCard(page, key, card);
  await moreButton(page, card.key).click();
  await expect(menuItems(page)).toHaveText(['Add checklist', 'Repeat…', 'Add time']);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-time]')).toContainText('20 min');
  await page.goto(`/w/${WS}/board?project=${key}`);
  await expect(views.getByRole('link')).toHaveText([
    'Lanes',
    'Calendar',
    'Timeline',
    'Gantt',
    'Epics',
  ]);

  // The switches are in Settings, Planning features.
  const settings = `/w/${WS}/settings/planning`;
  const switchOf = (name: string) =>
    page
      .locator('[data-planning-switches]')
      .getByRole('checkbox', { name: new RegExp(`^${name}`) });
  await page.goto(settings);
  for (const name of ['Recurring cards', 'Time tracking', 'Gantt view']) {
    await expect(switchOf(name)).toBeChecked();
    await switchOf(name).click();
    await expect(page.getByText(`${name} is off.`)).toBeVisible();
    await expect(switchOf(name)).not.toBeChecked();
  }
  await page.reload();
  for (const name of ['Recurring cards', 'Time tracking', 'Gantt view']) {
    await expect(switchOf(name)).not.toBeChecked();
  }

  await openCard(page, key, card);
  await moreButton(page, card.key).click();
  await expect(menuItems(page)).toHaveText(['Add checklist']);
  await page.keyboard.press('Escape');
  // The time is hidden, and kept.
  await expect(page.locator('[data-time]')).toHaveCount(0);
  await page.goto(`/w/${WS}/board?project=${key}`);
  await expect(views.getByRole('link')).toHaveText(['Lanes', 'Calendar', 'Timeline', 'Epics']);

  await page.goto(settings);
  for (const name of ['Recurring cards', 'Time tracking', 'Gantt view']) {
    await switchOf(name).click();
    await expect(page.getByText(`${name} is on.`)).toBeVisible();
    await expect(switchOf(name)).toBeChecked();
  }
  await openCard(page, key, card);
  await moreButton(page, card.key).click();
  await expect(menuItems(page)).toHaveText(['Add checklist', 'Repeat…', 'Add time']);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-time]')).toContainText('20 min');
  await page.goto(`/w/${WS}/board?project=${key}`);
  await expect(views.getByRole('link')).toHaveText([
    'Lanes',
    'Calendar',
    'Timeline',
    'Gantt',
    'Epics',
  ]);

  // The time zone is saved at once and read back after a reload. It is under
  // Settings, Workspace.
  await page.goto(`/w/${WS}/settings/workspace`);
  const zone = page.getByLabel('Time zone');
  await expect(zone).not.toHaveValue('Pacific/Auckland');
  await zone.selectOption('Pacific/Auckland');
  await expect(page.getByText('The time zone is now Pacific/Auckland.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Time zone')).toHaveValue('Pacific/Auckland');
  const workspace = (await callFrom(page)('GET', `/workspaces/${WS}`)) as {
    timeZone?: string;
    workspace?: { timeZone: string };
  };
  expect(workspace.timeZone ?? workspace.workspace?.timeZone).toBe('Pacific/Auckland');
});

test('a milestone made in the project settings and made the launch milestone, on Launch', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { today } = seeded;
  await page.goto(`/w/${WS}/settings/projects/${key.toLowerCase()}`);
  const milestones = page.getByRole('region', { name: 'Milestones' });
  await expect(milestones.locator('[data-milestone="beta"]')).toBeVisible();

  await milestones.getByRole('button', { name: 'New milestone' }).click();
  const dialog = page.getByRole('dialog', { name: 'New milestone' });
  await dialog.getByLabel('Name').fill('Public beta');
  await expect(dialog.getByLabel('Key')).toHaveValue('public-beta');
  const on = addDays(today, 20);
  await dialog.getByLabel('Date').fill(on);
  await dialog.getByRole('button', { name: 'Add milestone' }).click();
  await expect(dialog).toBeHidden();
  const made = milestones.locator('[data-milestone="public-beta"]');
  await expect(made).toContainText('Public beta');
  await expect(made).toContainText(shortDate(on, today));
  await expect(made).not.toContainText('Launch');

  await made.getByRole('button', { name: 'Options for Public beta' }).click();
  await page.getByRole('menuitem', { name: 'Make it the launch milestone' }).click();
  await expect(page.getByText('Public beta is now the launch milestone.')).toBeVisible();
  await expect(made).toContainText('Launch');
  // The launch date follows it.
  await expect(page.getByLabel(/Launch date/)).toHaveValue(on);

  await page.goto(`/w/${WS}/ship/launch?project=${key}`);
  await expect(page.locator('[data-launch-milestone]')).toHaveText(
    'Follows the milestone Public beta',
  );
  await expect(page.locator('[data-countdown]')).toHaveText('20 days');
});

test('the open card in a sheet does not scroll sideways at 390 px', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  await dressCard(callFrom(page), WS, seeded);
  const { key } = seeded.project;
  const card = seeded.cards.first!;
  await page.setViewportSize({ width: 390, height: 844 });
  await openCard(page, key, card);
  const sheet = page.getByRole('dialog', { name: card.key });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-checklist] li')).toHaveCount(3);
  await expect(sheet.getByRole('list', { name: 'Labels' }).getByRole('listitem')).toHaveCount(2);
  await expect(sheet.locator('[data-time]')).toContainText('1 h 20 min');
  expect(await fitsViewport(page)).toBe(true);

  await sheet.locator('[data-checklist]').scrollIntoViewIfNeeded();
  expect(await fitsViewport(page)).toBe(true);
  await moreButton(page, card.key).click();
  await expect(page.getByRole('menu')).toBeVisible();
  // The entries of More join the overflow menu.
  await expect(page.getByRole('menuitem', { name: 'Repeat…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Add time' })).toBeVisible();
  expect(await fitsViewport(page)).toBe(true);
  await page.keyboard.press('Escape');

  await sheet.getByRole('button', { name: 'Labels…' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Bug' })).toBeChecked();
  expect(await fitsViewport(page)).toBe(true);
});
