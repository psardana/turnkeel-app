import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { devices, type Page } from '@playwright/test';
import { expect, test } from './support/fixtures.ts';
import { callFrom, uniqueKey } from './support/cards.ts';
import { seedPlan } from './support/planning-board.ts';

/**
 * Pictures of the Board's other views, in light and in dark, at 1280 px and
 * on a phone 390 px wide: the Calendar's month and List, the Timeline, the Gantt's chart
 * and Table, the Views menu and Save this view…. They go to e2e/screenshots as
 * `<project>-<theme>-<view>.png`, which is not committed. The tests only check that each
 * view shows; a person looks at the files.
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
  test(`the Calendar, the Timeline, the Gantt and saved views in ${theme}`, async ({
    page,
    enter,
    browser,
    local,
  }) => {
    test.setTimeout(240_000);
    await useTheme(page, theme);
    await enter(page);
    await expect(page.getByRole('heading', { name: 'Your turn', level: 1 })).toBeVisible();
    const seeded = await seedPlan(callFrom(page), 'my-workspace', uniqueKey());
    const { key } = seeded.project;
    const { cards } = seeded;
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
      const board = (view: string, query = '') =>
        at.goto(`/w/my-workspace/board${view}?project=${key}${query}`);

      await board('/calendar');
      await expect(
        at.getByRole('link', { name: new RegExp(cards.second!.key) }).first(),
      ).toBeVisible();
      await snap('board-calendar');
      if (!phone) {
        await board('/calendar', '&layout=list');
        await expect(at.getByRole('table')).toHaveCount(0);
        await expect(at.getByText(cards.second!.title)).toBeVisible();
        await snap('board-calendar-list');
      }

      await board('/timeline');
      await expect(at.getByRole('region', { name: 'Beta' })).toBeVisible();
      await snap('board-timeline');

      await board('/gantt');
      await expect(
        phone
          ? at.getByRole('list', { name: 'Cards on the chart' })
          : at.locator(`[data-bar="${cards.doing!.key}"]`),
      ).toBeVisible();
      await snap(phone ? 'board-gantt-table' : 'board-gantt');
      if (!phone) {
        await board('/gantt', '&layout=table');
        await expect(at.getByRole('table')).toBeVisible();
        await snap('board-gantt-table');
      }

      await at.getByRole('button', { name: 'Views' }).click();
      await expect(at.getByRole('menu')).toBeVisible();
      await snap('board-views-menu', true);
      await at.getByRole('menuitem', { name: 'Save this view…' }).click();
      const dialog = at.getByRole('dialog', { name: 'Save this view' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Name').fill('Late cards');
      await snap('board-save-view', true);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
    }
    await phoneContext.close();
  });
}
