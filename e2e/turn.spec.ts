import { expect, fitsViewport, test } from './support/fixtures.ts';
import { callFrom, readCard, seed, uniqueKey } from './support/cards.ts';

/**
 * Your turn: the lines that wait on the viewer with the counts of the
 * navigation, Waiting on others grouped by holder, the reading pane with its URL,
 * Previous and Next, and a line that leaves when its card is handed on.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The phone layout has its own tests (cards-phone.spec.ts).');
});

test('Your turn lists what waits on the viewer, with the counts of the navigation and Waiting on others', async ({
  page,
  enter,
}) => {
  await enter(page);
  // The workspace opens on Your turn.
  await expect(page).toHaveURL(/\/w\/my-workspace\/turn$/);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  await expect(page.getByRole('heading', { name: 'Your turn', level: 1 })).toBeVisible();

  // Three lines, newest first; the counts of the bar come from the same answer.
  const lines = page.getByRole('list', { name: 'Your turn' }).getByRole('listitem');
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(0)).toContainText(cards.doing!.title);
  await expect(lines.nth(1)).toContainText(cards.second!.title);
  await expect(lines.nth(2)).toContainText(cards.first!.title);
  await expect(lines.nth(0)).toContainText('Retries now wait longer between tries.');
  await expect(lines.nth(0)).toContainText('From');
  await expect(page.getByText('3 lines wait on you')).toBeVisible();
  const bar = page.getByRole('navigation', { name: 'Project' });
  await expect(bar.getByRole('link', { name: 'Your turn, 3 waiting on you' })).toBeVisible();
  await expect(bar.getByRole('link', { name: 'Board, 3 waiting on you' })).toBeVisible();

  // Waiting on others, grouped by holder, in their fixed order.
  const others = page.getByRole('region', { name: 'Waiting on others' });
  const groups = others.getByRole('list');
  await expect(groups).toHaveCount(5);
  await expect(groups.nth(0)).toHaveAccessibleName('Blocked until you act, 1 line');
  await expect(groups.nth(0)).toContainText(cards.blocked!.title);
  await expect(groups.nth(0)).toContainText(`Blocked by ${cards.first!.key}`);
  await expect(groups.nth(1)).toHaveAccessibleName(`${seeded.agent.name}, 1 line`);
  await expect(groups.nth(2)).toHaveAccessibleName('Store review, 1 line');
  await expect(groups.nth(3)).toHaveAccessibleName('Until 15 Jan 2099, 1 line');
  await expect(groups.nth(4)).toHaveAccessibleName('Unassigned, 1 line');

  // The filter by kind is in the URL and does not change the count of the bar.
  await page.getByRole('button', { name: /^Filter by kind/ }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Card' }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/kind=card/);
  await expect(page.getByText('3 of 3 lines')).toBeVisible();
  await expect(bar.getByRole('link', { name: 'Your turn, 3 waiting on you' })).toBeVisible();
});

test('a line opens in the pane, with its URL, the place, Previous and Next, and whose turn it is now', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  await expect(page.getByText('Choose a line to open it here.')).toBeVisible();

  await page.getByRole('link', { name: new RegExp(cards.second!.title) }).click();
  await expect(page).toHaveURL(new RegExp(`item=card%3A${cards.second!.key}`));
  const pane = page.getByRole('region', { name: cards.second!.title });
  await expect(pane).toBeVisible();
  await expect(pane.getByText('2 of 3 in your turn')).toBeVisible();
  // Focus goes to the item's title in the pane.
  await expect(pane.getByRole('heading', { name: cards.second!.title, level: 2 })).toBeFocused();
  // The pane is the card's own view, with its own actions.
  await expect(pane.getByRole('button', { name: 'Copy text' })).toBeVisible();
  await expect(pane.getByRole('textbox', { name: 'Title' })).toHaveValue(cards.second!.title);
  await expect(page.getByRole('link', { name: new RegExp(cards.second!.title) })).toHaveAttribute(
    'aria-current',
    'true',
  );

  await pane.getByRole('button', { name: 'Next line' }).click();
  await expect(page.getByRole('region', { name: cards.first!.title })).toBeVisible();
  await expect(page.getByText('3 of 3 in your turn', { exact: true })).toBeVisible();
  // The move is read out politely.
  await expect(page.getByRole('status').filter({ hasText: 'Card, ' })).toContainText(
    '3 of 3 in your turn',
  );
  await expect(page.getByRole('button', { name: 'Next line' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );

  // A link with the line chosen opens the pane at once (it can be shared).
  await page.reload();
  await expect(page.getByRole('region', { name: cards.first!.title })).toBeVisible();

  // Handed to the agent: the line leaves, the count goes down, the pane stays and says whose turn it is.
  await callFrom(page)('POST', `/cards/${cards.first!.id}/move`, {
    owner: { kind: 'agent', id: seeded.agent.id },
  });
  await expect(page.getByRole('list', { name: 'Your turn' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('2 lines wait on you')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Now with' })).toContainText(
    seeded.agent.name,
  );
  await expect(page.getByRole('region', { name: cards.first!.title })).toBeVisible();

  // Close gives the list back; Back reopens and closes.
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page).not.toHaveURL(/item=/);
  // Focus goes back to the line that was open.
  await expect(page.locator(`[data-item="card:${cards.first!.key}"]`)).toBeFocused();
  await expect(page.getByText('Choose a line to open it here.')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/item=/);

  // A line of Waiting on others opens in the pane too.
  await page
    .getByRole('region', { name: 'Waiting on others' })
    .getByRole('link', { name: new RegExp(cards.unassigned!.title) })
    .click();
  await expect(page.getByRole('region', { name: cards.unassigned!.title })).toBeVisible();
  await expect(page.getByText(/^Waiting on\s*Unassigned/)).toBeVisible();
  expect((await readCard(page, cards.unassigned!.id)).card.owner).toBeNull();
});

test('a link to a card that is not there says so, and an empty project says what makes a line appear', async ({
  page,
  enter,
}) => {
  await enter(page);
  const key = uniqueKey();
  await callFrom(page)('POST', '/workspaces/my-workspace/projects', {
    name: `Empty ${key}`,
    key,
    slug: key.toLowerCase(),
  });
  await page.goto(`/w/my-workspace/turn?project=${key}&item=card:${key}-99`);
  await expect(page.getByText('There is nothing at this address.')).toBeVisible();
  await expect(page.getByText('Nothing needs you right now.')).toBeVisible();
  await expect(
    page.getByText(
      'Nothing here yet. Add a card on the Board, or give an agent a token in Settings, Agents and tokens.',
    ),
  ).toBeVisible();
});

test('a status line of one long word scrolls nothing sideways, on Your turn and on the Board', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const call = callFrom(page);
  const me = (await call('GET', '/me')) as { user: { id: string } };
  const made = (await call(
    'POST',
    `/workspaces/my-workspace/projects/${seeded.project.key}/cards`,
    { title: 'A card with a long word', owner: { kind: 'user', id: me.user.id } },
  )) as { card: { id: string } };
  await call('POST', `/cards/${made.card.id}/status`, { text: 'x'.repeat(300) });
  for (const width of [390, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of ['turn', 'board']) {
      await page.goto(`/w/my-workspace/${view}?project=${seeded.project.key}`);
      await expect(page.getByText('A card with a long word').first()).toBeVisible();
      expect(await fitsViewport(page), `${view} at ${width} px`).toBe(true);
    }
    // The list column of Your turn does not scroll sideways either.
    await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
    const line = page.locator('[data-item]').filter({ hasText: 'A card with a long word' });
    const fits = await line.evaluate((element) => element.scrollWidth <= element.clientWidth);
    expect(fits, `the line at ${width} px`).toBe(true);
  }
});

test('the browser’s Back closes the pane and gives the focus back to the line that was open', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const { cards } = seeded;
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  await page.getByRole('link', { name: new RegExp(cards.second!.title) }).click();
  await expect(page.getByRole('region', { name: cards.second!.title })).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/item=/);
  await expect(page.locator(`[data-item="card:${cards.second!.key}"]`)).toBeFocused();
});

test('a line with no status line says so, and a row behind your own turn is named so in the pane', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seed(page);
  const call = callFrom(page);
  const me = (await call('GET', '/me')) as { user: { id: string } };
  await call('POST', `/workspaces/my-workspace/projects/${seeded.project.key}/cards`, {
    title: 'A card nobody wrote on',
    owner: { kind: 'user', id: me.user.id },
  });
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  const line = page
    .getByRole('list', { name: 'Your turn' })
    .getByRole('listitem')
    .filter({ hasText: 'A card nobody wrote on' });
  await expect(line).toContainText('No status line yet');
  await expect(line).not.toContainText('To do');

  await page
    .getByRole('region', { name: 'Waiting on others' })
    .getByRole('link', { name: new RegExp(seeded.cards.blocked!.title) })
    .click();
  const pane = page.getByRole('region', { name: seeded.cards.blocked!.title });
  await expect(pane.getByText('Blocked until you act', { exact: true })).toBeVisible();
  await expect(pane.getByText(/^Waiting on/)).toHaveCount(0);
});

test('Waiting on others keeps a readable title beside a blocked tag', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seed(page);
  const blocked = seeded.cards.blocked!;
  await callFrom(page)('PATCH', `/cards/${blocked.id}`, {
    rev: 1,
    title: 'Publish the store page once the description and the pictures are ready',
  });
  for (const width of [1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
    const row = page.locator(`[data-item="card:${blocked.key}"]`);
    await expect(row).toContainText('Blocked by');
    const shape = await row.evaluate((element) => {
      const title = element.querySelector<HTMLElement>('span[title]')!;
      return {
        title: title.getBoundingClientRect().width,
        fits: element.scrollWidth <= element.clientWidth,
      };
    });
    expect(shape.fits, `${width} px`).toBe(true);
    expect(shape.title, `${width} px`).toBeGreaterThanOrEqual(120);
  }
});
