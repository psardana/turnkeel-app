import type { Page } from '@playwright/test';
import { callFrom } from './support/cards.ts';
import { expect, fitsViewport, test } from './support/fixtures.ts';

/**
 * Launch in the browser, in local mode: gates
 * and a listing an agent synced through the API, Overview with its countdown and launch
 * check, Checklist with the state control, a gate only its check sets and a held change,
 * By hand with Done and its ten-second Undo, Listings with Copy, the count and the tick,
 * the Gate and Listing lines of Your turn with their panes, the Connectors screen, and
 * the layout at 390 px.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The phone layout is checked at 390 px in its own test here.');
});

/** Launch, a section of Ship, in Ship's bar of sections. */
const launchTab = (page: Page) =>
  page.getByRole('navigation', { name: 'Ship sections' }).getByRole('link', { name: /^Launch/ });
const views = (page: Page) => page.getByRole('navigation', { name: 'Launch views' });

test('Overview: the countdown, the gates passed by area, and the gates in cards by area', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedLaunch(page);
  await page.goto(`/w/my-workspace/ship/launch?project=${seeded.project.key}`);
  await expect(page.getByRole('heading', { name: 'Launch', level: 1 })).toBeVisible();
  await expect(views(page).getByRole('link', { name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('[data-countdown]')).toHaveText('12 days');
  await expect(page.locator('[data-launch-check]')).toHaveText('0 of 4 gates passed');
  await expect(page.locator('[data-area="App Store"]')).toContainText('0 of 3');
  await expect(page.locator('[data-area="Legal"]')).toContainText('0 of 1');
  await expect(page.getByText(/^app-store-connect [\w-]+: not connected yet$/)).toBeVisible();
  // The Launch count is the gate and the listing that wait on the viewer.
  await expect(launchTab(page)).toHaveAccessibleName('Launch, 2 waiting on you');

  // The cards, by area unless the URL says otherwise.
  const cards = page.getByRole('region', { name: 'Gates' });
  const appStore = cards.locator('[data-card="area:app store"]');
  await expect(appStore.getByRole('heading', { level: 2 })).toContainText('App Store');
  await expect(appStore.locator('[data-gate-line]')).toHaveCount(3);
  await expect(cards.locator('[data-card="area:legal"]')).toContainText('Privacy policy reviewed');
  // A card folds shut and opens again.
  const fold = appStore.getByRole('button', { name: /App Store/ });
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(appStore.locator('[data-gate-line]')).toHaveCount(0);
  await fold.click();
  await expect(appStore.locator('[data-gate-line]')).toHaveCount(3);

  // A gate opens in the pane, with Previous, Next and Close.
  await appStore.getByRole('link', { name: /Review status is Ready for distribution/ }).click();
  await expect(page).toHaveURL(/gate=asc-review/);
  const pane = page.getByRole('region', { name: 'Review status is Ready for distribution' });
  await expect(
    pane.getByRole('heading', { name: 'Review status is Ready for distribution', level: 2 }),
  ).toBeFocused();
  await expect(pane.getByRole('group', { name: 'State' })).toHaveCount(0);
  await expect(pane).toContainText('Only its connector check sets the state of this gate.');
  await expect(pane).toContainText('app-store-connect is not connected yet');
  await expect(page.getByText('3 of 4')).toBeVisible();
  await pane.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/gate=privacy/);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page).not.toHaveURL(/gate=/);
  // By keyboard: a line is a link, and Enter opens it.
  await page.locator('[data-gate-line="upload"]').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/gate=upload/);
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/gate=/);
});

test('Overview: the filters, Group by and Needs you now, kept in the URL, and Confirm in the line', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedLaunch(page);
  const { key } = seeded.project;
  const call = callFrom(page);
  // An overdue gate and a passed one, which wait on the Owner.
  await seeded.agentCall('POST', `/workspaces/my-workspace/projects/${key}/gates/sync`, {
    files: [
      ...gateFiles(seeded.agent.name, 'agent'),
      {
        path: '.turnkeel/gates/product.md',
        text: `---
area: Product
waitsOn: @owner
---

## Terms of use are live
- id: terms
- pass: human
- due: ${dayFromToday(-2)}

## Support address answers
- id: support
- pass: human
`,
      },
    ],
  });
  await call('POST', `/workspaces/my-workspace/projects/${key}/gates/support/state`, {
    state: 'passed',
  });

  await page.goto(`/w/my-workspace/ship/launch?project=${key}`);
  await expect(page.locator('[data-launch-check]')).toHaveText('1 of 6 gates passed');
  const needs = page.locator('[data-needs-now]');
  await expect(needs).toContainText('1 held change to confirm');
  await expect(needs).toContainText('1 gate overdue');
  await expect(needs.getByRole('link', { name: 'Chrome Web Store: 3 rows left' })).toBeVisible();

  const chips = page.getByRole('group', { name: 'Show' });
  await expect(chips.getByRole('button', { name: 'Open (5)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(chips.getByRole('button', { name: 'Waiting on me (2)' })).toBeVisible();
  await expect(chips.getByRole('button', { name: 'Waiting on others (3)' })).toBeVisible();
  await expect(chips.getByRole('button', { name: 'Passed (1)' })).toBeVisible();

  // Under Open, a card's passed gates are folded behind "N passed · show".
  const product = page.locator('[data-card="area:product"]');
  await expect(product).toContainText('1 open · 1 overdue');
  await expect(product.locator('[data-gate-line]')).toHaveCount(1);
  await product.getByRole('button', { name: '1 passed · show' }).click();
  await expect(product.locator('[data-gate-line="support"]')).toBeVisible();
  await expect(product.locator('[data-gate-line="terms"]')).toContainText('Overdue, due');

  // Waiting on me: what waits on the viewer, and a held change they may confirm.
  await chips.getByRole('button', { name: 'Waiting on me (2)' }).click();
  await expect(page).toHaveURL(/show=mine/);
  await expect(page.locator('[data-gate-line]')).toHaveCount(2);
  await expect(page.locator('[data-gate-line="screens"]')).toBeVisible();
  await expect(page.locator('[data-gate-line="terms"]')).toBeVisible();
  await chips.getByRole('button', { name: 'Waiting on others (3)' }).click();
  await expect(page).toHaveURL(/show=others/);
  await expect(page.locator('[data-gate-line]')).toHaveCount(3);
  await chips.getByRole('button', { name: 'Passed (1)' }).click();
  await expect(page.locator('[data-gate-line]')).toHaveCount(1);
  await expect(page.locator('[data-gate-line="support"]')).toBeVisible();
  await chips.getByRole('button', { name: 'Open (5)' }).click();
  await expect(page).not.toHaveURL(/show=/);

  // Group by due date, then by who a gate waits on, parties first.
  const groupBy = page.getByLabel('Group by');
  await groupBy.selectOption('due');
  await expect(page).toHaveURL(/group=due/);
  const cards = page.getByRole('region', { name: 'Gates' }).locator('[data-card]');
  await expect(cards.first()).toHaveAttribute('data-card', 'due:overdue');
  await expect(cards.first()).toContainText('Terms of use are live');
  await expect(cards.nth(1)).toHaveAttribute('data-card', 'due:week');
  await groupBy.selectOption('holder');
  await expect(page).toHaveURL(/group=holder/);
  await expect(cards.first().getByRole('heading', { level: 2 })).toContainText('Apple');
  await expect(cards.nth(1).getByRole('heading', { level: 2 })).toContainText('Counsel');
  await expect(cards.nth(2).getByRole('heading', { level: 2 })).toContainText('You');

  // Needs you now: Show only these keeps the held change and the overdue gate, in the URL.
  await needs.getByRole('button', { name: 'Show only these' }).click();
  await expect(page).toHaveURL(/show=now/);
  await page.reload();
  await expect(page.getByLabel('Group by')).toHaveValue('holder');
  await expect(page.getByText('Showing only what needs you now.')).toBeVisible();
  await expect(page.locator('[data-gate-line]')).toHaveCount(2);
  // Confirm in the line applies the held change, and the box follows.
  await page.getByRole('button', { name: 'Confirm the change to Screenshots uploaded' }).click();
  await expect(
    page.getByText('Confirmed. The change from the repository is applied.'),
  ).toBeVisible();
  await expect(needs).not.toContainText('held change');
  await expect(page.locator('[data-gate-line]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Show all open gates' }).click();
  await expect(page).not.toHaveURL(/show=/);
  await expect(page).toHaveURL(/group=holder/);
  const gates = (await call('GET', `/workspaces/my-workspace/projects/${key}/gates`)) as {
    items: { key: string; heldChange: unknown }[];
  };
  expect(gates.items.find((one) => one.key === 'screens')?.heldChange).toBeNull();

  // The listing line opens Store listings.
  await needs.getByRole('link', { name: 'Chrome Web Store: 3 rows left' }).click();
  await expect(page).toHaveURL(/\/ship\/listings\?/);
  await expect(page).toHaveURL(/listing=chrome-web-store/);

  // At 375 px the summary and the cards stack and nothing scrolls the page sideways.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/w/my-workspace/ship/launch?project=${key}&group=due`);
  await expect(page.locator('[data-needs-now]')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await fitsViewport(page)).toBe(true);
});

test('Checklist: the state control sets Passed, a held change is confirmed, evidence is added', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedLaunch(page);
  await page.goto(`/w/my-workspace/ship/launch?project=${seeded.project.key}&view=checklist`);
  // The Owner may also make or edit a gate here, which waits for the repository.
  await expect(
    page
      .getByText(
        'To change this gate, edit it here or in its file. The change follows once turnkeel sync runs.',
      )
      .first(),
  ).toBeVisible();
  const line = page.locator('[data-gate-line="screens"]');
  await expect(line).toContainText('A change from the repository waits to be confirmed');
  await line.click();
  const pane = page.getByRole('region', { name: 'Screenshots uploaded for every locale' });
  await expect(pane.getByRole('region', { name: 'Change waiting to be confirmed' })).toContainText(
    "After this change, an agent's check passes it.",
  );
  await expect(pane.locator('p.whitespace-pre-wrap').first()).toHaveText(
    'All five sizes.\nEnglish and German.',
  );

  // Passed, and the line follows.
  const state = pane.getByRole('group', { name: 'State' });
  await state.getByRole('button', { name: 'Passed' }).click();
  await expect(state.getByRole('button', { name: 'Passed' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(line).toContainText('Passed');
  const gate = async () =>
    (
      (await callFrom(page)(
        'GET',
        `/workspaces/my-workspace/projects/${seeded.project.key}/gates`,
      )) as {
        items: {
          key: string;
          state: string;
          pass: string;
          heldChange: unknown;
          evidence: unknown[];
        }[];
      }
    ).items.find((one) => one.key === 'screens');
  expect((await gate())?.state).toBe('passed');

  // Evidence, with no result: it sets no state.
  await pane.getByRole('textbox', { name: 'New evidence' }).fill('Uploaded all five sizes.');
  await pane.getByRole('button', { name: 'Add evidence' }).click();
  await expect(pane.getByText('Uploaded all five sizes.')).toBeVisible();
  expect((await gate())?.state).toBe('passed');

  // Confirm applies the held change.
  await pane.getByRole('button', { name: 'Confirm' }).click();
  await expect(pane.getByRole('region', { name: 'Change waiting to be confirmed' })).toHaveCount(0);
  expect(await gate()).toMatchObject({ pass: 'agent', heldChange: null });
  // A gate only its check sets has no state buttons.
  await page.locator('[data-gate-line="asc-review"]').click();
  await expect(
    page
      .getByRole('region', { name: 'Review status is Ready for distribution' })
      .getByRole('button', { name: 'Passed' }),
  ).toHaveCount(0);
  await expect(page.locator('[data-gate-line="asc-review"]')).toContainText(
    'app-store-connect is not connected yet',
  );
});

test('By hand: the three groups, an empty one with its head row, Done and the ten-second Undo, and the listing line', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedLaunch(page);
  await page.goto(`/w/my-workspace/ship/launch?project=${seeded.project.key}&view=byhand`);
  const now = page.getByRole('region', { name: 'Do now' });
  const date = page.getByRole('region', { name: 'On a date' });
  await expect(now).toContainText('Fill in the privacy form by hand');
  await expect(now).toContainText('Chrome Web Store: 3 left');
  await expect(date).toContainText('Screenshots uploaded for every locale');
  // A listing line has no Done.
  await expect(
    now.locator('[data-byhand="chrome-web-store"]').getByRole('button', { name: /^Done/ }),
  ).toHaveCount(0);

  // Done on the gate: it leaves, the toast offers Undo, and Undo puts it back as it was.
  await date.getByRole('button', { name: 'Done: Screenshots uploaded for every locale' }).click();
  // The group stays, with its head row and a line saying it is empty.
  await expect(date).toContainText('Nothing here.');
  await expect(date.locator('[data-byhand="screens"]')).toHaveCount(0);
  const toast = page.getByRole('listitem').filter({ hasText: 'Done: Screenshots uploaded' });
  await expect(toast).toBeVisible();
  const call = callFrom(page);
  const screens = async () =>
    (
      (await call('GET', `/workspaces/my-workspace/projects/${seeded.project.key}/gates`)) as {
        items: { key: string; state: string }[];
      }
    ).items.find((one) => one.key === 'screens')?.state;
  expect(await screens()).toBe('passed');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('region', { name: 'On a date' })).toContainText(
    'Screenshots uploaded for every locale',
  );
  expect(await screens()).toBe('open');

  // Done on the card moves it to Done; Undo moves it back to its column.
  await now.getByRole('button', { name: 'Done: Fill in the privacy form by hand' }).click();
  const cardToast = page.getByRole('listitem').filter({ hasText: 'Done: Fill in the privacy' });
  await expect(cardToast).toBeVisible();
  const column = async () =>
    ((await call('GET', `/cards/${seeded.card.id}`)) as { card: { column: string } }).card.column;
  expect(await column()).toBe('done');
  await cardToast.getByRole('button', { name: 'Undo' }).click();
  await expect(now).toContainText('Fill in the privacy form by hand');
  expect(await column()).toBe('todo');

  // The toast offers Undo for ten seconds, then goes.
  await now.getByRole('button', { name: 'Done: Fill in the privacy form by hand' }).click();
  const late = page.getByRole('listitem').filter({ hasText: 'Done: Fill in the privacy' });
  await expect(late).toBeVisible();
  await page.waitForTimeout(8_000);
  await expect(late).toBeVisible();
  await expect(late).toHaveCount(0, { timeout: 6_000 });

  // The listing line opens the listing in Listings.
  await now.getByRole('button', { name: 'Chrome Web Store: 3 left' }).click();
  await expect(page).toHaveURL(/\/ship\/listings\?/);
  await expect(page).toHaveURL(/listing=chrome-web-store/);
});

test('Listings: Copy, the count against the limit, and the tick', async ({
  page,
  context,
  enter,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await enter(page);
  const seeded = await seedLaunch(page);
  await page.goto(`/w/my-workspace/ship/listings?project=${seeded.project.key}`);
  await expect(
    page.getByText(
      'Turnkeel uploads and submits nothing to the stores. Copy each text into the store.',
    ),
  ).toBeVisible();
  const name = page.locator('[data-row="name"]');
  await expect(name).toContainText('37 / 20');
  await expect(name).toContainText('17 over');
  await name.getByRole('button', { name: 'Copy Name' }).click();
  await expect(name.getByRole('button', { name: 'Copy Name' })).toContainText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'Harbor Clipper for Teams and Families',
  );
  const summary = page.locator('[data-row="summary"]');
  await expect(summary).toContainText('29 / 132');
  await expect(summary).toContainText('Store listing tab, Summary');
  await expect(summary).toContainText('The store cuts the summary off');
  await expect(summary.getByRole('link', { name: 'https://example.com/devconsole' })).toBeVisible();
  const agree = page.locator('[data-row="agree"]');
  await expect(agree).toContainText('Press Accept on the agreement page');
  await expect(agree.getByRole('button', { name: /Copy/ })).toHaveCount(0);

  // Tick a row, then untick it; the count of rows left follows.
  const tick = agree.getByRole('checkbox', { name: 'Accept the developer agreement done' });
  await tick.click();
  await expect(tick).toBeChecked();
  await expect(page.getByText('2 of 3 left')).toBeVisible();
  await tick.click();
  await expect(tick).not.toBeChecked();
  await expect(page.getByText('3 of 3 left')).toBeVisible();
});

test('Your turn: Gate and Listing lines with their panes', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seedLaunch(page);
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  const gateLine = page.locator('[data-item="gate:screens"]');
  await expect(gateLine).toContainText('Screenshots uploaded for every locale');
  await expect(gateLine).toContainText('A change from the repository waits to be confirmed');
  await expect(gateLine).toContainText('App Store');
  const listingLine = page.locator('[data-item="listing:chrome-web-store"]');
  await expect(listingLine).toContainText('Chrome Web Store: 3 left');
  await expect(listingLine).toContainText('Chrome Web Store');

  await gateLine.click();
  const pane = page.getByRole('region', { name: 'Screenshots uploaded for every locale' });
  await expect(pane.getByRole('button', { name: 'Confirm' })).toBeVisible();
  await expect(pane.getByRole('link', { name: 'Open in Launch' })).toBeVisible();
  await listingLine.click();
  const listingPane = page.getByRole('region', { name: 'Chrome Web Store' });
  await expect(listingPane.locator('[data-row="name"]')).toContainText('17 over');
  await listingPane.getByRole('link', { name: 'Open in Store listings' }).click();
  await expect(page).toHaveURL(/\/ship\/listings\?/);
});

test('Connectors: Add an install, its secrets never shown, Edit, Disable and Remove', async ({
  page,
  enter,
}) => {
  await enter(page);
  await seedLaunch(page);
  await page.goto('/w/my-workspace/settings/connectors');
  await expect(page.getByRole('heading', { name: 'Connectors', level: 1 })).toBeVisible();
  // Every project's manual install is listed, with no Remove.
  const manual = page.locator('[data-install="manual"]').first();
  await expect(manual).toContainText(/Made with the (workspace|project)/);
  await expect(manual.getByRole('button', { name: 'Remove' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Add' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a connector' });
  await dialog.getByLabel('Connector').selectOption('app-store-connect');
  await dialog.getByLabel('Name').fill('main');
  await dialog.getByRole('textbox', { name: /App/ }).first().fill('1234567890');
  const secrets = dialog.getByRole('group', { name: 'Secrets' });
  const fields = secrets.locator('input, textarea');
  const count = await fields.count();
  for (let index = 0; index < count; index += 1) {
    await fields.nth(index).fill(`made-up-secret-${index}`);
  }
  await dialog.getByRole('button', { name: 'Install' }).click();
  await expect(dialog).toHaveCount(0);
  const install = page.locator('[data-install="main"]');
  await expect(install).toContainText('App Store Connect');
  await expect(install).toContainText(
    'Tested only against recorded answers; not yet run against a live account.',
  );
  // No secret is ever on the page.
  expect(await page.content()).not.toContain('made-up-secret-');

  await install.getByRole('button', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit main' });
  await expect(edit).toContainText('A value is saved.');
  for (const field of await edit
    .getByRole('group', { name: 'Secrets' })
    .locator('input, textarea')
    .all()) {
    await expect(field).toHaveValue('');
  }
  await edit.getByLabel('Schedule').selectOption('daily');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(install).toContainText('Every day');

  await install.getByRole('button', { name: 'Disable' }).click();
  await expect(install).toContainText('Disabled');
  await install.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(install).toHaveCount(0);
});

test('Launch at 390 px: the views scroll sideways, a gate opens as its own page, nothing scrolls the page sideways', async ({
  page,
  enter,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page);
  const seeded = await seedLaunch(page);
  // Store listings is a section of Ship of its own.
  for (const [view, heading] of [
    ['launch?', 'Launch'],
    ['launch?view=checklist&', 'Launch'],
    ['launch?view=byhand&', 'Launch'],
    ['listings?', 'Store listings'],
  ] as const) {
    await page.goto(`/w/my-workspace/ship/${view}project=${seeded.project.key}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await page.waitForTimeout(300);
    expect(await fitsViewport(page), view).toBe(true);
  }
  await page.goto(`/w/my-workspace/ship/launch?project=${seeded.project.key}&view=checklist`);
  await page.locator('[data-gate-line="screens"]').click();
  await expect(
    page.getByRole('heading', { name: 'Screenshots uploaded for every locale', level: 2 }),
  ).toBeVisible();
  await expect(page.locator('[data-gate-line]')).toHaveCount(0);
  expect(await fitsViewport(page)).toBe(true);
  await page.getByRole('button', { name: 'Launch' }).click();
  await expect(page.locator('[data-gate-line="screens"]')).toBeVisible();
});
