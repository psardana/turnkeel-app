import { expect, fitsViewport, test } from './support/fixtures.ts';
import { callFrom, readCard, seed } from './support/cards.ts';

/**
 * Your turn and the Board on a phone: the list is the page,
 * a card opens as a sheet, the Board's groups stack as sections whose rows carry their
 * column as a chip, and Move to… is a sheet. Run by the `phone` project only.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(!isMobile, 'Phone only.');
});

test('Your turn on a phone: lines of three rows, Waiting on others folded, a card in a sheet', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  const bottom = page.getByRole('navigation', { name: 'Main' });
  await expect(bottom.getByRole('link', { name: 'Your turn, 3 waiting on you' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(bottom.getByRole('link', { name: 'Board, 3 waiting on you' })).toBeVisible();

  const lines = page.getByRole('list', { name: 'Your turn' }).getByRole('listitem');
  await expect(lines).toHaveCount(3);
  const box = await lines.first().boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

  // Waiting on others is one row that opens the groups in place.
  const fold = page.getByRole('button', { name: /Waiting on others/ });
  await expect(fold).toContainText('5 lines, waiting on 5');
  await fold.click();
  await expect(page.getByRole('list', { name: 'Unassigned, 1 line' })).toBeVisible();

  await lines.nth(1).getByRole('link').click();
  const sheet = page.getByRole('dialog', { name: cards.second!.key });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('textbox', { name: 'Title' })).toHaveValue(cards.second!.title);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/item=/);
  expect(await fitsViewport(page)).toBe(true);
});

test('the Board on a phone: sections, the column as a chip, and Move to… as a sheet', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(`/w/my-workspace/board?project=${seeded.project.key}`);
  for (const name of ['Your turn', 'Agents', 'Waiting on someone else', 'Unassigned']) {
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  }
  const yours = page.getByRole('region', { name: 'Your turn', exact: true });
  // In progress first, then To do, then Done.
  const keys = await yours
    .locator('[data-key]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-key')));
  expect(keys).toEqual([cards.doing!.key, cards.first!.key, cards.second!.key, cards.done!.key]);

  const row = page.locator(`[data-key="${cards.second!.key}"]`);
  await expect(row).toContainText('To do');
  await row.getByRole('button', { name: `Move ${cards.second!.key} to…` }).click();
  const sheet = page.getByRole('dialog', { name: `Move ${cards.second!.key} to…` });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'In progress' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(`[data-key="${cards.second!.key}"]`)).toContainText('In progress');
  await expect.poll(async () => (await readCard(page, cards.second!.id)).card.column).toBe('doing');

  // Every control is at least 44 px high, and nothing scrolls sideways.
  for (const control of await page
    .locator('main button:visible, main a[data-touch]:visible')
    .all()) {
    const box = await control.boundingBox();
    expect(
      box?.height ?? 0,
      await control.evaluate((element) => element.outerHTML.slice(0, 100)),
    ).toBeGreaterThanOrEqual(44);
  }
  expect(await fitsViewport(page)).toBe(true);
});

test('the Board on a phone shows older done cards on request', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seed(page);
  const call = callFrom(page);
  for (let index = 0; index < 7; index += 1) {
    await call('POST', `/workspaces/my-workspace/projects/${seeded.project.key}/cards`, {
      title: `Old work ${index}`,
      column: 'done',
    });
  }
  await page.goto(`/w/my-workspace/board?project=${seeded.project.key}`);
  const older = page.getByRole('button', { name: 'Show older, 2 more' });
  await expect(older).toBeVisible();
  await older.click();
  await expect(page.getByText('Old work 0')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Show older/ })).toHaveCount(0);
});

test('a card in a sheet on a phone: focus on its title, one bar, and Move to… with the overflow button on one row', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const card = seeded.cards.second!;
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  await page.getByRole('link', { name: new RegExp(card.title) }).click();
  const sheet = page.getByRole('dialog', { name: card.key });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { name: card.title })).toBeFocused();
  // One bar: the sheet's own, which holds the place and Close.
  const close = sheet.getByRole('button', { name: 'Close' });
  // Measured once the sheet has slid in.
  await sheet.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  await expect(close).toHaveCount(1);
  await expect(close.locator('xpath=..')).toContainText('in your turn');
  const ring = await close.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const frame = element.closest('[role="dialog"]')!.getBoundingClientRect();
    return box.top - 4 >= frame.top && box.right + 4 <= Math.min(frame.right, window.innerWidth);
  });
  expect(ring).toBe(true);

  const move = sheet.getByRole('button', { name: 'Move to…' });
  const more = sheet.getByRole('button', { name: `More for ${card.key}` });
  const [a, b] = await Promise.all([move.boundingBox(), more.boundingBox()]);
  expect(Math.abs((a?.y ?? 0) - (b?.y ?? 1))).toBeLessThan(4);

  await close.click();
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/item=/);
});
