import type { Locator, Page } from '@playwright/test';
import { seedBoard, type Call, type Seeded } from './seed.ts';

/** Calls the API with the page's session, as the page itself would (with its Origin). */
export function callFrom(page: Page): Call {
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

/** A key no earlier test of this run used. */
export function uniqueKey(): string {
  return `K${Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('')}`;
}

/** The local owner's workspace with one project full of cards (support/seed.ts). */
export async function seed(page: Page, key = uniqueKey()): Promise<Seeded> {
  return seedBoard(callFrom(page), 'my-workspace', key);
}

/** A cell of the Board: its group, its sub-row's holder and its column, as its label names it. */
export function cell(page: Page, group: string, holder: string, column: string): Locator {
  return page.getByLabel(`${group}, ${holder}, ${column}`, { exact: true });
}

/** A tile of the Board, by the card's key. */
export function tile(page: Page, key: string): Locator {
  return page.locator(`[data-key="${key}"]`);
}

/**
 * Drags with the mouse in small steps, as a person does, so dnd-kit sees a drag. Both
 * ends must be in the window: the tests of the Board use a tall one.
 */
export async function drag(
  page: Page,
  from: Locator,
  to: Locator,
  toY: 'top' | 'middle' | 'bottom' = 'middle',
) {
  await from.scrollIntoViewIfNeeded();
  const start = await from.boundingBox();
  const end = await to.boundingBox();
  if (!start || !end) throw new Error('Nothing to drag, or nowhere to drop.');
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 10, start.y + start.height / 2 + 10, {
    steps: 4,
  });
  const y =
    toY === 'top' ? end.y + 6 : toY === 'bottom' ? end.y + end.height - 6 : end.y + end.height / 2;
  await page.mouse.move(end.x + end.width / 2, y, { steps: 12 });
  await page.waitForTimeout(100);
  await page.mouse.up();
}

/** Presses a key, and gives dnd-kit's keyboard sensor the moment it takes to listen. */
export async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  await page.waitForTimeout(120);
}

/** Reads a card through the API. */
export async function readCard(page: Page, id: string) {
  return (await callFrom(page)('GET', `/cards/${id}`)) as {
    card: {
      owner: { kind: string; id: string } | null;
      column: string;
      waitingFor: { partyId: string | null; until: string | null } | null;
      title: string;
      rev: number;
    };
    statusLines: { text: string }[];
  };
}
