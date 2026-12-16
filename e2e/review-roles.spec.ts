import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { linkFromMail } from './support/mail.ts';
import { seedReview } from './support/review.ts';
import type { Call } from './support/seed.ts';
import { composeIsUp, startSignInServer, type TestServer } from './support/servers.ts';

/**
 * Who may do what in Review, seen from the page (a control the
 * role may not use is not drawn), on a server with sign-in against the Postgres and the
 * mail catcher of docker compose. The Owner invites a Member, a Reviewer and a Viewer to
 * the workspace; each signs in by magic link. A Reviewer decides assets, writes notes and
 * approves posts, and has no Mark posted, no Edit and no New post; a Member writes posts
 * and marks them posted, and has no Approve and no decision; a Viewer has no control that
 * writes.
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
  test.skip(isMobile, 'The roles are checked at desktop width here.');
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

const run = Math.random().toString(36).slice(2, 8);
const known = new Set<string>();

async function signInByMail(page: Page, email: string) {
  await page.getByRole('button', { name: 'Send a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your mail' })).toBeVisible();
  await page.goto(await linkFromMail(email, 'Your sign-in link for Turnkeel', known));
}

/** Calls the API with the page's session, as the page itself would. */
function callFrom(page: Page): Call {
  return async (method, path, body) => {
    const origin = new URL(page.url()).origin;
    const response = await page.request.fetch(`${origin}/api/v1${path}`, {
      method,
      headers: { origin, accept: 'application/json' },
      ...(body === undefined ? {} : { data: body }),
    });
    if (!response.ok()) {
      throw new Error(`${method} ${path} answered ${response.status()}: ${await response.text()}`);
    }
    const text = await response.text();
    return text === '' ? null : (JSON.parse(text) as unknown);
  };
}

function bearer(page: Page, token: string): Call {
  return async (method, path, body) => {
    const origin = new URL(page.url()).origin;
    const response = await page.request.fetch(`${origin}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      ...(body === undefined ? {} : { data: body }),
    });
    if (!response.ok()) {
      throw new Error(`${method} ${path} answered ${response.status()}: ${await response.text()}`);
    }
    const text = await response.text();
    return text === '' ? null : (JSON.parse(text) as unknown);
  };
}

/** A person invited to the workspace with a role, signed in in a browser of their own. */
async function invited(browser: Browser, owner: Page, role: string, name: string): Promise<Page> {
  const email = `${role}-${run}@example.com`;
  await callFrom(owner)('POST', '/workspaces/notes-works/invitations', { email, role });
  const context = await browser.newContext({ baseURL: server.url });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(await linkFromMail(email, 'invited you to', known));
  await signInByMail(page, email);
  await expect(page).toHaveURL(/\/invitations\/accept\?token=/);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Accept the invitation' }).click();
  await expect(page).toHaveURL(/\/w\/notes-works\//);
  return page;
}

test('R17 from the page: a Reviewer approves and has no Mark posted, a Member has no Approve, a Viewer no control that writes', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const ownerContext = await browser.newContext({ baseURL: server.url });
  contexts.push(ownerContext);
  const owner = await ownerContext.newPage();
  const ownerEmail = `owner-${run}@example.com`;
  await owner.goto('/');
  await owner.getByLabel('Email address').fill(ownerEmail);
  await signInByMail(owner, ownerEmail);
  await owner.getByLabel('Your name').fill('Olive Owner');
  await owner.getByLabel('Name', { exact: true }).fill('Notes Works');
  await owner.getByRole('button', { name: 'Create workspace' }).click();
  await expect(owner).toHaveURL(/\/w\/notes-works\/turn$/);
  const seeded = await seedReview(
    {
      call: callFrom(owner),
      agent: (token) => bearer(owner, token),
      put: async (url, headers, bytes) => {
        const response = await owner.request.fetch(new URL(url, server.url).toString(), {
          method: 'PUT',
          headers,
          data: bytes,
        });
        if (!response.ok()) throw new Error(`The upload answered ${response.status()}.`);
      },
    },
    'KROL',
    'notes-works',
    // This server has no TURNKEEL_SECRETS_KEY, so no connector with a secret is installed.
    false,
  );
  const { key } = seeded.project;
  const { pdf, poll } = seeded.posts;
  const assetsAt = `/w/notes-works/marketing/assets?project=${key}&filter=all&asset=${seeded.assets.needsOk.key}`;
  const postsAt = `/w/notes-works/marketing/posts?project=${key}`;

  // --- A Reviewer: decides, notes and approves; no Mark posted, no Edit, no New post -------
  const reviewer = await invited(browser, owner, 'reviewer', 'Sam Reviewer');
  await reviewer.goto(assetsAt);
  const pane = reviewer.locator(`article[data-asset="${seeded.assets.needsOk.key}"]`);
  await expect(pane.getByRole('button', { name: 'Approve' })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Needs changes' })).toBeVisible();
  await expect(pane.getByRole('textbox', { name: /^Your note on/ })).toBeVisible();
  await expect(pane.getByRole('button', { name: /^More for/ })).toHaveCount(0);
  await reviewer.goto(postsAt);
  const reviewerPdf = reviewer.locator(`[data-post="${pdf.id}"]`);
  await expect(reviewerPdf.getByRole('button', { name: `Approve: ${pdf.title}` })).toBeVisible();
  await expect(reviewerPdf.getByRole('button', { name: /^Edit/ })).toHaveCount(0);
  await expect(reviewerPdf.getByRole('button', { name: /^Skip/ })).toHaveCount(0);
  const reviewerPoll = reviewer.locator(`[data-post="${poll.id}"]`);
  await expect(
    reviewerPoll.getByRole('button', { name: `Undo approval: ${poll.title}` }),
  ).toBeVisible();
  await expect(reviewerPoll.getByRole('button', { name: /^Mark posted/ })).toHaveCount(0);
  await expect(reviewer.getByRole('button', { name: 'New post' })).toHaveCount(0);
  // The Reviewer's approval is the page's ordinary write.
  await reviewerPdf.getByRole('button', { name: `Approve: ${pdf.title}` }).click();
  await expect(reviewerPdf).toContainText('Approved');

  // --- A Member: writes posts and marks them posted; no Approve, no decision ---------------
  const member = await invited(browser, owner, 'member', 'Alex Member');
  await member.goto(assetsAt);
  const memberPane = member.locator(`article[data-asset="${seeded.assets.needsOk.key}"]`);
  await expect(memberPane.getByRole('heading', { level: 2 })).toBeVisible();
  await expect(memberPane.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(memberPane.getByRole('button', { name: 'Needs changes' })).toHaveCount(0);
  await expect(memberPane.getByRole('textbox')).toHaveCount(0);
  await expect(memberPane.getByRole('button', { name: /^More for/ })).toBeVisible();
  await member.goto(postsAt);
  await expect(member.getByRole('button', { name: 'New post' })).toBeVisible();
  const memberThread = member.locator(`[data-post="${seeded.posts.thread.id}"]`);
  await expect(memberThread.getByRole('button', { name: /^Submit/ })).toBeVisible();
  const memberPdf = member.locator(`[data-post="${pdf.id}"]`);
  await expect(memberPdf.getByRole('button', { name: /^Undo approval/ })).toHaveCount(0);
  await expect(memberPdf.getByRole('button', { name: `Mark posted: ${pdf.title}` })).toBeVisible();
  await expect(member.getByRole('button', { name: /^Approve/ })).toHaveCount(0);

  // --- A Viewer: reads everything, and no control that writes is drawn ---------------------
  const viewer = await invited(browser, owner, 'viewer', 'Vic Viewer');
  await viewer.goto(assetsAt);
  const viewerPane = viewer.locator(`article[data-asset="${seeded.assets.needsOk.key}"]`);
  await expect(viewerPane.getByRole('heading', { level: 2 })).toBeVisible();
  await expect(
    viewerPane.getByRole('button', { name: /Approve|Needs changes|More for/ }),
  ).toHaveCount(0);
  await expect(viewerPane.getByRole('textbox')).toHaveCount(0);
  await viewer.goto(postsAt);
  await expect(viewer.locator(`[data-post="${pdf.id}"]`)).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'New post' })).toHaveCount(0);
  for (const name of [
    /^Approve/,
    /^Submit/,
    /^Edit/,
    /^Skip/,
    /^Mark posted/,
    /^Undo approval/,
    /^Bring back/,
  ]) {
    await expect(viewer.getByRole('button', { name })).toHaveCount(0);
  }
  // Copy text writes nothing, so a Viewer has it on a post to post by hand.
  await expect(
    viewer
      .locator(`[data-post="${pdf.id}"]`)
      .getByRole('button', { name: `Copy text: ${pdf.title}` }),
  ).toBeVisible();
});
