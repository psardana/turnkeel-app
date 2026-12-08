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
