import { expect, test } from './support/fixtures.ts';

/**
 * The Board: its groups, drag and drop by pointer and by keyboard with the
 * table of 5.1, the dialog "Waiting on whom, or until when?" and its Cancel, the drop of
 * a blocked card refused, the open card with the save rule, a status line added once,
 * and a move that shows on a second page through the stream.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The phone layout of the Board has its own tests (cards-phone.spec.ts).');
});

// Tall enough that every row of the seeded Board is in the window while a tile is dragged.
test.use({ viewport: { width: 1280, height: 1500 } });

const board = (key: string) => `/w/my-workspace/board?project=${key}`;

test('the Board draws a row per holder in each turn group, and Done', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seed(page);
  const { key } = seeded.project;
  await page.goto(board(key));
  await expect(page.getByRole('heading', { name: 'Board', level: 1 })).toBeVisible();

  // The header counts each group; Team is not drawn for a workspace of one person.
  await expect(
    page.getByText('Your turn 3 · Agents 1 · Waiting on someone else 3 · Unassigned 1'),
  ).toBeVisible();
  for (const name of ['Your turn', 'Agents', 'Waiting on someone else', 'Unassigned']) {
    await expect(
      page.getByRole('heading', { name: new RegExp(`^${name} \\d`), level: 2 }),
    ).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: /^Team/ })).toHaveCount(0);

  const { cards } = seeded;
  await expect(cell(page, 'Your turn', 'You', 'To do')).toContainText(cards.first!.title);
  await expect(cell(page, 'Your turn', 'You', 'To do')).toContainText(cards.second!.title);
  await expect(cell(page, 'Your turn', 'You', 'In progress')).toContainText(cards.doing!.title);
  await expect(cell(page, 'Agents', seeded.agent.name, 'To do')).toContainText(cards.agent!.title);
  await expect(cell(page, 'Waiting on someone else', 'Store review', 'To do')).toContainText(
    cards.party!.title,
  );
  await expect(cell(page, 'Waiting on someone else', 'Until 15 Jan 2099', 'To do')).toContainText(
    cards.until!.title,
  );
  // A blocked card sits under whoever holds its blocker: the viewer.
  await expect(cell(page, 'Waiting on someone else', 'You', 'To do')).toContainText(
    cards.blocked!.title,
  );
  await expect(tile(page, cards.blocked!.key)).toContainText(`Blocked by ${cards.first!.key}`);
  await expect(cell(page, 'Unassigned', 'Unassigned', 'To do')).toContainText(
    cards.unassigned!.title,
  );
  await expect(cell(page, 'Your turn', 'You', 'Done')).toContainText(cards.done!.title);

  // A tile: the key, the title, the newest status line, priority when High, the area.
  const first = tile(page, cards.first!.key);
  await expect(first).toContainText(
    'The first draft is in the doc. It needs a shorter opening line.',
  );
  await expect(first).toContainText('High');
  await expect(first).toContainText('Store');
  // The waiting pill only when a card waits.
  await expect(tile(page, cards.party!.key)).toContainText('Store review');
});

test('a drag between columns and between groups, by pointer', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(board(seeded.project.key));
  const second = tile(page, cards.second!.key);
  await expect(second).toBeVisible();

  // To In progress: the column changes.
  await drag(
    page,
    second.getByRole('link'),
    cell(page, 'Your turn', 'You', 'In progress'),
    'bottom',
  );
  await expect(cell(page, 'Your turn', 'You', 'In progress')).toContainText(cards.second!.title);
  await expect.poll(async () => (await readCard(page, cards.second!.id)).card.column).toBe('doing');

  // To the agent's row: the agent becomes the owner.
  await drag(
    page,
    tile(page, cards.second!.key).getByRole('link'),
    cell(page, 'Agents', seeded.agent.name, 'In progress'),
  );
  await expect(cell(page, 'Agents', seeded.agent.name, 'In progress')).toContainText(
    cards.second!.title,
  );
  await expect
    .poll(async () => (await readCard(page, cards.second!.id)).card.owner)
    .toEqual({ kind: 'agent', id: seeded.agent.id });

  // To Unassigned: nobody owns it.
  await drag(
    page,
    tile(page, cards.second!.key).getByRole('link'),
    cell(page, 'Unassigned', 'Unassigned', 'To do'),
  );
  await expect(cell(page, 'Unassigned', 'Unassigned', 'To do')).toContainText(cards.second!.title);
  await expect.poll(async () => (await readCard(page, cards.second!.id)).card.owner).toBeNull();

  // The Board read again from the server agrees.
  await page.reload();
  await expect(cell(page, 'Unassigned', 'Unassigned', 'To do')).toContainText(cards.second!.title);
});

test('a drag between columns and between groups, by keyboard', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(board(seeded.project.key));

  // Space picks the tile up, the arrows move it, Space drops it.
  await tile(page, cards.first!.key).getByRole('link').focus();
  await press(page, 'Space');
  await press(page, 'ArrowRight');
  await press(page, 'Space');
  await expect(cell(page, 'Your turn', 'You', 'In progress')).toContainText(cards.first!.title);
  await expect.poll(async () => (await readCard(page, cards.first!.id)).card.column).toBe('doing');
  // The focus stays on the tile in its new place.
  await expect(tile(page, cards.first!.key).getByRole('link')).toBeFocused();

  // Up from the agent's row lands in Your turn: the viewer becomes the owner.
  await tile(page, cards.agent!.key).getByRole('link').focus();
  await press(page, 'Space');
  await press(page, 'ArrowUp');
  await press(page, 'Space');
  await expect(cell(page, 'Your turn', 'You', 'To do')).toContainText(cards.agent!.title);
  await expect
    .poll(async () => (await readCard(page, cards.agent!.id)).card.owner?.kind)
    .toBe('user');

  // Escape puts it back and writes nothing.
  await tile(page, cards.second!.key).getByRole('link').focus();
  await press(page, 'Space');
  await press(page, 'ArrowRight');
  await press(page, 'Escape');
  await expect(cell(page, 'Your turn', 'You', 'To do')).toContainText(cards.second!.title);
  expect((await readCard(page, cards.second!.id)).card.column).toBe('todo');

  // Enter opens the card.
  await tile(page, cards.second!.key).getByRole('link').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`card=${cards.second!.key}`));
});

test('a drop on Waiting asks whom or until when; Cancel puts the card back and writes nothing', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(board(seeded.project.key));

  await drag(
    page,
    tile(page, cards.second!.key).getByRole('link'),
    cell(page, 'Waiting on someone else', 'Store review', 'To do'),
  );
  const dialog = page.getByRole('dialog', { name: 'Waiting on whom, or until when?' });
  await expect(dialog).toBeVisible();
  // The row it was dropped on is the party it starts with.
  await expect(dialog.getByLabel('Party')).toHaveValue('Store review');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(cell(page, 'Your turn', 'You', 'To do')).toContainText(cards.second!.title);
  const untouched = await readCard(page, cards.second!.id);
  expect(untouched.card.waitingFor).toBeNull();

  // Again, with a date only: it waits until then, and the owner stays.
  await drag(
    page,
    tile(page, cards.second!.key).getByRole('link'),
    cell(page, 'Waiting on someone else', 'Store review', 'To do'),
  );
  // The Party field has a datalist, and its emptying by fill('') is sometimes lost: the
  // value stays the preset and the card would wait on Store review. Empty it until it is.
  const party = dialog.getByLabel('Party');
  await expect(party).toHaveValue('Store review');
  await expect(async () => {
    await party.fill('');
    await expect(party).toHaveValue('', { timeout: 500 });
  }).toPass();
  await dialog.getByLabel('Until').fill('2099-03-01');
  await dialog.getByRole('button', { name: 'Set waiting' }).click();
  await expect(cell(page, 'Waiting on someone else', 'Until 1 Mar 2099', 'To do')).toContainText(
    cards.second!.title,
  );
  const waiting = await readCard(page, cards.second!.id);
  expect(waiting.card.waitingFor?.until).toBe('2099-03-01');
  expect(waiting.card.owner?.kind).toBe('user');
});

test('a blocked card is not dragged out of Waiting, and the refusal names the blocker', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(board(seeded.project.key));

  await drag(
    page,
    tile(page, cards.blocked!.key).getByRole('link'),
    cell(page, 'Your turn', 'You', 'To do'),
  );
  await expect(
    page.getByText(`${cards.blocked!.key} is blocked by ${cards.first!.key}, which is still open.`),
  ).toBeVisible();
  await expect(cell(page, 'Waiting on someone else', 'You', 'To do')).toContainText(
    cards.blocked!.title,
  );

  // Move to… offers no entry of Whose turn that would be refused, and says why.
  await tile(page, cards.blocked!.key).hover();
  await page.getByRole('button', { name: `Move ${cards.blocked!.key} to…` }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText(`Blocked by ${cards.first!.key}`);
  await expect(menu.getByRole('menuitem', { name: 'Unassigned' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Waiting on someone else…' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('Move to… changes the column and the order, and the move shows on a second page', async ({
  page,
  context,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(board(seeded.project.key));
  const second = await context.newPage();
  await second.goto(board(seeded.project.key));
  await expect(cell(second, 'Your turn', 'You', 'To do')).toContainText(cards.first!.title);

  await tile(page, cards.first!.key).hover();
  await page.getByRole('button', { name: `Move ${cards.first!.key} to…` }).click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(cell(page, 'Your turn', 'You', 'Done')).toContainText(cards.first!.title);
  // The second page was not reloaded; the stream told it.
  await expect(cell(second, 'Your turn', 'You', 'Done')).toContainText(cards.first!.title);
  // Its blocked card is free now and leaves Waiting on both pages.
  await expect(cell(second, 'Your turn', 'You', 'To do')).toContainText(cards.blocked!.title);

  // Move down, by the menu: the order changes in the cell.
  const todo = cell(page, 'Your turn', 'You', 'To do');
  const titles = async () =>
    (await todo.locator('[data-key]').allTextContents()).map((text) => text.slice(0, 40));
  const before = await titles();
  const firstKey = await todo.locator('[data-key]').first().getAttribute('data-key');
  await tile(page, firstKey!).hover();
  await page.getByRole('button', { name: `Move ${firstKey} to…` }).click();
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(async () => (await titles())[1]).toBe(before[0]);
  await expect
    .poll(async () => await todo.locator('[data-key]').nth(1).getAttribute('data-key'))
    .toBe(firstKey);
});

test('the open card: a title edited on two pages shows both texts and loses neither', async ({
  page,
  context,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const card = seeded.cards.first!;
  const url = `${board(seeded.project.key)}&card=${card.key}`;
  await page.goto(url);
  const other = await context.newPage();
  await other.goto(url);
  const title = page.getByRole('textbox', { name: 'Title' });
  const otherTitle = other.getByRole('textbox', { name: 'Title' });
  await expect(title).toHaveValue(card.title);
  await expect(otherTitle).toHaveValue(card.title);

  // This page's save is held back until the other page has saved its own.
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/cards/*', async (route) => {
    if (route.request().method() === 'PATCH') await held;
    await route.fallback();
  });
  await title.fill('Write the short store description');
  await title.blur();

  await otherTitle.fill('Write the store description in German');
  await otherTitle.blur();
  await expect(other.getByText(/^Saved \d\d:\d\d$/)).toBeVisible();

  release();
  // Both texts are shown, and nothing was overwritten.
  await expect(
    page.getByText('Someone else changed this text while you were writing.', { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole('group', { name: 'Their text' })).toContainText(
    'Write the store description in German',
  );
  await expect(title).toHaveValue('Write the short store description');
  expect((await readCard(page, card.id)).card.title).toBe('Write the store description in German');

  // Keep mine: saved on the rev as it is now.
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await expect(page.getByText(/^Saved \d\d:\d\d$/)).toBeVisible();
  await expect
    .poll(async () => (await readCard(page, card.id)).card.title)
    .toBe('Write the short store description');
  // The other page follows through the stream.
  await expect(otherTitle).toHaveValue('Write the short store description');
});

test('a status line is added once, even when the answer is lost and the add is tried again', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const card = seeded.cards.second!;
  await page.goto(`${board(seeded.project.key)}&card=${card.key}`);

  // The first answer is lost on its way back: the server has the line, the page does not know.
  let lost = false;
  await page.route('**/api/v1/cards/*/status', async (route) => {
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('connectionreset');
      return;
    }
    await route.fallback();
  });
  const box = page.getByRole('textbox', { name: 'Add a status line' });
  await box.fill('The tablet layout works too.');
  await page.getByRole('button', { name: 'Add line' }).click();
  await expect(
    page.getByText('Not saved yet. It stays on this device and keeps trying.'),
  ).toBeVisible();

  // It tries again with the same key, and the line shows once.
  await expect(page.getByRole('region', { name: 'Where it stands' })).toContainText(
    'The tablet layout works too.',
  );
  await expect(box).toHaveValue('');
  const lines = (await readCard(page, card.id)).statusLines.filter(
    (line) => line.text === 'The tablet layout works too.',
  );
  expect(lines).toHaveLength(1);
  await expect(page.locator('ol').getByText('The tablet layout works too.')).toHaveCount(1);
  // The Board's tile shows it as the newest line.
  await expect(tile(page, card.key)).toContainText('The tablet layout works too.');
});

test('New card makes a card with a title and optional fields', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seed(page);
  await page.goto(board(seeded.project.key));
  await page.getByRole('button', { name: 'New card' }).click();
  const dialog = page.getByRole('dialog', { name: 'New card' });
  await dialog.getByRole('button', { name: 'Create card' }).click();
  await expect(dialog.getByText('This is needed.')).toBeVisible();
  await dialog.getByLabel('Title').fill('Translate the screenshots');
  await dialog.getByLabel('Column').selectOption('doing');
  await dialog.getByLabel('Priority').selectOption('high');
  await dialog.getByLabel('Area').fill('Store');
  await dialog.getByRole('button', { name: 'Create card' }).click();
  await expect(dialog).toBeHidden();
  await expect(cell(page, 'Your turn', 'You', 'In progress')).toContainText(
    'Translate the screenshots',
  );
});

test('a title typed as the card is archived elsewhere stays on the screen, says it was not saved, and can be copied', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const card = seeded.cards.second!;
  await page.goto(`${board(seeded.project.key)}&card=${card.key}`);
  const title = page.getByRole('textbox', { name: 'Title' });
  await expect(title).toHaveValue(card.title);
  await title.fill('A title nobody will save');
  await callFrom(page)('POST', `/cards/${card.id}/archive`, {});
  await expect(page.getByText(/^Not saved\. .*It will not try again\.$/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(
    'A title nobody will save',
  );
  await expect(page.getByRole('button', { name: 'Copy my text' })).toBeVisible();
  expect((await readCard(page, card.id)).card.title).toBe(card.title);
});
