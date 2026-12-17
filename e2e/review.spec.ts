import type { Page } from '@playwright/test';
import { callFrom } from './support/cards.ts';
import { expect, fitsViewport, test } from './support/fixtures.ts';
import { shortDate } from './support/planning-board.ts';
import { dateFromNow, daysFromNow, seedReviewFrom } from './support/review.ts';

/**
 * Review in the browser, in local mode: assets an
 * agent proposed and the local owner decided on through the API, and posts. The Review
 * tab and its count; the filters, New since your last visit and Mark all seen; Approve and
 * Needs changes pressed again to clear; a variant the agent changed after an approval and
 * Show differences in Compare languages; the note box; Archive; the Posts view with New
 * post, Submit, Approve, Edit of an approved post, Skip and Bring back, and Mark posted;
 * By hand's post row with Done and Undo; Asset and Post lines in Your turn; a post on the
 * Calendar; and 390 px. What each role may do is in review-roles.spec.ts.
 */

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The phone layout is checked at 390 px in its own test here.');
});

/** Marketing, which holds what was Review: its assets and its posts. */
const reviewTab = (page: Page) =>
  page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: /^Marketing/ });
const line = (page: Page, key: string) => page.locator(`[data-asset-line="${key}"]`);
const toast = (page: Page, text: string | RegExp) =>
  page.getByRole('listitem').filter({ hasText: text });

test('the Review tab with its count, the filters, New since your last visit and Mark all seen', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { key } = seeded.project;
  await page.goto(`/w/my-workspace/marketing/assets?project=${key}`);
  await expect(page.getByRole('heading', { name: 'Assets', level: 1 })).toBeVisible();
  // The tab counts the Asset and Post lines that wait on the viewer.
  const turn = (await callFrom(page)(
    'GET',
    `/workspaces/my-workspace/turn?project=${key}&list=mine&kind=asset,post`,
  )) as {
    counts: { tabs: { review: number } };
    lines: { kind: string }[];
  };
  expect(turn.lines.filter((one) => one.kind === 'asset')).toHaveLength(4);
  await expect(reviewTab(page)).toHaveAccessibleName(
    `Marketing, ${turn.counts.tabs.review} waiting on you`,
  );
  await expect(page.locator('[data-counts]')).toHaveText(
    /4\s*open\s*2\s*approved\s*0\s*needs changes/,
  );
  await expect(page.getByText('Nothing here is posted or uploaded.')).toBeVisible();

  // Needs your OK is the default: the approved screenshots are not in it.
  await expect(page.getByLabel('Show')).toHaveValue('needs_ok');
  for (const asset of ['needsOk', 'redone', 'graphic', 'text'] as const) {
    await expect(line(page, seeded.assets[asset].key)).toBeVisible();
  }
  // The proposer's name comes last, so a name cut short leaves no space before a comma.
  await expect(line(page, seeded.assets.needsOk.key)).toContainText(`Proposed ${today()} by`);
  await expect(line(page, seeded.assets.needsOk.key)).not.toContainText(' ,');
  await expect(line(page, seeded.assets.approved.key)).toHaveCount(0);
  await expect(line(page, seeded.assets.changed.key)).toHaveCount(0);
  await page.getByLabel('Show').selectOption('approved');
  await expect(line(page, seeded.assets.approved.key)).toBeVisible();
  await expect(line(page, seeded.assets.changed.key)).toBeVisible();
  await expect(line(page, seeded.assets.needsOk.key)).toHaveCount(0);
  await expect(page).toHaveURL(/filter=approved/);
  await page.getByLabel('Show').selectOption('all');
  await expect(page.locator('[data-asset-line]')).toHaveCount(6);
  await expect(page.getByRole('heading', { name: 'App Store screenshots' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Google Play' })).toBeVisible();

  // Never visited: everything is new. Mark all seen moves the visit; nothing is new then.
  await page.getByLabel('Show').selectOption('new');
  await expect(page.locator('[data-asset-line]')).toHaveCount(6);
  await page.getByRole('button', { name: 'Mark all seen' }).click();
  await expect(page.getByRole('heading', { name: 'No asset matches this filter' })).toBeVisible();
  // The agent changes the German screenshot: it is new since the visit.
  // The page shows it from the stream, without a reload: a reload leaves the view, and
  // leaving moves the visit again.
  await seeded.changeGerman();
  await expect(page.locator('[data-asset-line]')).toHaveCount(1);
  await expect(line(page, seeded.assets.changed.key)).toBeVisible();

  // The locale switch keeps German alone.
  await page.goto(
    `/w/my-workspace/marketing/assets?project=${key}&asset=${seeded.assets.needsOk.key}`,
  );
  await page.getByRole('button', { name: /^Languages, now/ }).click();
  await page.getByRole('menuitemcheckbox', { name: 'English' }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/locales=de/);
  await expect(page.locator('article figure[data-locale]')).toHaveCount(1);
  await expect(page.locator('article figure[data-locale="de"]')).toBeVisible();
});

test('deciding: Approve and Needs changes, each cleared by a second press, the note box, and Archive', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { key } = seeded.project;
  const { needsOk, graphic } = seeded.assets;
  await page.goto(
    `/w/my-workspace/marketing/assets?project=${key}&filter=all&asset=${needsOk.key}`,
  );
  const pane = page.locator(`article[data-asset="${needsOk.key}"]`);
  await expect(pane.getByRole('heading', { name: needsOk.title, level: 2 })).toBeVisible();
  await expect(pane.getByText('The German headline is one word longer')).toBeVisible();
  // The figures, side by side, each with its language.
  await expect(pane.locator('figure[data-locale="en"] img')).toHaveAttribute(
    'alt',
    `${needsOk.title}, English`,
  );
  await expect(pane.locator('figure[data-locale="de"] img')).toHaveAttribute(
    'alt',
    `${needsOk.title}, German`,
  );

  const approve = pane.getByRole('button', { name: 'Approve' });
  const changes = pane.getByRole('button', { name: 'Needs changes' });
  await approve.click();
  await expect(approve).toHaveAttribute('aria-pressed', 'true');
  await expect(pane.getByText(`Approved by you, ${today()}`)).toBeVisible();
  await expect(line(page, needsOk.key)).toContainText('Approved');
  await approve.click();
  await expect(approve).toHaveAttribute('aria-pressed', 'false');
  await expect(pane.getByText(/Approved by you/)).toHaveCount(0);
  await changes.click();
  await expect(changes).toHaveAttribute('aria-pressed', 'true');
  await expect(pane.getByText(`You asked for changes, ${today()}`)).toBeVisible();
  await changes.click();
  await expect(changes).toHaveAttribute('aria-pressed', 'false');

  // The note box saves as it is typed, and keeps the note.
  const note = pane.getByRole('textbox', { name: `Your note on ${needsOk.title}` });
  await note.fill('The German headline wraps on the small phone.');
  await expect(pane.getByText(/^Saved \d\d:\d\d$/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: `Your note on ${needsOk.title}` })).toHaveValue(
    'The German headline wraps on the small phone.',
  );

  // Archive asks first, then the asset leaves Review.
  await page.goto(
    `/w/my-workspace/marketing/assets?project=${key}&filter=all&asset=${graphic.key}`,
  );
  await page.getByRole('button', { name: `More for ${graphic.title}` }).click();
  await page.getByRole('menuitem', { name: 'Archive…' }).click();
  const confirm = page.getByRole('alertdialog', { name: `Archive ${graphic.title}?` });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Archive' }).click();
  await expect(toast(page, `Archived ${graphic.title}.`)).toBeVisible();
  await expect(line(page, graphic.key)).toHaveCount(0);
});

test('a variant changed after the approval: "Changed since you approved", and Show differences in Compare languages', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { changed, redone } = seeded.assets;
  await seeded.changeGerman();
  await page.goto(
    `/w/my-workspace/marketing/assets?project=${seeded.project.key}&asset=${changed.key}`,
  );
  await expect(line(page, changed.key)).toContainText('Changed since you approved');
  await expect(line(page, redone.key)).toContainText('Redone since your note');
  const pane = page.locator(`article[data-asset="${changed.key}"]`);
  await expect(pane.getByText('Changed since you approved')).toBeVisible();
  // The approval no longer counts: Approve is not pressed.
  await expect(pane.getByRole('button', { name: 'Approve' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  const open = pane.getByRole('button', { name: 'Compare languages' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: `Compare the languages of ${changed.title}` });
  await expect(dialog).toBeVisible();
  const toggle = dialog.getByRole('switch', { name: 'Show differences' });
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByText('Same as you approved')).toBeVisible();
  await expect(dialog.getByText(`Changed ${today()}, after you approved`)).toBeVisible();
  await expect(dialog.locator('figure[data-locale="de"]')).toHaveAttribute('data-diff', 'changed');
  await expect(dialog.locator('figure[data-locale="en"]')).toHaveAttribute('data-diff', 'same');
  // Escape closes it, and focus is back on the button that opened it.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test('posts: New post, Submit, Approve, Edit of an approved post clears its approval, Skip and Bring back, Mark posted', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { key } = seeded.project;
  await page.goto(`/w/my-workspace/marketing/posts?project=${key}`);
  await expect(
    page.getByText(
      'This project has no outbound webhook. An approved post waits for someone to post it by hand, then mark it posted.',
    ),
  ).toBeVisible();
  // The queue by day: the thread is planned, so it says Projected and its note.
  const thread = page.locator(`[data-post="${seeded.posts.thread.id}"]`);
  await expect(thread.locator('[data-date-line]')).toHaveText(
    `${shortDate(dateFromNow(20), new Date().toISOString().slice(0, 10))}Projectedon launch day`,
  );
  await expect(thread.getByText('Part 3 of 3')).toBeVisible();

  // New post, as a draft.
  await page.getByRole('button', { name: 'New post' }).click();
  const form = page.getByRole('dialog', { name: 'New post' });
  await form.getByLabel('Title').fill('Notes sync between devices');
  await form.getByLabel('Channel', { exact: true }).fill('Bluesky');
  await form.getByLabel('Text', { exact: true }).fill('Your notes now follow you to every device.');
  await form.getByRole('button', { name: 'Add post' }).click();
  await expect(toast(page, 'Added the post.')).toBeVisible();
  const created = page.locator('[data-post]').filter({ hasText: 'Notes sync between devices' });
  await expect(created).toContainText('Draft');
  await expect(created).toContainText('No date yet');

  // Submit, then Approve: nothing is sent by this click.
  await created
    .getByRole('button', { name: 'Submit for approval: Notes sync between devices' })
    .click();
  await expect(created).toContainText('Needs your approval');
  await created.getByRole('button', { name: 'Approve: Notes sync between devices' }).click();
  await expect(created).toContainText('Approved');
  await expect(created.getByText('Post it by hand, then mark it posted.')).toBeVisible();

  // Edit of an approved post: the form says what saving does, and the post needs an OK again.
  await created.getByRole('button', { name: 'Edit: Notes sync between devices' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Notes sync between devices' });
  await expect(
    edit.getByText(
      'This post is approved. Saving a change to what is sent clears the approval, and it needs approval again.',
    ),
  ).toBeVisible();
  await edit
    .getByLabel('Text', { exact: true })
    .fill('Your notes follow you to every device you own.');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(toast(page, 'Saved the post.')).toBeVisible();
  await expect(created).toContainText('Needs your approval');
  await expect(created).toContainText('Your notes follow you to every device you own.');

  // Skip and Bring back.
  await created.getByRole('button', { name: 'Skip: Notes sync between devices' }).click();
  await expect(created).toContainText('Skipped');
  await created.getByRole('button', { name: 'Bring back: Notes sync between devices' }).click();
  await expect(created).toContainText('Needs your approval');

  // Mark posted on an approved post of a project with no outbound webhook.
  const poll = page.locator(`[data-post="${seeded.posts.poll.id}"]`);
  await expect(poll.getByText('Markdown')).toBeVisible();
  await poll.getByRole('button', { name: `Mark posted: ${seeded.posts.poll.title}` }).click();
  await expect(poll).toContainText('Posted');
  // A posted post has no move left; only its tracked link's Copy and Add link for its
  // link on the network.
  await expect(poll.getByRole('button')).toHaveCount(2);
  await expect(poll.locator('[data-tracked-link]').getByRole('button')).toHaveCount(1);
  await expect(poll.locator('[data-posted-link]').getByRole('button')).toHaveText('Add link');
  // Its link on the network, added after it was posted, names the post on X.
  await poll.getByRole('button', { name: 'Add link' }).click();
  await poll
    .getByLabel('Link on the network')
    .fill('https://x.com/notes/status/1858000000000000001');
  await poll.getByRole('button', { name: 'Save link' }).click();
  await expect(
    poll.getByRole('link', { name: 'https://x.com/notes/status/1858000000000000001' }),
  ).toBeVisible();
  await expect(poll.getByText(/^A connection to this network matches/)).toBeVisible();

  // In the project with the outbound webhook, the post says when the webhook gets it.
  await page.goto(`/w/my-workspace/marketing/posts?project=${seeded.webhookProject.key}`);
  await expect(
    page.getByText(
      'When an approved post is due, Turnkeel hands it to your scheduler through the outbound webhook. Nothing is sent without a person’s approval.',
    ),
  ).toBeVisible();
  await expect(page.locator('[data-send-line]')).toHaveText(
    /^Once approved, the outbound webhook gets it at /,
  );
});

test('By hand: a post to post by hand, Done is Mark posted, and the ten-second Undo puts it back', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { byHand } = seeded.posts;
  await page.goto(`/w/my-workspace/ship/launch?project=${seeded.project.key}&view=byhand`);
  const date = page.getByRole('region', { name: /On a date/ });
  const row = date.locator(`[data-byhand="${byHand.id}"]`);
  await expect(row).toContainText('Post');
  await expect(row.getByRole('link', { name: byHand.title })).toBeVisible();
  await expect(row).toContainText('Projected');
  await row.getByRole('button', { name: `Done: ${byHand.title}` }).click();
  await expect(row).toHaveCount(0);
  const done = toast(page, `Done: ${byHand.title}`);
  await expect(done).toBeVisible();
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(toast(page, 'Put back as it was.')).toBeVisible();
  await expect(date.locator(`[data-byhand="${byHand.id}"]`)).toBeVisible();
  // The title opens the post in Review.
  await date.getByRole('link', { name: byHand.title }).click();
  await expect(page).toHaveURL(new RegExp(`/marketing/posts\\?.*post=${byHand.id}`));
  await expect(page.locator(`[data-post="${byHand.id}"]`)).toContainText('Approved');
});

test('Your turn: Asset and Post lines, with the asset and the post in the pane, and a post on the Calendar', async ({
  page,
  enter,
}) => {
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { key } = seeded.project;
  await seeded.changeGerman();
  await page.goto(`/w/my-workspace/turn?project=${key}&kind=asset,post`);
  const changedLine = page.locator(`[data-item="asset:${seeded.assets.changed.key}"]`);
  await expect(changedLine).toContainText('Asset');
  await expect(changedLine).toContainText('Changed since you approved');
  const postLine = page.locator(`[data-item="post:${seeded.posts.pdf.id}"]`);
  await expect(postLine).toContainText('Post');
  await expect(postLine).toContainText('X ·');
  await expect(postLine).toContainText('Waits for approval');

  await changedLine.click();
  const pane = page.getByRole('region', { name: seeded.assets.changed.title });
  await expect(
    pane.getByRole('heading', { name: seeded.assets.changed.title, level: 2 }),
  ).toBeFocused();
  await expect(pane.getByRole('link', { name: 'Open in Marketing' })).toBeVisible();
  // Deciding in the pane: the line leaves, the pane stays and says whose turn it is now.
  await pane.getByRole('button', { name: 'Approve' }).click();
  await expect(changedLine).toHaveCount(0);
  await expect(pane.getByRole('status').filter({ hasText: "Nobody's turn now." })).toBeVisible();

  await postLine.click();
  const postPane = page.getByRole('region', { name: seeded.posts.pdf.title });
  await expect(
    postPane.getByRole('button', { name: `Approve: ${seeded.posts.pdf.title}` }),
  ).toBeVisible();
  await postPane.getByRole('link', { name: 'Open in Marketing' }).click();
  await expect(page).toHaveURL(
    new RegExp(`/marketing/posts\\?project=${key}&post=${seeded.posts.pdf.id}`),
  );

  // The Calendar puts the post on its day, with the mark of whoever holds its turn.
  const day = new Date(daysFromNow(2));
  const month = day.toISOString().slice(0, 7);
  await page.goto(`/w/my-workspace/board/calendar?project=${key}&month=${month}`);
  const entry = page.getByRole('link', { name: new RegExp(seeded.posts.pdf.title) });
  await expect(entry).toBeVisible();
  await expect(entry).toContainText('Anyone who may approve posts');
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`/marketing/posts\\?.*post=${seeded.posts.pdf.id}`));
});

test('at 390 px Marketing is behind More, and its views do not scroll sideways', async ({
  page,
  enter,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page);
  const seeded = await seedReviewFrom(page);
  const { key } = seeded.project;
  await page.goto(`/w/my-workspace/turn?project=${key}`);
  const bar = page.getByRole('navigation', { name: 'Main' });
  await expect(bar.getByRole('link', { name: /^Marketing/ })).toHaveCount(0);
  await bar.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('link', { name: /^Marketing/ }).click();
  await expect(page.getByRole('heading', { name: 'Assets', level: 1 })).toBeVisible();
  expect(await fitsViewport(page)).toBe(true);
  await line(page, seeded.assets.needsOk.key).click();
  await expect(page.getByRole('heading', { name: seeded.assets.needsOk.title })).toBeVisible();
  // The asset opens as its own page, with a way back.
  await expect(page.getByRole('button', { name: 'Assets' })).toBeVisible();
  expect(await fitsViewport(page)).toBe(true);
  const approve = page.getByRole('button', { name: 'Approve' });
  expect((await approve.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.goto(`/w/my-workspace/marketing/posts?project=${key}`);
  await expect(page.locator(`[data-post="${seeded.posts.poll.id}"]`)).toBeVisible();
  expect(await fitsViewport(page)).toBe(true);
});
