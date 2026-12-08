import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildBody } from './support/testing.ts';
import { linkFromMail } from './support/mail.ts';
import { composeIsUp, startSignInServer, type TestServer } from './support/servers.ts';

/**
 * The Tester role in the browser, on a server with
 * sign-in, against the Postgres and the mail catcher of docker compose. The Owner invites
 * a Tester to one project from the Members page; the Tester signs in by magic link from
 * the invitation and sees only Testing: their own notes and marks, no other tab, no
 * member list, no event log, and the one 404 at any other address.
 *
 * Start the services first: `docker compose up -d --wait postgres mail`. Without them
 * this test is skipped, and says so. In CI it fails instead.
 */
let server: TestServer;

test.beforeAll(async () => {
  const up = await composeIsUp();
  if (process.env.CI) {
    expect(up, 'In CI the Postgres and the mail catcher of docker compose must be running.').toBe(
      true,
    );
  }
  test.skip(!up, 'The Postgres and the mail catcher of docker compose are not running.');
  test.setTimeout(300_000);
  server = await startSignInServer();
});

test.afterAll(async () => {
  await server?.stop();
});

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The Tester is checked at desktop width here.');
});

const run = Math.random().toString(36).slice(2, 8);
const ownerEmail = `olive-${run}@example.com`;
const testerEmail = `tess-${run}@example.com`;

async function signInByMail(page: Page, email: string, known: Set<string>) {
  await page.getByRole('button', { name: 'Send a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your mail' })).toBeVisible();
  await page.goto(await linkFromMail(email, 'Your sign-in link for Turnkeel', known));
}

/** Calls the API with the page's session, as the page itself would. */
async function call(page: Page, method: string, path: string, body?: unknown) {
  const origin = new URL(page.url()).origin;
  const response = await page.request.fetch(`${origin}/api/v1${path}`, {
    method,
    headers: { origin, accept: 'application/json' },
    ...(body === undefined ? {} : { data: body }),
  });
  if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()}`);
  return (await response.json()) as unknown;
}

test('a Tester invited to one project signs in by magic link and sees only Testing, with their own notes and marks', async ({
  browser,
}) => {
  const known = new Set<string>();
  // --- The Owner: first sign-in, the workspace and a project ---------------------------
  const ownerContext = await browser.newContext({ baseURL: server.url });
  const owner = await ownerContext.newPage();
  await owner.goto('/');
  await owner.getByLabel('Email address').fill(ownerEmail);
  await signInByMail(owner, ownerEmail, known);
  await owner.getByLabel('Your name').fill('Olive Owner');
  await owner.getByLabel('Name', { exact: true }).fill('Tide Works');
  await owner.getByRole('button', { name: 'Create workspace' }).click();
  await expect(owner).toHaveURL(/\/w\/tide-works\/turn$/);
  await call(owner, 'POST', '/workspaces/tide-works/projects', {
    name: 'Tide tables',
    key: 'TIDE',
    slug: 'tide',
    kind: 'app',
  });
  await call(owner, 'POST', '/workspaces/tide-works/projects', {
    name: 'Other app',
    key: 'OTH',
    slug: 'oth',
    kind: 'web',
  });

  // --- The invitation, from the Members page, for one project ----------------------------
  await owner.goto('/w/tide-works/settings/members');
  await owner.getByRole('button', { name: 'Invite' }).click();
  const dialog = owner.getByRole('dialog');
  await dialog.getByLabel('Email address').fill(testerEmail);
  await dialog.getByLabel('Access to').selectOption({ label: 'Only the project Tide tables' });
  await dialog.getByLabel('Role').selectOption('tester');
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(owner.getByText(`Invitation sent to ${testerEmail}.`)).toBeVisible();

  // --- The Tester, in a browser of their own --------------------------------------------
  const testerContext = await browser.newContext({ baseURL: server.url });
  const tester = await testerContext.newPage();
  await tester.goto(await linkFromMail(testerEmail, 'invited you to'));
  await expect(
    tester.getByText(
      'Olive Owner invited you to the project Tide tables in the workspace Tide Works as Tester.',
    ),
  ).toBeVisible();
  await signInByMail(tester, testerEmail, known);
  await expect(tester).toHaveURL(/\/invitations\/accept\?token=/);
  await tester.getByLabel('Your name').fill('Tess Tester');
  await tester.getByRole('button', { name: 'Accept the invitation' }).click();

  // A Tester lands on Testing of the project they test.
  await expect(tester).toHaveURL(/\/w\/tide-works\/ship\/testing\?project=TIDE$/);
  await expect(tester.getByRole('heading', { name: 'Testing', level: 1 })).toBeVisible();
  await expect(tester.getByRole('heading', { name: 'No builds yet' })).toBeVisible();

  // The Owner posts a build: the project's Tester is asked to test it.
  await call(owner, 'PUT', '/workspaces/tide-works/projects/TIDE/builds/tf-7', buildBody());
  await expect(tester.getByText('Share sheet build')).toBeVisible();

  // The shell holds Ship alone, with Testing's count; no Your turn, no Board, no bar below.
  const bar = tester.getByRole('navigation', { name: 'Project' });
  await expect(bar.getByRole('link')).toHaveCount(1);
  await expect(bar.getByRole('link')).toHaveAccessibleName('Ship, 3 waiting on you');
  await tester.getByRole('button', { name: 'Workspace Tide Works' }).click();
  for (const name of ['Activity', 'Reference', 'Members', 'Projects', 'Settings']) {
    await expect(tester.getByRole('menuitem', { name })).toHaveCount(0);
  }
  await tester.keyboard.press('Escape');
  await tester.getByRole('button', { name: /^Switch project/ }).click();
  await expect(tester.getByRole('menuitem', { name: /Tide tables/ })).toBeVisible();
  await expect(tester.getByRole('menuitem', { name: /Other app/ })).toHaveCount(0);
  await expect(tester.getByRole('menuitem', { name: 'Manage projects' })).toHaveCount(0);
  await tester.keyboard.press('Escape');

  // Their own notes and marks. The poster is drawn by kind, with no name.
  await expect(tester.getByText('Posted by')).toContainText('Person');
  await expect(tester.getByText('Olive Owner')).toHaveCount(0);
  await expect(tester.getByText(/the agent has not read/)).toHaveCount(0);
  await tester.getByRole('checkbox', { name: 'Step 1' }).click();
  await tester.getByRole('textbox', { name: 'Your note, step 2' }).fill('The mail never came.');
  await expect(tester.getByText(/Saved \d\d:\d\d/)).toBeVisible();
  await expect(bar.getByRole('link')).toHaveAccessibleName('Ship, 1 waiting on you');

  // The Owner reads the Tester's note and tick, and writes one of their own.
  await owner.goto('/w/tide-works/ship/testing?project=TIDE');
  await expect(owner.getByText('The mail never came.')).toBeVisible();
  await expect(owner.getByText('Ticked by Tess Tester')).toBeVisible();
  await owner.getByRole('textbox', { name: 'Your note, step 2' }).fill('The owner’s own note.');
  await expect(owner.getByText(/Saved \d\d:\d\d/)).toBeVisible();
  // R4: the Tester never reads another person's note.
  await tester.reload();
  await expect(tester.getByText('The mail never came.')).toHaveCount(0);
  await expect(tester.getByRole('textbox', { name: 'Your note, step 2' })).toHaveValue(
    'The mail never came.',
  );
  await expect(tester.getByText('The owner’s own note.')).toHaveCount(0);

  // A scenario the Owner adds in Testing reaches the Tester at once; a
  // Tester has no Add a scenario, and who added it reaches them by kind alone.
  await expect(tester.getByRole('button', { name: '+ Add a scenario' })).toHaveCount(0);
  await owner.getByRole('button', { name: '+ Add a scenario' }).click();
  const scenario = owner.locator('[data-scenario-editor]');
  await scenario.getByLabel('Name').fill('Notes with no title');
  await scenario
    .getByRole('textbox', { name: 'Step 1, do this' })
    .fill('Make a note with a body and no title');
  await scenario.getByRole('textbox', { name: 'Step 1, expect this' }).fill('It saves.');
  await scenario.getByRole('button', { name: 'Post the scenario' }).click();
  await expect(owner.getByText('Posted. The testers of this build see it now.')).toBeVisible();
  await tester.reload();
  await tester.getByRole('button', { name: /Notes with no title/ }).click();
  await expect(tester.getByText('Make a note with a body and no title')).toBeVisible();
  await expect(tester.locator('[data-scenario-by]')).toContainText('Person');
  await expect(tester.locator('[data-scenario-by]')).not.toContainText('Olive Owner');
  await expect(tester.getByRole('button', { name: /^Change / })).toHaveCount(0);
  await tester.getByRole('checkbox', { name: 'Step 4' }).click();
  await owner.reload();
  await owner.getByRole('button', { name: /Notes with no title/ }).click();
  await expect(owner.getByText('Ticked by Tess Tester')).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Change Notes with no title' })).toHaveCount(0);

  // Any other address is the one 404; Your turn sends them to Testing.
  for (const path of [
    '/w/tide-works/board?project=TIDE',
    '/w/tide-works/agents',
    '/w/tide-works/settings/sessions',
    '/w/tide-works/ship/launch?project=TIDE',
    '/w/tide-works/activity',
    '/w/tide-works/settings/members',
    '/w/tide-works/settings/projects',
  ]) {
    await tester.goto(path);
    await expect(
      tester.getByRole('heading', { name: 'There is nothing at this address' }),
      path,
    ).toBeVisible();
  }
  await tester.goto('/w/tide-works/turn?project=TIDE&item=steps:tf-7');
  await expect(tester).toHaveURL(/\/w\/tide-works\/ship\/testing\?project=TIDE&build=tf-7$/);
  await expect(tester.getByRole('heading', { name: 'Testing', level: 1 })).toBeVisible();

  // Pictures of the Tester's view, at 1280 and 390 px, in light and dark, for looking at
  // the layout.
  const folder = path.join(import.meta.dirname, 'screenshots');
  mkdirSync(folder, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    for (const [project, width] of [
      ['desktop', 1280],
      ['phone', 390],
    ] as const) {
      await tester.evaluate(
        (choice) => window.localStorage.setItem('turnkeel.theme', choice),
        theme,
      );
      await tester.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      await tester.goto('/w/tide-works/ship/testing?project=TIDE&build=tf-7');
      await expect(tester.getByRole('heading', { name: 'Testing', level: 1 })).toBeVisible();
      await tester.evaluate(() => document.fonts.ready);
      await tester.screenshot({
        path: path.join(folder, `${project}-${theme}-testing-tester.png`),
        fullPage: true,
      });
    }
  }

  await ownerContext.close();
  await testerContext.close();
});
