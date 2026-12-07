import { queryRows } from '@turnkeel/db';
import type { AssistantSettings, CardView } from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { bodyOf, type Session, type TestServer } from './harness.js';

/*
 * What the tests of the assistant share: setting a workspace up through its settings
 * endpoint, starting a draft and reading its stream. Nothing here is used when Turnkeel
 * runs.
 */

/** One event of a draft's stream. */
export interface DraftEvent {
  event: string;
  data: Record<string, unknown>;
}

/** Reads a whole draft stream: its events, in order. */
export async function draftEvents(response: Response): Promise<DraftEvent[]> {
  return parseEvents(await response.text());
}

export function parseEvents(text: string): DraftEvent[] {
  const events: DraftEvent[] = [];
  for (const block of text.split(/\n\n/)) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length > 0)
      events.push({ event, data: JSON.parse(data.join('\n')) as Record<string, unknown> });
  }
  return events;
}

/** The text of the `delta` events. */
export function answerOf(events: readonly DraftEvent[]): string {
  return events
    .filter((entry) => entry.event === 'delta')
    .map((entry) => String(entry.data.text))
    .join('');
}

/** Reads a stream until an event of `name` arrives, then gives back what was read so far. */
export async function readUntil(
  response: Response,
  name: string,
): Promise<{
  events: DraftEvent[];
  reader: ReadableStreamDefaultReader<Uint8Array>;
}> {
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const chunk = (await reader.read()) as { done: boolean; value?: Uint8Array };
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
    const events = parseEvents(text.slice(0, text.lastIndexOf('\n\n') + 2));
    if (events.some((entry) => entry.event === name)) return { events, reader };
  }
  throw new Error(`No ${name} event arrived.`);
}

/** PUTs the settings and expects them saved. */
export async function saveSettings(
  t: TestServer,
  as: Session,
  ws: string,
  body: Record<string, unknown>,
): Promise<AssistantSettings> {
  const response = await t.put(`/api/v1/workspaces/${ws}/assistant/settings`, body, as);
  if (response.status !== 200) {
    throw new Error(`The settings were not saved: ${response.status} ${await response.text()}`);
  }
  return bodyOf<AssistantSettings>(response);
}

/** Starts Catch me up on a card. */
export function catchUp(
  t: TestServer,
  as: Session,
  ws: string,
  cardId: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return t.request('POST', `/api/v1/workspaces/${ws}/assistant/drafts`, {
    as,
    json: { feature: 'catch_up', subject: { type: 'card', id: cardId } },
    headers,
  });
}

/** Makes a card with a few status lines, through the API. */
export async function cardWithLines(
  t: TestServer,
  as: Session,
  ws: string,
  project: string,
  input: { title: string; body?: string; lines?: string[] },
): Promise<CardView> {
  const made = await t.post(
    `/api/v1/workspaces/${ws}/projects/${project}/cards`,
    { title: input.title, body: input.body ?? '' },
    as,
  );
  expect(made.status).toBe(201);
  let view = await bodyOf<CardView>(made);
  for (const text of input.lines ?? []) {
    const added = await t.post(`/api/v1/cards/${view.card.id}/status`, { text }, as);
    expect(added.status).toBe(201);
    view = await bodyOf<CardView>(added);
  }
  return view;
}

/** Every row of every table of the database as text, to look for what must be in none. */
export async function everyRowAsText(t: TestServer): Promise<string> {
  const tables = await queryRows<{ name: string; schema: string }>(
    t.test.db,
    sql`select table_name as name, table_schema as schema from information_schema.tables
        where table_schema in ('public', 'pgboss') and table_type = 'BASE TABLE'`,
  );
  const parts: string[] = [];
  for (const table of tables) {
    const rows = await queryRows<{ row: string }>(
      t.test.db,
      sql.raw(`select row_to_json(t)::text as row from "${table.schema}"."${table.name}" t`),
    );
    parts.push(...rows.map((row) => row.row));
  }
  return parts.join('\n');
}
