import type { Page } from '@playwright/test';
import { expect, fitsViewport, test } from './support/fixtures.ts';
import { callFrom, press, tile, uniqueKey } from './support/cards.ts';
import { addDays, seedPlan, shortDate, type SeededPlan } from './support/planning-board.ts';

/**
 * The Board's views and planning on the Board: the view switch keeps the filters, the
 * Calendar's month and List, the
 * Timeline's progress and New milestone, a drag in the Gantt by pointer and by keyboard
 * that writes the two dates and nothing else, its Table and Dates…, the Gantt
 * hidden while its switch is off, the label and due filters, saved views, and no
 * sideways scroll at 390 px.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'These tests set their own window sizes.');
});

// Tall enough that every row of the seeded Gantt is in the window while a bar is dragged.
test.use({ viewport: { width: 1280, height: 1200 } });

const WS = 'my-workspace';

async function start(page: Page, enter: (page: Page) => Promise<void>): Promise<SeededPlan> {
  await enter(page);
  await expect(page.getByRole('heading', { name: 'Your turn', level: 1 })).toBeVisible();
  return seedPlan(callFrom(page), WS, uniqueKey());
}

const views = (page: Page) => page.getByRole('navigation', { name: 'Board views' });

/** A card as the API has it, for what a plan write must leave as it was. */
async function cardOf(page: Page, id: string) {
  return ((await callFrom(page)('GET', `/cards/${id}`)) as { card: Record<string, unknown> }).card;
}

function withoutDates(card: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(card).filter(([name]) => name !== 'startOn' && name !== 'dueOn'),
  );
}

test('the view switch moves between the views and keeps the filters', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards } = seeded;
  await page.goto(`/w/${WS}/board?project=${key}`);
  await expect(tile(page, cards.first!.key)).toBeVisible();
  await expect(views(page).getByRole('link', { name: 'Lanes' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(views(page).getByRole('link')).toHaveText([
    'Lanes',
    'Calendar',
    'Timeline',
    'Gantt',
    'Epics',
  ]);

  // The Due filter, in the URL.
  await page.getByRole('button', { name: 'Due', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Overdue' }).click();
  await expect(page).toHaveURL(/due=overdue/);
  await expect(tile(page, cards.second!.key)).toBeVisible();
  await expect(tile(page, cards.first!.key)).toHaveCount(0);

  await views(page).getByRole('link', { name: 'Calendar' }).click();
  await expect(page).toHaveURL(new RegExp(`/board/calendar\\?.*due=overdue`));
  await expect(page).toHaveURL(new RegExp(`project=${key}`));
  await expect(views(page).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(views(page).getByRole('link', { name: 'Lanes' })).not.toHaveAttribute(
    'aria-current',
  );
  // The h1 takes the focus, and the page names the view.
  await expect(page.getByRole('heading', { name: 'Board', level: 1 })).toBeFocused();
  await expect(page).toHaveTitle(`Calendar · Board · Harbor ${key} · Turnkeel`);
  await expect(page.getByRole('button', { name: 'Due: Overdue' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await views(page).getByRole('link', { name: 'Timeline' }).click();
  await expect(page).toHaveURL(new RegExp(`/board/timeline\\?.*due=overdue`));
  await expect(page).toHaveTitle(`Timeline · Board · Harbor ${key} · Turnkeel`);
  // Only the overdue card is left in Beta.
  const beta = page.getByRole('region', { name: 'Beta' });
  await expect(beta).toContainText(cards.second!.title);
  await expect(beta).not.toContainText(cards.first!.title);

  await views(page).getByRole('link', { name: 'Gantt' }).click();
  await expect(page).toHaveURL(new RegExp(`/board/gantt\\?.*due=overdue`));
  await views(page).getByRole('link', { name: 'Lanes' }).click();
  await expect(page).toHaveURL(new RegExp(`/board\\?.*due=overdue`));
  await expect(page).toHaveTitle(`Board · Harbor ${key} · Turnkeel`);
});

test('the Calendar: a month from Monday, an overdue card, N more, and the List', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, today } = seeded;
  // Four more cards due on one day, so the day shows three and "1 more".
  const busy = addDays(today, 20);
  const call = callFrom(page);
  for (const title of ['Order the stickers', 'Book the room', 'Print the flyers', 'Pack the kit']) {
    const view = (await call('POST', `/workspaces/${WS}/projects/${key}/cards`, { title })) as {
      card: { id: string };
    };
    await call('POST', `/cards/${view.card.id}/plan`, { dueOn: busy });
  }

  const late = addDays(today, -2);
  await page.goto(`/w/${WS}/board/calendar?project=${key}&month=${late.slice(0, 7)}`);
  const month = page.getByRole('table');
  await expect(month).toBeVisible();
  await expect(month.getByRole('columnheader')).toHaveText([
    'Mon',
    'Tue',
    'Wed',
    'Thu',
    'Fri',
    'Sat',
    'Sun',
  ]);
  // The overdue card says so, with its holder; the milestone has its flag and name.
  const overdue = page.locator(`[data-day="${late}"]`);
  await expect(overdue).toContainText(cards.second!.key);
  await expect(overdue).toContainText('Overdue');
  await expect(overdue).toContainText('You');
  await expect(page.locator(`[data-day="${today}"]`)).toContainText('Today');

  // A card opens in the open card beside the month.
  await overdue.getByRole('link', { name: new RegExp(cards.second!.key) }).click();
  await expect(page).toHaveURL(new RegExp(`card=${cards.second!.key}`));
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(cards.second!.title);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page).not.toHaveURL(/card=/);

  // The month of the busy day: three entries, then "1 more", which opens the day in List.
  await page.goto(`/w/${WS}/board/calendar?project=${key}&month=${busy.slice(0, 7)}`);
  const day = page.locator(`[data-day="${busy}"]`);
  await expect(day.getByRole('listitem')).toHaveCount(3);
  await day.getByRole('link', { name: `1 more on ${shortDate(busy, today)}` }).click();
  await expect(page).toHaveURL(/layout=list/);
  const list = page.getByRole('region', { name: shortDate(busy, today) });
  await expect(list.getByRole('listitem')).toHaveCount(4);
  await expect(page.getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true');

  // The List of this month: the overdue card's line says when it was due.
  await page.goto(`/w/${WS}/board/calendar?project=${key}&layout=list&month=${late.slice(0, 7)}`);
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('region', { name: shortDate(late, today) })).toContainText(
    `Overdue, due ${shortDate(late, today)}`,
  );
  // The milestone has its flag and its name on its day.
  const beta = addDays(today, 10);
  await page.goto(`/w/${WS}/board/calendar?project=${key}&month=${beta.slice(0, 7)}`);
  await expect(page.locator(`[data-day="${beta}"]`)).toContainText('Beta');

  // A month with nothing says what makes an entry appear.
  await page.goto(`/w/${WS}/board/calendar?project=${key}&layout=list&month=2031-03`);
  await expect(page.getByText('Nothing is due in March.')).toBeVisible();
  await expect(page.getByText('A card shows here once it has a due date.')).toBeVisible();
});

test('the Timeline: progress, Past its date, In no milestone and New milestone', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, today } = seeded;
  await page.goto(`/w/${WS}/board/timeline?project=${key}`);
  const strip = page.getByRole('navigation', { name: 'Milestones' });
  await expect(strip.getByRole('link')).toHaveText(['Alpha', 'Beta']);

  const alpha = page.getByRole('region', { name: 'Alpha' });
  await expect(alpha).toContainText('1 of 2 done');
  await expect(alpha).toContainText('Past its date');
  await expect(alpha).toContainText(cards.agent!.title);
  const beta = page.getByRole('region', { name: 'Beta' });
  await expect(beta).toContainText('0 of 2 done');
  await expect(beta).not.toContainText('Past its date');
  await expect(beta).toContainText('The first build that testers outside the team get.');

  // What is in no milestone starts closed, with its count.
  const none = page.getByRole('button', { name: 'In no milestone, 5' });
  await expect(none).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText(cards.doing!.title)).toHaveCount(0);
  await none.click();
  await expect(page.getByText(cards.doing!.title)).toBeVisible();

  // New milestone: the key is suggested from the name.
  await page.getByRole('button', { name: 'New milestone' }).click();
  const dialog = page.getByRole('dialog', { name: 'New milestone' });
  await dialog.getByLabel('Name').fill('Release candidate');
  await expect(dialog.getByLabel('Key')).toHaveValue('release-candidate');
  await dialog.getByLabel('Date').fill(addDays(today, 30));
  await dialog.getByRole('button', { name: 'Make milestone' }).click();
  await expect(dialog).toBeHidden();
  const made = page.getByRole('region', { name: 'Release candidate' });
  await expect(made).toContainText('release-candidate');
  await expect(made).toContainText('Nothing belongs to it yet.');
  await expect(strip.getByRole('link')).toHaveText(['Alpha', 'Beta', 'Release candidate']);

  // Edit and Remove are in its overflow menu.
  await page.getByRole('button', { name: 'Options for Release candidate' }).click();
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove milestone' }).click();
  await expect(made).toHaveCount(0);
});

test('a drag in the Gantt by pointer writes the start and due dates and nothing else', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, today } = seeded;
  await page.goto(`/w/${WS}/board/gantt?project=${key}`);
  const bar = page.locator(`[data-bar="${cards.doing!.key}"]`);
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAccessibleName(
    `${cards.doing!.key}, ${shortDate(addDays(today, 1), today)} to ${shortDate(addDays(today, 8), today)}, You`,
  );
  // The blocked card starts before its blocker is due, and its row says so.
  await expect(page.getByText(`Starts before ${cards.first!.key} is due`)).toBeVisible();

  const before = await cardOf(page, cards.doing!.id);
  // The body moves both dates: two days of 32 px to the right.
  const box = (await bar.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width / 2 + 64, box.y + box.height / 2, { steps: 8 });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect
    .poll(async () => {
      const card = await cardOf(page, cards.doing!.id);
      return [card.startOn, card.dueOn];
    })
    .toEqual([addDays(today, 3), addDays(today, 10)]);
  // The owner, the column, the rank, the blockers and the revision stay.
  expect(withoutDates(await cardOf(page, cards.doing!.id))).toEqual(withoutDates(before));
  // The drag did not open the card.
  await expect(page).not.toHaveURL(/card=/);

  // The end handle moves the due date alone.
  const end = page.locator(`[data-bar="${cards.first!.key}"] ~ [data-handle="end"]`);
  const handle = (await end.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x - 10, handle.y + handle.height / 2, { steps: 4 });
  await page.mouse.move(handle.x + handle.width / 2 - 32, handle.y + handle.height / 2, {
    steps: 8,
  });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect
    .poll(async () => {
      const card = await cardOf(page, cards.first!.id);
      return [card.startOn, card.dueOn];
    })
    .toEqual([addDays(today, -2), addDays(today, 4)]);

  // A click on a bar opens the card.
  await page.locator(`[data-bar="${cards.doing!.key}"]`).click();
  await expect(page).toHaveURL(new RegExp(`card=${cards.doing!.key}`));
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(cards.doing!.title);
});

test('a bar of the Gantt moves by keyboard, and Escape puts it back', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, today } = seeded;
  await page.goto(`/w/${WS}/board/gantt?project=${key}`);
  const bar = page.getByRole('button', { name: new RegExp(`^${cards.doing!.key}, `) });
  const before = await cardOf(page, cards.doing!.id);

  // Space picks it up, Right moves it a day and Shift+Right a week, Space drops it.
  await bar.focus();
  await press(page, 'Space');
  await press(page, 'ArrowRight');
  await press(page, 'Shift+ArrowRight');
  await press(page, 'Space');
  await expect
    .poll(async () => {
      const card = await cardOf(page, cards.doing!.id);
      return [card.startOn, card.dueOn];
    })
    .toEqual([addDays(today, 9), addDays(today, 16)]);
  expect(withoutDates(await cardOf(page, cards.doing!.id))).toEqual(withoutDates(before));
  // The focus stays on the bar, and a polite region reads the new dates.
  await expect(page.locator(`[data-bar="${cards.doing!.key}"]`)).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'now runs from' }).first()).toHaveText(
    `${cards.doing!.key} now runs from ${shortDate(addDays(today, 9), today)} to ${shortDate(addDays(today, 16), today)}.`,
  );

  // Escape puts it back, and nothing is written.
  await press(page, 'Space');
  await press(page, 'ArrowLeft');
  await press(page, 'Escape');
  await page.waitForTimeout(300);
  const card = await cardOf(page, cards.doing!.id);
  expect([card.startOn, card.dueOn]).toEqual([addDays(today, 9), addDays(today, 16)]);
  // Enter opens the card.
  await page.locator(`[data-bar="${cards.doing!.key}"]`).focus();
  await press(page, 'Enter');
  await expect(page).toHaveURL(new RegExp(`card=${cards.doing!.key}`));
});

test('the Gantt as a Table, Not on the chart, and Dates…', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, today } = seeded;
  await page.goto(`/w/${WS}/board/gantt?project=${key}`);
  await page.getByRole('radio', { name: 'Table' }).click();
  await expect(page).toHaveURL(/layout=table/);
  const table = page.getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveText([
    'Card',
    'Waiting on',
    'Start',
    'Due',
    'Blocked by',
    'Dates',
  ]);
  const blocked = table.getByRole('row', { name: new RegExp(cards.blocked!.key) });
  await expect(blocked).toContainText(cards.first!.key);
  await expect(blocked).toContainText(`Starts before ${cards.first!.key} is due`);
  await expect(table.getByRole('row', { name: new RegExp(cards.doing!.key) })).toContainText(
    shortDate(addDays(today, 1), today),
  );

  // Not on the chart: what each card has, in words; its first due date set with Dates….
  const notOnChart = page.getByRole('region', { name: 'Not on the chart' });
  await expect(notOnChart).toContainText(
    `Starts ${shortDate(addDays(today, 2), today)}, no due date`,
  );
  await expect(notOnChart).toContainText(`Due ${shortDate(today, today)}, no start date`);
  await notOnChart.getByRole('button', { name: `Dates of ${cards.unassigned!.key}…` }).click();
  const dialog = page.getByRole('dialog', { name: `Dates of ${cards.unassigned!.key}` });
  await expect(dialog.getByLabel('Start date')).toHaveValue(addDays(today, 2));
  await dialog.getByLabel('Due date').fill(addDays(today, 6));
  await dialog.getByRole('button', { name: 'Save dates' }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await cardOf(page, cards.unassigned!.id)).dueOn)
    .toBe(addDays(today, 6));
  await expect(table.getByRole('row', { name: new RegExp(cards.unassigned!.key) })).toBeVisible();

  // No start date clears the start alone.
  await table.getByRole('button', { name: `Dates of ${cards.unassigned!.key}…` }).click();
  await dialog.getByRole('button', { name: 'No start date' }).click();
  await dialog.getByRole('button', { name: 'Save dates' }).click();
  await expect
    .poll(async () => {
      const card = await cardOf(page, cards.unassigned!.id);
      return [card.startOn, card.dueOn];
    })
    .toEqual([null, addDays(today, 6)]);

  // Below 640 px the Gantt is its Table alone, each row stacked so that its dates are on
  // the screen, and a row of Not on the chart keeps its title.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/w/${WS}/board/gantt?project=${key}`);
  const list = page.getByRole('list', { name: 'Cards on the chart' });
  await expect(list).toBeVisible();
  await expect(page.getByRole('table')).toBeHidden();
  await expect(page.getByRole('radio', { name: 'Chart' })).toHaveCount(0);
  const stacked = list.locator(`[data-key="${cards.blocked!.key}"]`);
  await expect(stacked).toContainText(/Starts \d+ \w+/);
  await expect(stacked).toContainText(/Due \d+ \w+|Overdue/);
  const starts = await stacked.getByText(/^Starts \d/).boundingBox();
  expect(starts !== null && starts.x + starts.width <= 390).toBe(true);
  const title = page
    .getByRole('region', { name: 'Not on the chart' })
    .locator(`[data-key="${cards.unassigned!.key}"] a span`)
    .last();
  expect((await title.boundingBox())?.width ?? 0).toBeGreaterThan(80);
});

test('while the Gantt is off it is drawn nowhere, and a saved Gantt view opens as Lanes', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const call = callFrom(page);
  const saved = (await call('POST', `/workspaces/${WS}/projects/${key}/views`, {
    name: 'Plan',
    view: 'gantt',
    query: { due: 'any' },
  })) as { id: string };
  await call('PATCH', `/workspaces/${WS}`, { planning: { gantt: false } });

  await page.goto(`/w/${WS}/board?project=${key}`);
  await expect(views(page).getByRole('link')).toHaveText([
    'Lanes',
    'Calendar',
    'Timeline',
    'Epics',
  ]);
  // Its address shows Lanes.
  await page.goto(`/w/${WS}/board/gantt?project=${key}&due=overdue`);
  await expect(page).toHaveURL(new RegExp(`/board\\?`));
  await expect(page).toHaveURL(/due=overdue/);
  await expect(views(page).getByRole('link', { name: 'Lanes' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await page.goto(`/w/${WS}/board?project=${key}`);
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('menuitem', { name: 'Plan' }).click();
  await expect(page).toHaveURL(new RegExp(`/board\\?.*saved=${saved.id}`));
  await expect(page).toHaveURL(/due=any/);

  // Turned on again, it is back.
  await call('PATCH', `/workspaces/${WS}`, { planning: { gantt: true } });
  await page.reload();
  await expect(views(page).getByRole('link')).toHaveText([
    'Lanes',
    'Calendar',
    'Timeline',
    'Gantt',
    'Epics',
  ]);
});

test('the label and due filters, and a tile with its labels, checklist and due date', async ({
  page,
  enter,
}) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, labels, today } = seeded;
  await page.goto(`/w/${WS}/board?project=${key}`);

  // The tile: two label tags, then "+1"; "1 of 3"; the due date.
  const first = tile(page, cards.first!.key);
  await expect(first.locator('[data-slot="label-tag"]')).toHaveCount(2);
  await expect(first).toContainText('+1');
  await expect(first).toContainText('1 of 3');
  await expect(first).toContainText(`Due ${shortDate(addDays(today, 5), today)}`);
  await expect(tile(page, cards.second!.key)).toContainText(
    `Overdue, due ${shortDate(addDays(today, -2), today)}`,
  );
  // A card with none of them looks as it did.
  const party = tile(page, cards.party!.key);
  await expect(party.locator('[data-slot="label-tag"]')).toHaveCount(0);
  await expect(party).not.toContainText('Due ');

  await page.getByRole('button', { name: 'Label', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Bug' }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`label=${labels.bug}`));
  await expect(tile(page, cards.first!.key)).toBeVisible();
  await expect(tile(page, cards.second!.key)).toBeVisible();
  await expect(tile(page, cards.doing!.key)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Label: Bug' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByRole('button', { name: 'Due', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Overdue' }).click();
  await expect(tile(page, cards.first!.key)).toHaveCount(0);
  await expect(tile(page, cards.second!.key)).toBeVisible();

  // Clear filters takes off every filter.
  await page.getByRole('button', { name: 'Due: Overdue' }).click();
  await page.getByRole('menuitemradio', { name: 'Due in 7 days' }).click();
  await page.getByRole('button', { name: 'Label: Bug' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Bug' }).click();
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/label=/);
  await expect(tile(page, cards.first!.key)).toBeVisible();
  await expect(tile(page, cards.agent!.key)).toBeVisible();
  await expect(tile(page, cards.second!.key)).toHaveCount(0);
});

test('saving a view, opening it, renaming and removing it', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  const { cards, labels } = seeded;
  // Views is drawn only once there is something to save or open.
  await page.goto(`/w/${WS}/board?project=${key}`);
  await expect(tile(page, cards.first!.key)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Views' })).toHaveCount(0);

  await page.goto(`/w/${WS}/board/calendar?project=${key}&due=overdue`);
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('menuitem', { name: 'Save this view…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save this view' });
  await expect(dialog.getByRole('checkbox', { name: 'Share with the project' })).toBeVisible();
  await dialog.getByLabel('Name').fill('Late cards');
  await dialog.getByRole('button', { name: 'Save view' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/saved=/);
  // The open view names itself after the h1.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByText('Late cards', { exact: true })).toBeVisible();

  // It opens from Lanes with its view and its filters.
  await page.goto(`/w/${WS}/board?project=${key}`);
  await page.getByRole('button', { name: 'Views' }).click();
  await expect(page.getByRole('menu')).toContainText('Yours');
  await page.getByRole('menuitem', { name: 'Late cards' }).click();
  await expect(page).toHaveURL(new RegExp(`/board/calendar\\?.*due=overdue`));
  await expect(page).toHaveURL(/saved=/);

  // Rename and Remove are in its menu.
  await page.getByRole('button', { name: 'Options for the view Late cards' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  const rename = page.getByRole('dialog', { name: 'Rename the view' });
  await rename.getByLabel('Name').fill('Overdue cards');
  await rename.getByRole('button', { name: 'Rename' }).click();
  await expect(rename).toBeHidden();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByText('Overdue cards', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Options for the view Overdue cards' }).click();
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove view' }).click();
  await expect(page).not.toHaveURL(/saved=/);
  await expect(page.getByText('Overdue cards', { exact: true })).toHaveCount(0);

  // A view that names a removed label opens without it.
  const call = callFrom(page);
  await call('POST', `/workspaces/${WS}/projects/${key}/views`, {
    name: 'Bugs',
    view: 'lanes',
    query: { label: `${labels.bug},${labels.store}` },
  });
  await call('DELETE', `/labels/${labels.bug}`);
  await page.goto(`/w/${WS}/board?project=${key}`);
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('menuitem', { name: 'Bugs' }).click();
  await expect(page).toHaveURL(new RegExp(`label=${labels.store}`));
  await expect(page).not.toHaveURL(new RegExp(labels.bug));
});

test('no view scrolls sideways at 390 px', async ({ page, enter }) => {
  const seeded = await start(page, enter);
  const { key } = seeded.project;
  await page.setViewportSize({ width: 390, height: 844 });
  const { cards } = seeded;
  const shown = {
    board: () => tile(page, cards.first!.key),
    'board/calendar': () => page.getByRole('link', { name: new RegExp(cards.second!.key) }),
    'board/timeline': () => page.getByRole('region', { name: 'Beta' }),
    'board/gantt': () => page.getByRole('list', { name: 'Cards on the chart' }),
  };
  for (const [path, content] of Object.entries(shown)) {
    await page.goto(`/w/${WS}/${path}?project=${key}`);
    await expect(page.getByRole('navigation', { name: 'Board views' })).toBeVisible();
    // The view's own answer has arrived.
    await expect(content().first()).toBeVisible();
    expect(await fitsViewport(page), path).toBe(true);
  }
});
