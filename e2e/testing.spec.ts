import type { Page } from '@playwright/test';
import { startStubProvider, type StubProvider } from '../apps/server/src/testing/stub-provider.ts';
import { callFrom } from './support/cards.ts';
import { expect, fitsViewport, test } from './support/fixtures.ts';
import { buildBody, seedBuild } from './support/testing.ts';

/**
 * Testing in the browser, in local mode: a
 * build an agent posts through the API, ticks and Mark feature done, a note under the
 * save rule (with a conflict from a second tab and the network cut), the New labels for
 * the person and for the agent, the Steps line of Your turn, Summarise feedback against
 * the stub provider, and the layout at 390 px. The local owner tests: the project has no
 * Tester, so the build is to be tested by the agent's owner.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The phone layout is checked at 390 px in its own test here.');
});

/** Ship, whose count holds Testing's steps. */
const testingTab = (page: Page) =>
  page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: /^Ship/ });
const stepBlock = (page: Page, n: number) =>
  page
    .getByRole('listitem')
    .filter({ has: page.getByRole('textbox', { name: `Your note, step ${n}` }) });
const progress = (page: Page) => page.getByTestId('progress');
const newCounts = (page: Page) => page.getByTestId('new-counts');

test('an agent posts a build through the API; it shows in Testing with its run, and as a Steps line in Your turn', async ({
  page,
  enter,
}) => {
  await enter(page);
  await expect(page).toHaveURL(/\/turn$/);
  const seeded = await seedBuild(page);
  const key = seeded.project.key;

  // Your turn: one Steps line for the build, and the Testing count counts its steps.
  await page.goto(`/w/my-workspace/turn?project=${key}`);
  const line = page.getByRole('link', { name: /3 steps to test in build Share sheet build/ });
  await expect(line).toBeVisible();
  await expect(line).toContainText('0 of 3 done');
  await expect(line).toContainText('3 new for you');
  await expect(testingTab(page)).toHaveAccessibleName('Ship, 3 waiting on you');
  await expect(
    page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: /^Your turn/ }),
  ).toHaveAccessibleName('Your turn, 1 waiting on you');

  // Its pane is Testing for that build, on the first feature with a step to test.
  await line.click();
  await expect(page).toHaveURL(/item=steps%3Atf-46/);
  const pane = page.getByRole('region', { name: /Share sheet build/ });
  await expect(pane.getByRole('heading', { name: /Share sheet build/, level: 2 })).toBeFocused();
  await expect(pane.getByRole('heading', { name: 'Share a note', level: 3 })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Share a note', pressed: true })).toBeVisible();
  await pane.getByRole('link', { name: 'Open in Testing' }).click();

  // The Testing tab: the build, the header, the features in a rail and the steps.
  await expect(page).toHaveURL(new RegExp(`/ship/testing\\?project=${key}&build=tf-46`));
  await expect(page.getByRole('heading', { name: 'Testing', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build tf-46, choose another' })).toBeVisible();
  await expect(page.getByText('Try it on a slow network.')).toBeVisible();
  await expect(progress(page)).toHaveText('0 of 3 steps done, 0 of 2 features done');
  await expect(page.getByRole('button', { name: /^Share a note/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(
    page.getByText('Should happen: The sheet stays open until you choose where to send it.'),
  ).toBeVisible();
  // The agent's own run, with its screenshot from the upload.
  await expect(page.getByText('The sheet closed by itself on the simulator.')).toBeVisible();
  const shot = page.getByRole('img', { name: 'Screenshot 1 of step 1' });
  await expect(shot).toBeVisible();
  await expect
    .poll(() => shot.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
});

test('ticks and Mark feature done are per person, show at once and are kept; the steps then wait for feedback', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  await page.goto(`/w/my-workspace/ship/testing?project=${seeded.project.key}`);
  await expect(progress(page)).toHaveText('0 of 3 steps done, 0 of 2 features done');

  await page.getByRole('checkbox', { name: 'Step 1' }).click();
  await expect(page.getByRole('checkbox', { name: 'Step 1' })).toBeChecked();
  await expect(progress(page)).toHaveText('1 of 3 steps done, 0 of 2 features done');
  await expect(testingSection(page)).toHaveAccessibleName('Testing, 2 waiting on you');

  // Mark feature done ticks the rest of the feature for this person.
  const markFeature = page.getByRole('button', { name: 'Mark feature done' });
  await markFeature.click();
  await expect(markFeature).toHaveAttribute('aria-pressed', 'true');
  await expect(progress(page)).toHaveText('2 of 3 steps done, 1 of 2 features done');
  await page.reload();
  await expect(progress(page)).toHaveText('2 of 3 steps done, 1 of 2 features done');
  await expect(page.getByRole('checkbox', { name: 'Step 1' })).toBeChecked();

  // A refused tick is put back, with the server's sentence.
  await page.route('**/api/v1/steps/*/mark', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'conflict', message: 'This build is archived.' } }),
    }),
  );
  await page.getByRole('button', { name: /^Export as PDF/ }).click();
  await page.getByRole('checkbox', { name: 'Step 3' }).click();
  await expect(page.getByText('The tick was not saved. This build is archived.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Step 3' })).not.toBeChecked();
  await page.unroute('**/api/v1/steps/*/mark');
  await page.getByRole('checkbox', { name: 'Step 3' }).click();
  await expect(progress(page)).toHaveText('3 of 3 steps done, 2 of 2 features done');

  // Every step is done: the steps wait on the agent for feedback, under Waiting on others.
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  await expect(page.getByRole('heading', { name: 'Nothing needs you right now.' })).toBeVisible();
  const others = page.getByRole('region', { name: 'Waiting on others' });
  await expect(
    others.getByRole('link', { name: /Feedback to read on 3 steps in build Share sheet build/ }),
  ).toBeVisible();
  await expect(others).toContainText(seeded.agent.name);
});

test('a note follows the save rule: saved as you type, kept through a reload, both texts after a second tab saved, and kept while the network is cut', async ({
  page,
  context,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  const url = `/w/my-workspace/ship/testing?project=${seeded.project.key}`;
  await page.goto(url);

  // Saved as you type.
  const first = page.getByRole('textbox', { name: 'Your note, step 1' });
  await expect(first).toHaveAttribute('placeholder', 'What did you see? Saved as you type.');
  await first.fill('The sheet opened, then closed by itself.');
  await expect(stepBlock(page, 1).getByRole('status').first()).toContainText(/Saved \d\d:\d\d/);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your note, step 1' })).toHaveValue(
    'The sheet opened, then closed by itself.',
  );

  // A conflict from a second tab: this tab's save is held until the other tab has saved.
  const other = await context.newPage();
  await other.goto(url);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/steps/*/note', async (route) => {
    await held;
    await route.continue();
  });
  const mine = page.getByRole('textbox', { name: 'Your note, step 2' });
  await mine.fill('Sent, and the mail arrived.');
  await mine.blur();
  const theirs = other.getByRole('textbox', { name: 'Your note, step 2' });
  await theirs.fill('From the other tab: the mail never came.');
  await expect(stepBlock(other, 2).getByRole('status').first()).toContainText(/Saved \d\d:\d\d/);
  release();
  // A note is one person's: the other text came from another tab or device of theirs.
  const both = page.getByRole('group', { name: 'Your note as saved elsewhere' });
  await expect(both).toContainText('This note was changed in another tab or on another device.');
  await expect(both).toContainText('From the other tab: the mail never came.');
  await expect(both.getByRole('button', { name: 'Use the other' })).toBeVisible();
  await expect(mine).toHaveValue('Sent, and the mail arrived.');
  await page.unroute('**/api/v1/steps/*/note');
  await both.getByRole('button', { name: 'Keep this one' }).click();
  await expect(both).toHaveCount(0);
  await expect(stepBlock(page, 2).getByRole('status').first()).toContainText(/Saved \d\d:\d\d/);
  await other.close();

  // The network is cut: the text stays on the device and is tried again until it is saved.
  await context.setOffline(true);
  await mine.fill('Sent, and the mail arrived twice.');
  await expect(stepBlock(page, 2).getByRole('status').first()).toHaveText(
    'Not saved yet. It stays on this device and keeps trying.',
  );
  await context.setOffline(false);
  await expect(stepBlock(page, 2).getByRole('status').first()).toContainText(/Saved \d\d:\d\d/, {
    timeout: 45_000,
  });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your note, step 2' })).toHaveValue(
    'Sent, and the mail arrived twice.',
  );
});

test('New labels: a reply is New for the person until they open its feature; notes are New for the agent until it reads them or the poster marks the feedback read', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  const key = seeded.project.key;
  await page.goto(`/w/my-workspace/ship/testing?project=${key}`);
  // Open both features: nothing is New for the person any more.
  await page.getByRole('button', { name: /^Export as PDF/ }).click();
  await page.reload();
  await expect(newCounts(page)).toContainText('0 new for you');

  // An agent's reply under a step of the other feature: New in the rail and the header.
  await seeded.agentCall('POST', `/workspaces/my-workspace/projects/${key}/builds/tf-46/replies`, {
    feature: 'share',
    step: 'open',
    text: 'Fixed in the next build, I think.',
  });
  await expect(page.getByRole('button', { name: 'Share a note, 1 new' })).toBeVisible();
  await expect(newCounts(page)).toContainText('1 new for you');
  await page.getByRole('button', { name: 'Share a note, 1 new' }).click();
  const reply = stepBlock(page, 1)
    .getByRole('listitem')
    .filter({ hasText: 'Fixed in the next build' });
  await expect(reply.getByText('New', { exact: true })).toBeVisible();
  await expect(reply).toContainText(seeded.agent.name);
  // Opened, the feature is seen: after a reload the label is gone.
  await page.reload();
  await expect(page.getByText('Fixed in the next build, I think.')).toBeVisible();
  await expect(stepBlock(page, 1).getByText('New', { exact: true })).toHaveCount(0);
  await expect(newCounts(page)).toContainText('0 new for you');

  // The person's note is New for the agent, until the agent reads the feedback.
  await expect(newCounts(page)).toContainText('0 the agent has not read');
  await page.getByRole('textbox', { name: 'Your note, step 1' }).fill('Still closes on iOS 18.');
  await expect(newCounts(page)).toContainText('1 the agent has not read');
  await seeded.agentCall('POST', `/builds/${seeded.build.id}/feedback/read`, {});
  await expect(newCounts(page)).toContainText('0 the agent has not read');
  // Mark feedback read is only for the member who posted the build.
  await expect(page.getByRole('button', { name: 'Mark feedback read' })).toHaveCount(0);

  // A build the person posted: they read the feedback with Mark feedback read.
  await callFrom(page)('PUT', `/workspaces/my-workspace/projects/${key}/builds/own-1`, {
    ...buildBody(),
    build: { title: 'My own build', platform: 'web' },
  });
  await page.goto(`/w/my-workspace/ship/testing?project=${key}&build=own-1`);
  await page.getByRole('checkbox', { name: 'Step 1' }).click();
  await expect(newCounts(page)).toContainText('1 the agent has not read');
  await page.getByRole('button', { name: 'Mark feedback read' }).click();
  await expect(page.getByText('The feedback is marked read.')).toBeVisible();
  await expect(newCounts(page)).toContainText('0 the agent has not read');
});

let stub: StubProvider;
test.describe('Summarise feedback', () => {
  test.beforeAll(async () => {
    stub = await startStubProvider();
  });
  test.afterAll(async () => {
    await stub.stop();
  });

  test('with the assistant off there is no control; on, it summarises the build in a box with Copy and no Accept', async ({
    page,
    enter,
  }) => {
    await enter(page);
    const seeded = await seedBuild(page);
    const url = `/w/my-workspace/ship/testing?project=${seeded.project.key}`;
    await page.goto(url);
    await page.getByRole('textbox', { name: 'Your note, step 1' }).fill('Closes by itself.');
    await expect(stepBlock(page, 1).getByRole('status').first()).toContainText(/Saved/);
    // R60: off, no control and no request.
    await expect(page.getByRole('button', { name: 'Summarise feedback' })).toHaveCount(0);
    expect(stub.connections()).toBe(0);

    await callFrom(page)('PUT', '/workspaces/my-workspace/assistant/settings', {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: stub.openAiUrl,
      model: 'stub-small',
      on: true,
    });
    await page.reload();
    stub.next({ kind: 'answer', pieces: ['Share a note: ', 'Person A saw the sheet close.'] });
    await page.getByRole('button', { name: 'Summarise feedback' }).click();
    const box = page.locator('[data-suggestion]');
    await expect(box.getByRole('heading', { name: 'Suggestion', level: 3 })).toBeFocused();
    await expect(box.getByText('Share a note: Person A saw the sheet close.')).toBeVisible();
    await expect(box).toContainText('Check it before you use it.');
    await expect(box).toContainText('Person A is Owner.');
    await expect(box.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(box.getByRole('button', { name: /Add as|Accept|Save/ })).toHaveCount(0);
    // What the stub received is the build, with its note, and no name.
    const sent = JSON.stringify(stub.generations().at(-1)!.json);
    expect(sent).toContain('[build tf-46]');
    expect(sent).toContain('Closes by itself.');
    expect(sent).not.toContain(seeded.agent.name);
    // Discard gives the control back.
    await box.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByRole('button', { name: 'Summarise feedback' })).toBeFocused();
  });
});

test('at 390 px the features are a strip, the steps take the width, and the controls are 44 px high', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/w/my-workspace/ship/testing?project=${seeded.project.key}`);
  await expect(page.getByRole('heading', { name: 'Testing', level: 1 })).toBeVisible();
  const strip = page.getByRole('group', { name: 'Features' });
  await expect(strip.getByRole('button', { name: /Share a note/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await strip.getByRole('button', { name: /Export as PDF/ }).click();
  await expect(page.getByRole('heading', { name: 'Export as PDF', level: 2 })).toBeVisible();
  expect(await fitsViewport(page)).toBe(true);
  // A feature done shows its tick in the strip, as in the rail.
  await expect(strip.getByRole('button', { name: /Export as PDF/ })).not.toHaveAccessibleName(
    /Done/,
  );
  await page.getByRole('checkbox', { name: 'Step 3' }).click();
  await expect(strip.getByRole('button', { name: /Export as PDF/ })).toHaveAccessibleName(
    /Export as PDF.*Done/,
  );
  const note = page.getByRole('textbox', { name: 'Your note, step 3' });
  const box = await note.boundingBox();
  expect(box!.width).toBeGreaterThan(300);
  for (const control of [
    page.getByRole('checkbox', { name: 'Step 3' }).locator('xpath=ancestor::label'),
    page.getByRole('button', { name: 'Mark feature done' }),
    strip.getByRole('button', { name: /Share a note/ }),
  ]) {
    const size = await control.boundingBox();
    expect(size!.height).toBeGreaterThanOrEqual(44);
  }
});

test('a save answered 401 keeps the note on the device, says to sign in again, and saves once signed in', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  await page.goto(`/w/my-workspace/ship/testing?project=${seeded.project.key}`);
  // Signed out, as far as the save can tell.
  await page.route('**/api/v1/steps/*/note', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'unauthorized', message: 'Sign in first.' } }),
    }),
  );
  const note = page.getByRole('textbox', { name: 'Your note, step 1' });
  await note.fill('Written while signed out.');
  const status = stepBlock(page, 1).getByRole('status').first();
  await expect(status).toHaveText('Sign in again to save. Your text stays on this device.');
  await expect(status).not.toContainText('It will not try again');
  await expect(note).toHaveValue('Written while signed out.');
  // Signed in again: the next try saves it.
  await page.unroute('**/api/v1/steps/*/note');
  await expect(status).toContainText(/Saved \d\d:\d\d/, { timeout: 45_000 });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your note, step 1' })).toHaveValue(
    'Written while signed out.',
  );
});

/** A build whose first feature has a title far wider than a phone. */
const longTitle =
  'Share a note with a person who has never used the app before, from the share sheet of another app';
async function seedLongBuild(seeded: Awaited<ReturnType<typeof seedBuild>>) {
  const body = buildBody();
  await seeded.agentCall(
    'PUT',
    `/workspaces/my-workspace/projects/${seeded.project.key}/builds/tf-47`,
    {
      ...body,
      build: { ...body.build, title: 'Long titles build' },
      features: [{ ...body.features[0]!, key: 'long', title: longTitle }, body.features[1]!],
    },
  );
}

test('at 390 px nothing makes the page scroll sideways, with a long feature title, in Testing and in the pane of Your turn', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  await seedLongBuild(seeded);
  await page.setViewportSize({ width: 390, height: 844 });
  const sideways = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );

  await page.goto(`/w/my-workspace/ship/testing?project=${seeded.project.key}&build=tf-47`);
  const strip = page.getByRole('group', { name: 'Features' });
  await expect(strip.getByRole('button', { name: new RegExp(`^${longTitle}`) })).toBeVisible();
  await expect(strip.getByRole('button', { name: /^Export as PDF/ })).toContainText('1 new');
  expect(await sideways()).toBe(0);

  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  await page.getByRole('link', { name: /to test in build Long titles build/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: /Long titles build/, level: 2 })).toBeVisible();
  await expect(sheet.getByRole('group', { name: 'Features' })).toBeVisible();
  expect(await sideways()).toBe(0);
  expect(await sheet.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test('one row of a build is open at a time, the line keeps what was New until the pane closes, and the pane says whose turn it is now', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  const key = seeded.project.key;
  // A tick: that step waits on the agent for feedback, the other two on the person.
  await page.goto(`/w/my-workspace/ship/testing?project=${key}&build=tf-46&feature=export`);
  await page.getByRole('checkbox', { name: 'Step 3' }).click();
  await expect(progress(page)).toHaveText('1 of 3 steps done, 1 of 2 features done');

  await page.goto(`/w/my-workspace/turn?project=${key}`);
  const mine = page.getByRole('link', { name: /2 steps to test in build Share sheet build/ });
  const others = page
    .getByRole('region', { name: 'Waiting on others' })
    .getByRole('link', { name: /Feedback to read on \d+ steps? in build Share sheet build/ });
  await expect(mine).toBeVisible();
  await expect(others).toBeVisible();
  // Export was opened in Testing; Share is all New still.
  await expect(mine).toContainText('2 new for you');

  // The person's row is open, and only it.
  await mine.click();
  await expect(page).toHaveURL(/item=steps%3Atf-46%40/);
  await expect(mine).toHaveAttribute('aria-current', 'true');
  await expect(others).not.toHaveAttribute('aria-current', 'true');
  const pane = page.getByRole('region', { name: /Share sheet build/ });
  await expect(pane.getByRole('heading', { name: 'Share a note', level: 3 })).toBeVisible();
  // The pane marked Share seen, and the line keeps its count while the pane is open.
  await expect(pane.getByText('New', { exact: true }).first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(mine).toContainText('2 new for you');

  // The person ticks what was theirs; the pane says whose turn it is now.
  await pane.getByRole('button', { name: 'Mark feature done' }).click();
  await expect(pane.getByRole('status').filter({ hasText: 'Now with' })).toContainText(
    seeded.agent.name,
  );
  await expect(mine).toHaveCount(0);

  // The agent's row: open, and only it.
  await others.click();
  await expect(others).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[aria-current="true"][data-item]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Close' }).click();
});

test('the count of New on a line goes down once its pane is closed', async ({ page, enter }) => {
  await enter(page);
  const seeded = await seedBuild(page);
  await page.goto(`/w/my-workspace/turn?project=${seeded.project.key}`);
  const line = page.getByRole('link', { name: /3 steps to test in build Share sheet build/ });
  await expect(line).toContainText('3 new for you');
  await line.click();
  const pane = page.getByRole('region', { name: /Share sheet build/ });
  await expect(pane.getByRole('heading', { name: 'Share a note', level: 3 })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(line).toContainText('3 new for you');
  await page.keyboard.press('Escape');
  // Share is seen now: Export's one step is New still.
  await expect(line).toContainText('1 new for you');
});

test('an archived build opens by its key, read-only; a key no build has says so and opens no other build', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  const key = seeded.project.key;
  await callFrom(page)('PUT', `/workspaces/my-workspace/projects/${key}/builds/old-1`, {
    ...buildBody(),
    build: { title: 'An old build', platform: 'web' },
  });
  const old = (await callFrom(page)('GET', `/workspaces/my-workspace/projects/${key}/builds`)) as {
    items: { id: string; key: string }[];
  };
  const oldId = old.items.find((item) => item.key === 'old-1')!.id;
  await callFrom(page)('POST', `/builds/${oldId}/archive`, {});

  // The Testing tab: archived, with the tag, and nothing to tick or write.
  await page.goto(`/w/my-workspace/ship/testing?project=${key}&build=old-1`);
  await expect(page.getByText('An old build')).toBeVisible();
  await expect(page.getByText('Archived', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mark feature done' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More for build old-1' })).toHaveCount(0);

  // A key nobody has: the sentence, and not the newest build in its place.
  await page.goto(`/w/my-workspace/ship/testing?project=${key}&build=no-such-build`);
  await expect(page.getByText('There is nothing at this address.')).toBeVisible();
  await expect(page.getByText('Share sheet build')).toHaveCount(0);
  await expect(progress(page)).toHaveCount(0);

  // The pane of Your turn: the archived build opens the same way.
  await page.goto(`/w/my-workspace/turn?project=${key}&item=steps:old-1`);
  const pane = page.getByRole('region', { name: /An old build/ });
  await expect(pane.getByText('Archived', { exact: true })).toBeVisible();
  await expect(pane.getByRole('checkbox')).toHaveCount(0);
  await expect(pane.getByRole('link', { name: 'Open in Testing' })).toBeVisible();
  // Nothing at the address: no Open in Testing either.
  await page.goto(`/w/my-workspace/turn?project=${key}&item=steps:no-such-build`);
  await expect(page.getByText('There is nothing at this address.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open in Testing' })).toHaveCount(0);
});

test('focus goes back to More after the testers dialog and Cancel, and to the h1 of the build now shown after Archive', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedBuild(page);
  const key = seeded.project.key;
  await seeded.agentCall('PUT', `/workspaces/my-workspace/projects/${key}/builds/tf-45`, {
    ...buildBody(),
    build: { title: 'The build before', platform: 'ios' },
  });
  await page.goto(`/w/my-workspace/ship/testing?project=${key}&build=tf-46`);
  const more = page.getByRole('button', { name: 'More for build tf-46' });

  // The people could not be loaded: the sentence, and Retry.
  await page.route('**/api/v1/workspaces/my-workspace/people?project=*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'internal', message: 'Something failed.' } }),
    }),
  );
  await more.click();
  await page.getByRole('menuitem', { name: 'Testers…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toContainText(
    'The people who may test could not be loaded.',
  );
  await page.unroute('**/api/v1/workspaces/my-workspace/people?project=*');
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByRole('checkbox').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();

  await more.click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(more).toBeFocused();

  await more.click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByText('The build before')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Testing', level: 1 })).toBeFocused();
});
