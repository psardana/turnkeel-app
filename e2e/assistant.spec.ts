import { startStubProvider, type StubProvider } from '../apps/server/src/testing/stub-provider.ts';
import { callFrom, uniqueKey } from './support/cards.ts';
import { expect, test } from './support/fixtures.ts';

/**
 * The assistant in the browser, in local mode,
 * against the stub provider: with nothing set up no control is drawn; the settings
 * page names where the text goes, tests the connection and turns it on; Catch me up on an
 * open card streams a suggestion that Add as status line saves with the draft mark.
 */

let stub: StubProvider;
test.beforeAll(async () => {
  stub = await startStubProvider();
});
test.afterAll(async () => {
  await stub.stop();
});

test('Catch me up: off until set up, then a suggestion saved as a status line with the draft mark', async ({
  page,
  enter,
}) => {
  await enter(page);
  const call = callFrom(page);
  const key = uniqueKey();
  await call('POST', '/workspaces/my-workspace/projects', {
    name: `Assist ${key}`,
    key,
    slug: key.toLowerCase(),
  });
  const made = (await call('POST', `/workspaces/my-workspace/projects/${key}/cards`, {
    title: 'Share sheet closes by itself',
  })) as { card: { id: string; key: string } };
  await call('POST', `/cards/${made.card.id}/status`, { text: 'Reproduced on iOS 18.' });

  // R60: with nothing set up, no control is drawn and nothing reached a model host.
  const cardUrl = `/w/my-workspace/board?project=${key}&card=${made.card.key}`;
  await page.goto(cardUrl);
  await expect(page.getByRole('heading', { name: 'Where it stands' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Catch me up' })).toHaveCount(0);
  expect(stub.connections()).toBe(0);

  // The settings page, from the workspace menu.
  await page.getByRole('button', { name: 'Workspace My workspace' }).click();
  await page.getByRole('menuitem', { name: 'Assistant' }).click();
  await expect(page.getByRole('heading', { name: 'Assistant', level: 1 })).toBeVisible();
  await expect(page.getByText('Off', { exact: true })).toBeVisible();
  await page.getByLabel('Preset').selectOption('ollama');
  await expect(page.getByLabel('Base URL')).toHaveValue('http://localhost:11434/v1');
  await expect(
    page.getByText(
      'The model server runs on the same machine as Turnkeel. Nothing leaves that machine.',
    ),
  ).toBeVisible();
  await page.getByLabel('Base URL').fill(stub.openAiUrl);
  await page.getByLabel('Model', { exact: true }).fill('stub-small');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('status')).toContainText(
    'The provider answered. It lists this model.',
  );
  await page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();

  // Catch me up on the open card. The box's label takes focus.
  await page.goto(cardUrl);
  const catchUp = page.getByRole('button', { name: 'Catch me up' });
  await catchUp.click();
  const box = page.locator('[data-suggestion]');
  await expect(box.getByRole('heading', { name: 'Suggestion', level: 3 })).toBeFocused();
  await expect(
    box.getByText('The card waits on Party A. Person A added the last line.'),
  ).toBeVisible();
  await expect(box.getByRole('status')).toHaveText('Suggestion ready');
  await expect(box).toContainText('Check it before you use it.');
  await expect(box).toContainText('Made on this machine.');
  await expect(box).toContainText('Person A is Owner.');
  // Discard closes the box and gives focus back to the control.
  await box.getByRole('button', { name: 'Discard' }).click();
  await expect(box).toHaveCount(0);
  await expect(catchUp).toBeFocused();

  // Asked again with the keyboard, and added as a status line: focus goes to the
  // status-line box.
  await page.keyboard.press('Enter');
  await expect(box.getByText('The card waits on Party A.', { exact: false })).toBeVisible();
  await box.getByRole('button', { name: 'Add as status line' }).click();
  await expect(box).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Add a status line' })).toBeFocused();
  const stands = page.getByRole('region', { name: 'Where it stands' });
  await expect(stands).toContainText('The card waits on Party A. Person A added the last line.');
  await expect(stands.getByText('Drafted by the assistant')).toBeVisible();
  // The card's History shows the two calls.
  await expect(page.getByRole('region', { name: 'History' })).toContainText(
    'Asked the assistant to catch up',
  );

  // What was sent went to the stub, and only there.
  expect(stub.generations()).toHaveLength(2);
});

test('the settings sections fit a phone: a select at the top, with the current section chosen', async ({
  page,
  enter,
}) => {
  await enter(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/w/my-workspace/settings/assistant');
  await expect(page.getByRole('heading', { name: 'Assistant', level: 1 })).toBeVisible();
  // On a phone the sections are a select.
  const select = page.getByLabel('Section');
  await expect(select.locator('option:checked')).toHaveText('Assistant');
  await select.selectOption({ label: 'Connectors' });
  await expect(page).toHaveURL(/\/settings\/connectors$/);
  // The page does not scroll sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
