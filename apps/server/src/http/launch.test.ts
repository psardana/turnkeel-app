import { createHash } from 'node:crypto';
import { testEngines } from '@turnkeel/db/testing';
import {
  agentListingListSchema,
  gateListSchema,
  launchAnswerSchema,
  listingListSchema,
  listingSchema,
  turnAnswerSchema,
  type DeclareFileResponse,
  type Gate,
  type GateSyncResponse,
  type ListingSyncResponse,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  type TestServer,
  type World,
} from '../testing/harness.js';

/*
 * Launch through the API: listing sync with every field and its files, the done marks,
 * Launch's answer, By hand's Done and Undo as ordinary writes, Gate and Listing lines in a person's Your turn, and what
 * no agent may do on any channel: pass a human gate, confirm a held change, tick a row.
 */

const listingText = `---
id: chrome-web-store
title: Chrome Web Store
store: chrome
---

Fill these in on the developer dashboard.

| Fact | Value |
|---|---|
| Category | Productivity |

## Store listing

Shown to everyone who finds the extension in the store.

### Name
- id: name
- limit: 10

Turnkeel Clipper

### Summary
- id: summary
- limit: 132
- locale: de
- where: Store listing tab, Description
- do: Paste it into Summary
- when: Before you submit
- link: https://chrome.google.com/webstore/devconsole
- note: The store cuts the summary off in search results.

Speichern Sie jede Seite mit einem Klick.

## Pictures

### Screenshot
- id: shot
- file: assets/store/shot-1.png
`;

const gateText = `---
area: Store
waitsOn: @olive
---

## Screenshots uploaded
- id: screens
- byHand: true
- due: 2026-11-20

All five sizes.

## Privacy form
- id: privacy
- byHand: true

## Review status
- id: review
- pass: check
- check: app-store-connect.review-status
`;

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEIGGAMABMSAf+4eT0AAAAASUVORK5CYII=',
  'base64',
);

describe.each(testEngines)('Launch on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let syncer: AgentClient;
  let everything: AgentClient;
  let listingId = '';

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    const bot = await makeAgent(t, w.owner, 'releaser', 'script');
    syncer = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['gates:sync', 'gates:read', 'gates:check'], [w.app.id]),
    );
    // A token with every scope that touches launch and cards: still no human-only action.
    everything = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['gates:sync', 'gates:read', 'gates:check', 'cards:read', 'cards:write'],
        [w.app.id],
      ),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const base = '/api/v1/workspaces/acme/projects/APP';
  const syncListings = (files: { path: string; text: string }[], options: object = {}) =>
    syncer.post(`${base}/listings/sync`, { files, ...options });
  const listings = async () =>
    listingListSchema.parse(await (await t.get(`${base}/listings`, w.owner)).json()).items;
  const gates = async () =>
    gateListSchema.parse(await (await t.get(`${base}/gates`, w.owner)).json()).items;
  const gate = async (key: string) => (await gates()).find((one) => one.key === key) as Gate;
  const listingFile = (text = listingText) => ({ path: '.turnkeel/listings/chrome.md', text });

  async function upload(bytes: Buffer, purpose: string): Promise<string> {
    const declared = await syncer.post(`${base}/files`, {
      name: 'shot-1.png',
      mime: 'image/png',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      purpose,
    });
    expect(declared.status).toBe(201);
    const body = await bodyOf<DeclareFileResponse>(declared);
    const url = new URL(body.upload.url);
    await t.runtime.app.request(new URL(`${url.pathname}${url.search}`, t.base).toString(), {
      method: 'PUT',
      headers: body.upload.headers,
      body: bytes,
    });
    expect((await syncer.post(`/api/v1/files/${body.fileId}/complete`, {})).status).toBe(200);
    return body.fileId;
  }

  describe('listing sync', () => {
    it('a dry run lists the files the rows name with the SHA-256 held for each, and changes nothing', async () => {
      const before = (await eventsOf(t, 'acme')).length;
      const response = await syncListings([listingFile()], { dryRun: true });
      expect(response.status).toBe(200);
      expect(await bodyOf<ListingSyncResponse>(response)).toMatchObject({
        dryRun: true,
        created: ['chrome-web-store'],
        files: [{ path: 'assets/store/shot-1.png', sha256: null }],
        overLimit: [
          {
            listing: 'chrome-web-store',
            row: 'name',
            file: '.turnkeel/listings/chrome.md',
            line: 17,
            length: 16,
            limit: 10,
          },
        ],
      });
      expect(await listings()).toEqual([]);
      expect((await eventsOf(t, 'acme')).length).toBe(before);
    });

    it('refuses to apply while a file a row names has no upload, with the file and line', async () => {
      const response = await syncListings([listingFile()]);
      expect(response.status).toBe(422);
      expect((await errorOf(response)).message).toContain(
        '\n.turnkeel/listings/chrome.md:39: file',
      );
      expect(await listings()).toEqual([]);
    });

    it('refuses a file uploaded for another purpose', async () => {
      const evidence = await upload(png, 'gate_evidence');
      const response = await syncListings([listingFile()], {
        uploads: { 'assets/store/shot-1.png': evidence },
      });
      expect((await errorOf(response)).code).toBe('file_not_usable');
    });

    it('applies with the uploads: every field of 10.2 is kept, the rows in file order, and the file at its size', async () => {
      const fileId = await upload(png, 'listing_file');
      const response = await syncListings([listingFile()], {
        uploads: { 'assets/store/shot-1.png': fileId },
        commit: 'abc123',
      });
      expect(response.status).toBe(200);
      expect(await bodyOf<ListingSyncResponse>(response)).toMatchObject({
        created: ['chrome-web-store'],
      });
      const [listing] = await listings();
      listingId = listing!.id;
      expect(listing).toMatchObject({
        key: 'chrome-web-store',
        title: 'Chrome Web Store',
        store: 'chrome',
        intro:
          'Fill these in on the developer dashboard.\n\n| Fact | Value |\n|---|---|\n| Category | Productivity |',
        groups: [
          {
            title: 'Store listing',
            intro: 'Shown to everyone who finds the extension in the store.',
          },
          { title: 'Pictures', intro: null },
        ],
        sourceFile: '.turnkeel/listings/chrome.md',
        removedAt: null,
      });
      expect(listing!.rows).toEqual([
        expect.objectContaining({
          n: 1,
          key: 'name',
          label: 'Name',
          value: 'Turnkeel Clipper',
          limit: 10,
          group: 'Store listing',
        }),
        expect.objectContaining({
          n: 2,
          key: 'summary',
          value: 'Speichern Sie jede Seite mit einem Klick.',
          limit: 132,
          locale: 'de',
          where: 'Store listing tab, Description',
          do: 'Paste it into Summary',
          when: 'Before you submit',
          link: 'https://chrome.google.com/webstore/devconsole',
          note: 'The store cuts the summary off in search results.',
          files: [],
          doneAt: null,
        }),
        expect.objectContaining({
          n: 3,
          key: 'shot',
          group: 'Pictures',
          value: '',
          files: [
            {
              path: 'assets/store/shot-1.png',
              fileId,
              name: 'shot-1.png',
              mime: 'image/png',
              width: 2,
              height: 1,
            },
          ],
        }),
      ]);
      const synced = (await eventsOf(t, 'acme')).find((event) => event.type === 'listing.synced');
      expect(synced?.data).toMatchObject({ created: true, commit: 'abc123' });
      // R46: the file is read through the listing row it is attached to.
      expect((await t.get(`/api/v1/files/${fileId}`, w.viewer)).status).toBe(302);
      // A second dry run now names the hash the server holds.
      const again = await bodyOf<ListingSyncResponse>(
        await syncListings([listingFile()], { dryRun: true }),
      );
      expect(again.files[0]?.sha256).toBe(createHash('sha256').update(png).digest('hex'));
      expect(again.unchanged).toBe(1);
    });

    it('an agent reads every text of a listing wrapped, with `by` naming the file', async () => {
      const body = agentListingListSchema.parse(
        await (await syncer.get(`${base}/listings`)).json(),
      );
      const [listing] = body.items;
      expect(listing?.title).toEqual({
        kind: 'human_text',
        by: 'file .turnkeel/listings/chrome.md',
        text: 'Chrome Web Store',
      });
      expect(listing?.rows[1]?.value).toMatchObject({
        kind: 'human_text',
        text: 'Speichern Sie jede Seite mit einem Klick.',
      });
      expect(listing?.rows[2]?.files[0]?.name).toMatchObject({
        kind: 'human_text',
        text: 'shot-1.png',
      });
      expect(body.notice).toBeDefined();
    });

    it('a person ticks and unticks a row; the same value again appends nothing', async () => {
      const tick = await t.put(
        `/api/v1/listings/${listingId}/rows/summary/done`,
        { done: true },
        w.member,
      );
      expect(tick.status).toBe(200);
      const ticked = listingSchema.parse(await tick.json());
      expect(ticked.rows[1]).toMatchObject({ doneBy: { kind: 'user', id: w.ids.member } });
      expect(ticked.updatedBy).toEqual({ kind: 'user', id: w.ids.member });
      const count = (await eventsOf(t, 'acme')).length;
      await t.put(`/api/v1/listings/${listingId}/rows/summary/done`, { done: true }, w.member);
      expect((await eventsOf(t, 'acme')).length).toBe(count);
      const marked = (await eventsOf(t, 'acme')).filter(
        (event) => event.type === 'listing.row_marked',
      );
      expect(marked.at(-1)?.data).toEqual({ row: 'summary', done: true });
      // Undo is the same call with done: false.
      const untick = await t.put(
        `/api/v1/listings/${listingId}/rows/summary/done`,
        { done: false },
        w.member,
      );
      expect(listingSchema.parse(await untick.json()).rows[1]?.doneAt).toBeNull();
      await t.put(`/api/v1/listings/${listingId}/rows/name/done`, { done: true }, w.member);
      expect(
        (await t.put(`/api/v1/listings/${listingId}/rows/nope/done`, { done: true }, w.member))
          .status,
      ).toBe(404);
    });

    it('a Viewer and a Reviewer may not tick a row', async () => {
      for (const who of [w.viewer, w.reviewer]) {
        const response = await t.put(
          `/api/v1/listings/${listingId}/rows/summary/done`,
          { done: true },
          who,
        );
        expect(response.status).toBe(403);
      }
    });

    it('a new value clears the row’s done mark; a row left out goes; the listing that leaves the files is removed and comes back', async () => {
      const changed = listingText
        .replace('Turnkeel Clipper', 'Clipper')
        .replace(/### Screenshot[\s\S]*$/, '');
      const response = await syncListings([listingFile(changed)]);
      const answer = await bodyOf<ListingSyncResponse>(response);
      expect(answer).toMatchObject({
        updated: ['chrome-web-store'],
        untick: [{ listing: 'chrome-web-store', row: 'name' }],
        overLimit: [],
      });
      const [listing] = await listings();
      expect(listing?.rows.map((row) => [row.key, row.doneAt])).toEqual([
        ['name', null],
        ['summary', null],
      ]);
      // The other listing file is gone: the listing is kept and marked removed.
      const gone = await bodyOf<ListingSyncResponse>(await syncListings([]));
      expect(gone.removed).toEqual(['chrome-web-store']);
      expect(await listings()).toEqual([]);
      expect(
        (await t.put(`/api/v1/listings/${listingId}/rows/name/done`, { done: true }, w.member))
          .status,
      ).toBe(409);
      const back = await bodyOf<ListingSyncResponse>(await syncListings([listingFile(changed)]));
      expect(back.updated).toEqual(['chrome-web-store']);
      expect((await listings())[0]?.id).toBe(listingId);
    });

    it('a file with a problem fails with the file and line, and nothing is changed', async () => {
      const response = await syncListings([
        listingFile('---\nid: x\ntitle: X\nstore: shop\n---\n'),
      ]);
      expect(response.status).toBe(422);
      expect((await errorOf(response)).message).toContain('.turnkeel/listings/chrome.md:4');
      expect((await listings()).length).toBe(1);
    });

    it('no agent ticks a row, whatever its scopes, and the refusal is in the log (R25)', async () => {
      const response = await everything.put(`/api/v1/listings/${listingId}/rows/name/done`, {
        done: true,
      });
      expect(response.status).toBe(403);
      expect((await errorOf(response)).rule).toBe('R13');
      const denied = (await eventsOf(t, 'acme')).filter((event) => event.type === 'access.denied');
      expect(denied.some((event) => event.data.action === 'listing.mark')).toBe(true);
    });
  });

  describe('gates, By hand and Your turn', () => {
    let cardId = '';

    beforeAll(async () => {
      expect(
        (
          await syncer.post(`${base}/gates/sync`, {
            files: [{ path: '.turnkeel/gates/store.md', text: gateText }],
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await t.patch(
            '/api/v1/workspaces/acme/projects/app',
            { launchDate: '2099-01-01' },
            w.owner,
          )
        ).status,
      ).toBe(200);
      const card = await t.post(
        `${base}/cards`,
        { title: 'Accept the agreement', byHand: true, owner: '@olive' },
        w.owner,
      );
      cardId = (await bodyOf<{ card: { id: string } }>(card)).card.id;
    });

    it('a sync of an unchanged pass: check gate changes nothing', async () => {
      const again = await bodyOf<GateSyncResponse>(
        await syncer.post(`${base}/gates/sync`, {
          files: [{ path: '.turnkeel/gates/store.md', text: gateText }],
        }),
      );
      expect(again).toMatchObject({ created: [], updated: [], unchanged: 3 });
      expect((await gate('review')).checkInstall).toBeNull();
    });

    it('Launch’s answer has the countdown, the launch check, the holders and By hand', async () => {
      const answer = launchAnswerSchema.parse(
        await (await t.get(`${base}/launch`, w.member)).json(),
      );
      expect(answer.countdown.kind).toBe('days');
      expect(answer.launchDate).toBe('2099-01-01');
      expect(answer.check).toMatchObject({ total: 3, open: 3, ready: false });
      expect(answer.check.runs).toEqual([
        {
          gateId: (await gate('review')).id,
          key: 'review',
          connector: 'app-store-connect',
          check: 'review-status',
          install: null,
        },
      ]);
      expect(answer.holders.map((entry) => entry.holder)).toEqual([
        { kind: 'user', id: w.ids.owner },
      ]);
      const groups = Object.fromEntries(
        answer.byHand.map((group) => [
          group.group,
          group.items.map((item) =>
            item.kind === 'post' ? `post:${item.id}` : `${item.kind}:${item.key}`,
          ),
        ]),
      );
      expect(groups).toEqual({
        now: ['card:APP-1', 'gate:privacy', 'listing:chrome-web-store'],
        date: ['gate:screens'],
        waiting: [],
      });
      // An agent reads gates with list_gates; Launch is a person's view.
      expect((await syncer.get(`${base}/launch`)).status).toBe(403);
    });

    it('By hand’s Done and Undo are the ordinary writes of the item: a card moves to Done and back', async () => {
      const done = await t.post(`/api/v1/cards/${cardId}/move`, { column: 'done' }, w.member);
      expect(done.status).toBe(200);
      const back = await t.post(`/api/v1/cards/${cardId}/move`, { column: 'todo' }, w.member);
      expect(back.status).toBe(200);
      const moved = (await eventsOf(t, 'acme')).filter(
        (event) => event.type === 'card.moved' && event.subject.id === cardId,
      );
      expect(moved.length).toBe(2);
    });

    it('a gate is set to Passed and back to the state it had; a pass: check gate is refused naming R16', async () => {
      const privacy = await gate('privacy');
      expect(
        (await t.post(`/api/v1/gates/${privacy.id}/state`, { state: 'passed' }, w.member)).status,
      ).toBe(200);
      expect(
        (await t.post(`/api/v1/gates/${privacy.id}/state`, { state: 'open' }, w.member)).status,
      ).toBe(200);
      expect((await gate('privacy')).state).toBe('open');
      const review = await t.post(
        `/api/v1/gates/${(await gate('review')).id}/state`,
        { state: 'passed' },
        w.member,
      );
      expect(review.status).toBe(409);
      expect((await errorOf(review)).rule).toBe('R16');
    });

    it('a person adds evidence with no result, which sets no state', async () => {
      const privacy = await gate('privacy');
      const response = await t.post(
        `/api/v1/gates/${privacy.id}/check`,
        { evidence: { text: 'Filled in, waiting for the store.' } },
        w.member,
      );
      expect(response.status).toBe(200);
      const after = await gate('privacy');
      expect(after.state).toBe('open');
      expect(after.evidence.at(-1)).toMatchObject({
        result: null,
        by: { kind: 'user', id: w.ids.member },
      });
    });

    it('a person’s Your turn has Gate and Listing lines, one line per listing, and the Launch count', async () => {
      const turn = turnAnswerSchema.parse(
        await (await t.get('/api/v1/workspaces/acme/turn?project=APP', w.owner)).json(),
      );
      const kinds = turn.lines.map((line) => `${line.kind}:${line.ref.key ?? ''}`).sort();
      expect(kinds).toEqual(
        expect.arrayContaining(['gate:privacy', 'gate:screens', 'listing:chrome-web-store']),
      );
      const listingLine = turn.lines.find((line) => line.kind === 'listing');
      expect(listingLine).toMatchObject({
        count: 2,
        context: { store: 'chrome' },
        turn: { holder: { can: 'listing.mark' }, reason: 'mark' },
      });
      expect(turn.counts.tabs.launch).toBe(
        turn.lines.filter((line) => line.tab === 'launch').length,
      );
      // A Reviewer sees the listing under "Anyone who may …", not as theirs.
      const reviewer = turnAnswerSchema.parse(
        await (
          await t.get('/api/v1/workspaces/acme/turn?project=APP&list=others', w.reviewer)
        ).json(),
      );
      expect(reviewer.lines.find((line) => line.kind === 'listing')?.group).toEqual({
        kind: 'anyone',
        action: 'listing.mark',
      });
      // A Tester gets no gate and no listing line.
      const tester = turnAnswerSchema.parse(
        await (await t.get('/api/v1/workspaces/acme/turn?project=APP', w.tester)).json(),
      );
      expect(tester.lines.filter((line) => line.tab === 'launch')).toEqual([]);
    });
  });

  describe('what no agent may do, on REST and MCP (R13, R16, R34)', () => {
    let held: Gate;

    beforeAll(async () => {
      // A sync that would weaken the human gate `privacy` is held.
      const weaker = gateText.replace(
        '- id: privacy\n- byHand: true',
        '- id: privacy\n- byHand: true\n- pass: agent',
      );
      const answer = await bodyOf<GateSyncResponse>(
        await syncer.post(`${base}/gates/sync`, {
          files: [{ path: '.turnkeel/gates/store.md', text: weaker }],
        }),
      );
      expect(answer.held).toEqual([{ key: 'privacy', change: 'pass', pass: 'agent' }]);
      held = await gate('privacy');
    });

    it('an agent cannot pass a human gate, confirm a held change or tick a row over REST', async () => {
      const answers = [
        await everything.post(`/api/v1/gates/${held.id}/state`, { state: 'passed' }),
        await everything.post(`/api/v1/gates/${held.id}/confirm-change`, {}),
        await everything.put(`/api/v1/listings/${listingId}/rows/name/done`, { done: false }),
      ];
      for (const answer of answers) {
        expect(answer.status).toBe(403);
        expect((await errorOf(answer)).rule).toBe('R13');
      }
      expect(await gate('privacy')).toMatchObject({ state: 'open', pass: 'human' });
    });

    it('an agent’s check on a gate with a held change is evidence only, and says it needs a person', async () => {
      const response = await everything.post(`${base}/gates/privacy/check`, {
        result: 'pass',
        evidence: { text: 'Done, I think' },
      });
      expect(await response.json()).toMatchObject({ stateChanged: false, needsHuman: true });
      expect((await gate('privacy')).state).toBe('open');
    });

    it('over MCP no tool passes a gate, confirms a held change or ticks a row, and check_gate on a human gate needs a human', async () => {
      const rpc = (method: string, params: unknown) =>
        t.request('POST', '/mcp', {
          json: { jsonrpc: '2.0', id: 1, method, params },
          headers: {
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2025-06-18',
            authorization: `Bearer ${everything.value}`,
          },
        });
      const list = (await (await rpc('tools/list', {})).json()) as {
        result: { tools: { name: string }[] };
      };
      const names = list.result.tools.map((tool) => tool.name);
      expect(names).toEqual(expect.arrayContaining(['check_gate', 'list_gates']));
      for (const name of names) expect(name).not.toMatch(/pass|confirm|mark|tick|listing/);
      const called = (await (
        await rpc('tools/call', {
          name: 'check_gate',
          arguments: {
            gate: 'screens',
            result: 'pass',
            evidence: { text: 'Uploaded all five sizes' },
          },
        })
      ).json()) as {
        result: { structuredContent?: { needsHuman?: boolean; stateChanged?: boolean } };
      };
      expect(called.result.structuredContent).toMatchObject({
        needsHuman: true,
        stateChanged: false,
      });
      expect((await gate('screens')).state).toBe('open');
      const listed = (await (
        await rpc('tools/call', { name: 'list_gates', arguments: {} })
      ).json()) as {
        result: { structuredContent?: { items: { key: string; heldChange: unknown }[] } };
      };
      expect(
        listed.result.structuredContent?.items.find((one) => one.key === 'privacy')?.heldChange,
      ).not.toBeNull();
    });

    it('a person who may pass gates confirms the held change', async () => {
      const response = await t.post(`/api/v1/gates/${held.id}/confirm-change`, {}, w.member);
      expect(response.status).toBe(200);
      expect(await gate('privacy')).toMatchObject({ pass: 'agent', heldChange: null });
    });
  });
});
