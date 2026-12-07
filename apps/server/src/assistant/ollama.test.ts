import type { TestAssistantResponse } from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  answerOf,
  cardWithLines,
  catchUp,
  draftEvents,
  saveSettings,
} from '../testing/assistant.js';
import {
  bodyOf,
  createTestServer,
  eventsOf,
  type Session,
  type TestServer,
} from '../testing/harness.js';

/*
 * The `openai-compatible` adapter against a real model server: Ollama on this machine
 * with a small model. Opt-in: it runs only
 * when `TEST_OLLAMA_URL` names the server's OpenAI base URL, such as
 * `http://127.0.0.1:11435/v1`, and `TEST_OLLAMA_MODEL` (default `llama3.2:1b`) is pulled
 * there. CI does not set it.
 */

const baseUrl = process.env.TEST_OLLAMA_URL;
const model = process.env.TEST_OLLAMA_MODEL ?? 'llama3.2:1b';
const ws = 'my-workspace';

describe.skipIf(!baseUrl)('the openai-compatible adapter against Ollama', () => {
  let t: TestServer;
  let owner: Session;

  beforeAll(async () => {
    t = await createTestServer('pglite', { mode: 'local' });
    owner = await t.localSession();
    await t.post(
      `/api/v1/workspaces/${ws}/projects`,
      { name: 'App', key: 'APP', slug: 'app' },
      owner,
    );
  }, 60_000);
  afterAll(async () => {
    await t.stop();
  }, 60_000);

  it('Test connection lists the model, and Catch me up returns a suggestion with token counts', async () => {
    const tested = await bodyOf<TestAssistantResponse>(
      await t.post(
        `/api/v1/workspaces/${ws}/assistant/test`,
        { source: 'own', provider: 'openai-compatible', baseUrl, model },
        owner,
      ),
    );
    console.log(`Test connection: ${JSON.stringify(tested)}`);
    expect(tested).toMatchObject({ ok: true, modelListed: true });

    await saveSettings(t, owner, ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl,
      model,
      on: true,
    });
    const card = await cardWithLines(t, owner, ws, 'app', {
      title: 'Share sheet closes by itself on iOS 18',
      body: 'Opening the share sheet from the photo view closes it at once.',
      lines: [
        'Reproduced on an iPhone 15 with iOS 18.1.',
        'Seems to come from the new photo picker; a fix is in review.',
        'Waiting for the build with the fix to test it again.',
      ],
    });
    const response = await catchUp(t, owner, ws, card.card.id);
    expect(response.status).toBe(200);
    const events = await draftEvents(response);
    const text = answerOf(events);
    console.log(`Suggestion: ${text}`);
    expect(text.trim().length).toBeGreaterThan(0);
    expect(events.at(-1)?.event).toBe('done');

    const called = (await eventsOf(t, ws))
      .filter((event) => event.type === 'assistant.called')
      .at(-1)!;
    console.log(`assistant.called: ${JSON.stringify(called.data)}`);
    expect(called.data).toMatchObject({ outcome: 'ok', provider: 'openai-compatible', model });
    expect(called.data.inputTokens).toEqual(expect.any(Number));
    expect(called.data.outputTokens).toEqual(expect.any(Number));
  }, 300_000);
});
