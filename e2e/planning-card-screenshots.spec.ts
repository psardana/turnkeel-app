import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { devices, type Page } from '@playwright/test';
import { expect, test } from './support/fixtures.ts';
import { callFrom, uniqueKey } from './support/cards.ts';
import { dressCard, moreButton, openCard, seedCardPlan } from './support/planning-card.ts';

/**
 * Pictures of planning on the open card and in the settings, in light and in dark, at 1280
 * px and on a phone 390 px wide: the open card with
 * its due date, labels, milestone, checklist and time; its More menu; Repeat…; Add time;
 * the workspace's settings with Planning; and a project's settings with Milestones,
 * Labels and Recurring cards. They go to e2e/screenshots as
 * `<project>-<theme>-<view>.png`, which is not committed. The tests only check that each
 * screen shows; a person looks at the files.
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

// Tall enough that the open card's plan fields are in the window beside the Board.
test.use({ viewport: { width: 1280, height: 1500 } });

for (const theme of themes) {
  test(`the open card's planning and the planning settings in ${theme}`, async ({
    page,
    enter,
    browser,
    local,
  }) => {
    test.setTimeout(240_000);
    await useTheme(page, theme);
    await enter(page);
    await expect(page.getByRole('heading', { name: 'Your turn', level: 1 })).toBeVisible();
    const call = callFrom(page);
    const seeded = await seedCardPlan(call, 'my-workspace', uniqueKey());
    await dressCard(call, 'my-workspace', seeded);
    const { key } = seeded.project;
    const card = seeded.cards.first!;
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

      await openCard(at, key, card);
      const fields = at.locator('[data-time]');
      await expect(fields).toContainText('1 h 20 min');
      await expect(at.locator('[data-checklist] li')).toHaveCount(3);
      if (phone) {
        await snap('card-planning-sheet', true);
        // The rest of the sheet, from its checklist down to its time.
        await at.locator('[data-checklist]').scrollIntoViewIfNeeded();
        await snap('card-planning-sheet-checklist', true);
        await fields.scrollIntoViewIfNeeded();
        await snap('card-planning-sheet-fields', true);
      } else {
        await snap('card-planning');
      }

      await moreButton(at, card.key).click();
      await expect(at.getByRole('menuitem', { name: 'Add time' })).toBeVisible();
      await snap('card-more-menu', true);
      await at.getByRole('menuitem', { name: 'Repeat…' }).click();
      const repeat = at.getByRole('dialog', { name: 'Repeat this card' });
      await expect(repeat.getByText(/^Next cards: /)).toBeVisible();
      await snap('card-repeat-dialog', true);
      await repeat.getByRole('button', { name: 'Cancel' }).click();
      await expect(repeat).toBeHidden();

      await moreButton(at, card.key).click();
      await at.getByRole('menuitem', { name: 'Add time' }).click();
      const time = at.getByRole('dialog', { name: 'Add time' });
      await time.getByLabel('Hours').fill('1');
      await time.getByLabel('Minutes').fill('15');
      await time.getByLabel('Note').fill('Read it through on a phone.');
      await snap('card-add-time', true);
      await time.getByRole('button', { name: 'Cancel' }).click();
      await expect(time).toBeHidden();

      // The time zone is under Workspace, the switches under Planning features.
      await at.goto('/w/my-workspace/settings/workspace');
      await expect(at.getByLabel('Time zone')).toBeVisible();
      await at.goto('/w/my-workspace/settings/planning');
      await expect(at.locator('[data-planning-switches]')).toBeVisible();
      await snap('settings-planning');

      await at.goto(`/w/my-workspace/settings/projects/${key.toLowerCase()}`);
      await expect(at.getByRole('region', { name: 'Recurring cards' })).toContainText(
        seeded.cards.second!.title,
      );
      await expect(at.getByRole('region', { name: 'Labels' })).toContainText('Bug');
      await expect(at.locator('[data-milestone="release"]')).toContainText('Launch');
      await snap('settings-project-planning');
    }
    await phoneContext.close();
  });
}
