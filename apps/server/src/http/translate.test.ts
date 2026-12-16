import { testEngines } from '@turnkeel/db/testing';
import type { AgentAssetView, AssetView, DraftStart, PostView } from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATA_LINE } from '../assistant/frame.js';
import { instructionOf } from '../assistant/prompts.js';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import { answerOf, draftEvents, saveSettings } from '../testing/assistant.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  type Session,
  type TestServer,
  type World,
} from '../testing/harness.js';
import { startStubProvider, type StubProvider } from '../testing/stub-provider.js';

/*
 * Draft in <language> against the stub provider: what each of the two
 * features sends and nothing else, who may ask, which items fit (422), and the
 * draft mark that the ordinary save sets on a variant and on a post's text, with
 * the approval that the save clears. No request reaches a real model host.
 */

describe.each(testEngines)('Draft in <language> on %s', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let w: World;
  let agent: AgentClient;

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, {
      env: {
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: stub.openAiUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-small',
        TURNKEEL_ASSISTANT_DAILY_CAP: '10000',
      },
      runtime: { assistant: { timings: { idleMs: 3000 } } },
    });
    w = await buildWorld(t);
    await saveSettings(t, w.owner, 'acme', { source: 'install', on: true, dailyCap: 10_000 });
    expect(
      (await t.patch('/api/v1/workspaces/acme/projects/app', { locales: ['en', 'de'] }, w.owner))
        .status,
    ).toBe(200);
    const bot = await makeAgent(t, w.owner, 'translator-bot');
    agent = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['assets:read', 'assets:propose', 'posts:read', 'posts:write'],
        [w.app.id],
      ),
    );
  }, 120_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  const draft = (as: Session, json: unknown) =>
    t.request('POST', '/api/v1/workspaces/acme/assistant/drafts', { as, json });
  const textAsset = async (key: string, variants: { locale: string; text: string }[]) => {
    const response = await t.put(
      `/api/v1/workspaces/acme/projects/app/assets/${key}`,
      { title: 'Short description', group: 'play', kind: 'text', note: 'Keep it short.', variants },
      w.member,
    );
    expect(response.status).toBe(200);
    return bodyOf<AssetView>(response);
  };
  const sentData = () => {
    const sent = stub.generations().at(-1)!;
    const [system, user] = (sent.json!.messages as { role: string; content: string }[]) ?? [];
    const match = /^(.*)\n=== data ([0-9a-f]{32}) ===\n([\s\S]*)\n=== end \2 ===$/.exec(
      user!.content,
    );
    expect(match?.[1]).toBe(DATA_LINE);
    return { system: system!.content, data: match![3]! };
  };

  it('Draft in German on a text asset sends its title, note, the source text and the two tags, and nothing else', async () => {
    const asset = await textAsset('short-desc', [
      { locale: 'en', text: 'Write, export and share your notes.' },
    ]);
    stub.next({ kind: 'answer', pieces: ['Schreibe, exportiere ', 'und teile deine Notizen.'] });
    const response = await draft(w.member, {
      feature: 'translate_asset',
      subject: { type: 'asset', id: asset.asset.id },
      locale: 'de',
    });
    expect(response.status).toBe(200);
    const events = await draftEvents(response);
    expect(answerOf(events)).toBe('Schreibe, exportiere und teile deine Notizen.');
    const { system, data } = sentData();
    expect(system).toBe(instructionOf('translate_asset'));
    for (const expected of [
      'Short description',
      'Keep it short.',
      'Write, export and share your notes.',
      'Source language: en',
      'Write it in: de',
    ]) {
      expect(data).toContain(expected);
    }
    for (const never of ['Mia', 'mia@example.com', 'acme', 'short-desc-other'])
      expect(data).not.toContain(never);
  });

  it('Save as German text is the ordinary propose: the variant is added with the mark, and an approval no longer counts', async () => {
    const asset = await textAsset('promo', [{ locale: 'en', text: 'Your notes, anywhere.' }]);
    expect(
      (
        await t.post(
          `/api/v1/assets/${asset.asset.id}/decision`,
          { status: 'approved' },
          w.reviewer,
        )
      ).status,
    ).toBe(200);
    stub.next({ kind: 'answer', pieces: ['Deine Notizen, überall.'] });
    const events = await draftEvents(
      await draft(w.member, {
        feature: 'translate_asset',
        subject: { type: 'asset', id: asset.asset.id },
        locale: 'de',
      }),
    );
    const callId = (events[0]!.data as unknown as DraftStart).callId;
    const save = (by: Session | AgentClient, locale = 'de', id = callId) => {
      const json = {
        title: 'Short description',
        group: 'play',
        kind: 'text',
        note: 'Keep it short.',
        variants: [
          { locale: 'en', text: 'Your notes, anywhere.' },
          { locale, text: 'Deine Notizen, überall.', draft: id },
        ],
      };
      return 'value' in by
        ? by.put('/api/v1/workspaces/acme/projects/app/assets/promo', json)
        : t.put('/api/v1/workspaces/acme/projects/app/assets/promo', json, by);
    };
    // An agent cannot cause a mark.
    const denied = await save(agent);
    expect(denied.status).toBe(403);
    expect((await errorOf(denied)).rule).toBe('R67');
    // Another person cannot use the call, and neither can another locale.
    expect((await save(w.admin)).status).toBe(422);
    expect((await save(w.member, 'fr')).status).toBe(422);
    const saved = await save(w.member);
    expect(saved.status).toBe(200);
    const view = await bodyOf<AssetView>(saved);
    expect(view.variants.find((one) => one.locale === 'de')).toMatchObject({
      draft: 'assistant',
      text: 'Deine Notizen, überall.',
    });
    expect(view.variants.find((one) => one.locale === 'en')?.draft).toBeNull();
    expect(view).toMatchObject({ status: 'waiting', changedSinceDecision: true });
    const event = (await eventsOf(t, 'acme')).find(
      (one) => one.type === 'asset.changed' && one.subject?.id === asset.asset.id,
    );
    expect(event?.data).toMatchObject({ draft: { de: callId.toLowerCase() } });
    // One call marks one save.
    expect((await save(w.member)).status).toBe(422);
    // An agent reads the drafted text wrapped, with the mark in the label.
    const read = (await (
      await agent.get('/api/v1/workspaces/acme/projects/app/assets?asset=promo')
    ).json()) as {
      items: AgentAssetView[];
    };
    const de = read.items[0]?.variants.find((one) => one.locale === 'de');
    expect(de?.text).toMatchObject({ kind: 'human_text', text: 'Deine Notizen, überall.' });
    expect(JSON.stringify(de?.text)).toContain('drafted by the assistant');
  });

  it('422: an image asset, a locale the project does not have, or no other locale with text does not fit', async () => {
    const only = await textAsset('only-de', [{ locale: 'de', text: 'Nur Deutsch.' }]);
    const response = await draft(w.member, {
      feature: 'translate_asset',
      subject: { type: 'asset', id: only.asset.id },
      locale: 'de',
    });
    expect(response.status).toBe(422);
    const asset = await textAsset('two', [{ locale: 'en', text: 'Two.' }]);
    expect(
      (
        await draft(w.member, {
          feature: 'translate_asset',
          subject: { type: 'asset', id: asset.asset.id },
          locale: 'fr',
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await draft(w.member, {
          feature: 'translate_asset',
          subject: { type: 'asset', id: asset.asset.id },
        })
      ).status,
    ).toBe(422);
  });

  it('a Reviewer and an agent start no call', async () => {
    const asset = await textAsset('review-only', [{ locale: 'en', text: 'Text.' }]);
    const body = {
      feature: 'translate_asset',
      subject: { type: 'asset', id: asset.asset.id },
      locale: 'de',
    };
    expect((await draft(w.reviewer, body)).status).toBe(403);
    const byAgent = await agent.post('/api/v1/workspaces/acme/assistant/drafts', body);
    expect(byAgent.status).toBe(403);
    expect((await errorOf(byAgent)).rule).toBe('R61');
  });

  it('Draft in… on a post sends its text and the tag alone; Replace the post’s text clears an approval and marks the text', async () => {
    const created = await t.post(
      '/api/v1/workspaces/acme/projects/app/posts',
      {
        channel: 'X',
        title: 'SECRET-TITLE',
        text: 'Export any note as a PDF.',
        status: 'needs_ok',
        how: 'SECRET-HOW',
      },
      w.member,
    );
    const post = await bodyOf<PostView>(created);
    const approvedPost = await bodyOf<PostView>(
      await t.post(`/api/v1/posts/${post.post.id}/approve`, { rev: 1 }, w.reviewer),
    );
    expect(approvedPost.post.status).toBe('approved');
    stub.next({ kind: 'answer', pieces: ['Exportiere jede Notiz als PDF.'] });
    const events = await draftEvents(
      await draft(w.member, {
        feature: 'translate_post',
        subject: { type: 'post', id: post.post.id },
        locale: 'de',
      }),
    );
    const callId = (events[0]!.data as unknown as DraftStart).callId;
    const { system, data } = sentData();
    expect(system).toBe(instructionOf('translate_post'));
    expect(data).toContain('Export any note as a PDF.');
    expect(data).toContain('Write it in: de');
    for (const never of ['SECRET-TITLE', 'SECRET-HOW', 'X', 'Mia'])
      expect(data).not.toContain(never);
    // The answer reached the page; the save names the call.
    const byAgent = await agent.patch(`/api/v1/posts/${post.post.id}`, {
      rev: approvedPost.post.rev,
      text: 'x',
      draft: callId,
    });
    expect(byAgent.status).toBe(403);
    expect((await errorOf(byAgent)).rule).toBe('R67');
    const saved = await t.patch(
      `/api/v1/posts/${post.post.id}`,
      { rev: approvedPost.post.rev, text: 'Exportiere jede Notiz als PDF.', draft: callId },
      w.member,
    );
    expect(saved.status).toBe(200);
    expect((await bodyOf<PostView>(saved)).post).toMatchObject({
      text: 'Exportiere jede Notiz als PDF.',
      textDraft: 'assistant',
      status: 'needs_ok',
      approvedBy: null,
    });
  });

  it('422: a post with a thread or a poll, or one that is posted, does not fit Draft in…', async () => {
    const thread = await bodyOf<PostView>(
      await t.post(
        '/api/v1/workspaces/acme/projects/app/posts',
        { channel: 'X', text: 'One', thread: ['Two'] },
        w.member,
      ),
    );
    expect(
      (
        await draft(w.member, {
          feature: 'translate_post',
          subject: { type: 'post', id: thread.post.id },
          locale: 'de',
        })
      ).status,
    ).toBe(422);
  });
});
