import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { devices, type Page } from '@playwright/test';
import { expect, test } from './support/fixtures.ts';
import { seedReviewFrom } from './support/review.ts';

/**
 * Pictures of Review and of what posts add elsewhere, in light and in dark,
 * at 1280 px and on a phone 390 px wide: Assets with an asset open, the compare with Show
 * differences, the Posts view, the post form, By hand with a post, and Your turn with an
 * Asset and a Post in the pane. They go to e2e/screenshots as `<project>-<theme>-<view>.png`,
 * which is not committed. The tests only check that each view shows; a person looks at
 * the files.
 */
const folder = path.join(import.meta.dirname, 'screenshots');
mkdirSync(folder, { recursive: true });

const themes = ['light', 'dark'] as const;

/** As in screenshots.spec.ts: a whole page from its top, or an open menu or dialog as the window shows it. */
async function shot(page: Page, project: string, theme: string, name: string, open = false) {
  await page.waitForTimeout(250);
  await page.evaluate(() => document.fonts.ready);
  if (!open) await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: path.join(folder, `${project}-${theme}-${name}.png`),
    fullPage: !open,
    style: open ? undefined : "[data-slot='bottom-bar'] { position: static !important; }",
  });
}

const useTheme = (page: Page, theme: string) =>
  page.addInitScript((choice) => window.localStorage.setItem('turnkeel.theme', choice), theme);

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'This file takes the phone pictures in a context of its own.');
});

for (const theme of themes) {
  test(`Review, its compare, Posts, the post form, By hand and Your turn in ${theme}`, async ({
    page,
    enter,
    browser,
    local,
  }) => {
    test.setTimeout(240_000);
    await useTheme(page, theme);
    await enter(page);
    await expect(page.getByRole('heading', { name: 'Your turn', level: 1 })).toBeVisible();
    const seeded = await seedReviewFrom(page);
    await seeded.changeGerman();
    const { key } = seeded.project;
    const phoneContext = await browser.newContext({
      ...devices['Pixel 7'],
      viewport: { width: 390, height: 844 },
      baseURL: local.url,
    });
    const phonePage = await phoneContext.newPage();
    await useTheme(phonePage, theme);
    await enter(phonePage);
    // Signed in: with the projects seeded, `/` may open Home rather than Your turn.
    await expect(
      phonePage.getByRole('heading', { name: /^(Your turn|Home)$/, level: 1 }),
    ).toBeVisible();

    for (const [project, at] of [
      ['desktop', page],
      ['phone', phonePage],
    ] as const) {
      const phone = project === 'phone';
      const snap = (name: string, open = false) => shot(at, project, theme, name, open);
      const changed = seeded.assets.changed;

      await at.goto(
        `/w/my-workspace/marketing/assets?project=${key}&filter=all${phone ? '' : `&asset=${changed.key}`}`,
      );
      await expect(at.locator('[data-asset-line]').first()).toBeVisible();
      if (!phone)
        await expect(
          at.locator(`article[data-asset="${changed.key}"] figure img`).first(),
        ).toBeVisible();
      await snap('review-assets');

      await at.goto(
        `/w/my-workspace/marketing/assets?project=${key}&filter=all&asset=${changed.key}`,
      );
      const pane = at.locator(`article[data-asset="${changed.key}"]`);
      await expect(pane.getByText('Changed since you approved')).toBeVisible();
      if (phone) await snap('review-asset');
      await pane.getByRole('button', { name: 'Compare languages' }).click();
      const dialog = at.getByRole('dialog');
      await dialog.getByRole('switch', { name: 'Show differences' }).click();
      await expect(dialog.getByText('Same as you approved')).toBeVisible();
      await expect(dialog.locator('figure[data-locale="de"] img')).toBeVisible();
      await snap('review-compare', true);
      await at.keyboard.press('Escape');

      await at.goto(
        `/w/my-workspace/marketing/assets?project=${key}&filter=all&asset=${seeded.assets.text.key}`,
      );
      await expect(at.getByText('No German version yet.')).toBeVisible();
      await snap('review-asset-text');

      await at.goto(`/w/my-workspace/marketing/posts?project=${key}`);
      await expect(at.locator(`[data-post="${seeded.posts.poll.id}"]`)).toBeVisible();
      await snap('review-posts');
      await at.getByRole('button', { name: 'New post' }).click();
      const form = at.getByRole('dialog', { name: 'New post' });
      await form.getByRole('radio', { name: 'A thread' }).check();
      await snap('review-post-form', true);
      await form.getByRole('button', { name: 'Cancel' }).click();
      await at
        .locator(`[data-post="${seeded.posts.poll.id}"]`)
        .getByRole('button', { name: /^Edit/ })
        .click();
      await expect(at.getByRole('dialog').getByText(/This post is approved/)).toBeVisible();
      await snap('review-post-edit', true);
      await at.keyboard.press('Escape');

      await at.goto(`/w/my-workspace/ship/launch?project=${key}&view=byhand`);
      await expect(at.locator(`[data-byhand="${seeded.posts.byHand.id}"]`)).toBeVisible();
      await snap('byhand-post');

      await at.goto(`/w/my-workspace/turn?project=${key}&item=asset:${changed.key}`);
      await expect(at.getByRole('link', { name: 'Open in Marketing' })).toBeVisible();
      await snap(phone ? 'turn-asset' : 'turn-asset', phone);
      await at.goto(`/w/my-workspace/turn?project=${key}&item=post:${seeded.posts.pdf.id}`);
      await expect(at.getByRole('link', { name: 'Open in Marketing' })).toBeVisible();
      await snap('turn-post', phone);
    }
    await phoneContext.close();
  });
}
