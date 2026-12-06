import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { testEngines } from '@turnkeel/db/testing';
import {
  agentAssetListSchema,
  agentAssetViewSchema,
  assetViewSchema,
  type Agent,
  type AssetView,
  type DeclareFileResponse,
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

/** A 1 by 1 PNG. */
const png = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
  'hex',
);

/** A PNG of one colour, `width` by 1, so each width is another file with another sha256. */
function makePng(width: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(1, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(0, 9);
  const raw = Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x80)]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Assets and files through the API. */
describe.each(testEngines)('assets and files on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let proposer: AgentClient;
  let view: AssetView;

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'designer', 'script');
    proposer = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['assets:propose', 'assets:read'], [w.app.id]),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const propose = (variants: unknown[], extra: Record<string, unknown> = {}) =>
    proposer.put('/api/v1/workspaces/acme/projects/APP/assets/store-subtitle', {
      title: 'Store subtitle',
      group: 'store-text',
      groupTitle: 'Store text',
      kind: 'text',
      variants,
      ...extra,
    });

  /** The three calls of an upload, as an agent or the CLI makes them. */
  async function upload(client: AgentClient, bytes: Buffer, purpose: string) {
    const declared = await client.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'shot.png',
      mime: 'image/png',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      purpose,
    });
    if (declared.status !== 201) return { declared, fileId: null as string | null };
    const body = await bodyOf<DeclareFileResponse>(declared);
    const url = new URL(body.upload.url);
    const stored = await t.runtime.app.request(
      new URL(`${url.pathname}${url.search}`, t.base).toString(),
      {
        method: 'PUT',
        headers: body.upload.headers,
        body: bytes,
      },
    );
    return {
      declared,
      fileId: body.fileId,
      stored,
      complete: () => client.post(`/api/v1/files/${body.fileId}/complete`, {}),
    };
  }

  it('an agent proposes an asset; a new group is made with it, in the same request', async () => {
    const response = await propose([
      { locale: 'en', text: 'Hand work over' },
      { locale: 'de', text: 'Arbeit übergeben' },
    ]);
    expect(response.status).toBe(200);
    const body = agentAssetViewSchema.parse(await response.json());
    expect(body).toMatchObject({
      status: 'waiting',
      asset: { title: 'Store subtitle', proposedBy: { kind: 'agent', id: bot.id } },
    });
    const list = await bodyOf<{ items: unknown[] }>(
      await t.get('/api/v1/workspaces/acme/projects/app/assets', w.owner),
    );
    view = assetViewSchema.parse(list.items[0]);
    const events = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'asset.proposed' || event.type === 'asset_group.changed',
    );
    expect(events.map((event) => event.type).sort()).toEqual([
      'asset.proposed',
      'asset_group.changed',
    ]);
    expect(new Set(events.map((event) => event.requestId)).size).toBe(1);
  });

  it('an agent cannot decide an asset or write a reviewer’s note; a Member cannot decide (R7)', async () => {
    const decide = await proposer.post(`/api/v1/assets/${view.asset.id}/decision`, {
      status: 'approved',
    });
    expect(decide.status).toBe(403);
    expect((await errorOf(decide)).rule).toBe('R14');
    expect(
      (await errorOf(await proposer.put(`/api/v1/assets/${view.asset.id}/note`, { text: 'x' })))
        .rule,
    ).toBe('R14');
    expect(
      (
        await errorOf(
          await t.post(
            `/api/v1/assets/${view.asset.id}/decision`,
            { status: 'approved' },
            w.member,
          ),
        )
      ).rule,
    ).toBe('R7');
    const denied = (await eventsOf(t, 'acme')).filter((event) => event.type === 'access.denied');
    expect(denied.some((event) => event.data.rule === 'R14')).toBe(true);
  });

  it('an approval counts for the versions it was given on; a changed text or a new locale undoes it', async () => {
    const approved = await bodyOf<AssetView>(
      await t.post(`/api/v1/assets/${view.asset.id}/decision`, { status: 'approved' }, w.reviewer),
    );
    expect(approved).toMatchObject({
      status: 'approved',
      decision: { versions: { en: 1, de: 1 } },
    });
    // The same content again changes nothing.
    const before = (await eventsOf(t, 'acme')).length;
    await propose([
      { locale: 'en', text: 'Hand work over' },
      { locale: 'de', text: 'Arbeit übergeben' },
    ]);
    expect((await eventsOf(t, 'acme')).length).toBe(before);
    const changed = agentAssetViewSchema.parse(
      await (
        await propose([
          { locale: 'en', text: 'Hand work on' },
          { locale: 'de', text: 'Arbeit übergeben' },
        ])
      ).json(),
    );
    expect(changed).toMatchObject({ status: 'waiting', changedSinceDecision: true });
    expect(changed.variants.find((one) => one.locale === 'en')?.version).toBe(2);
    await t.post(`/api/v1/assets/${view.asset.id}/decision`, { status: 'approved' }, w.reviewer);
    const added = await bodyOf<AssetView>(
      await propose([
        { locale: 'en', text: 'Hand work on' },
        { locale: 'de', text: 'Arbeit übergeben' },
        { locale: 'fr', text: 'Passer le travail' },
      ]),
    );
    expect(added.status).toBe('waiting');
  });

  it('Needs changes waits on the proposer: read_reviews and whose_turn show it to the agent, with notes wrapped', async () => {
    await t.post(`/api/v1/assets/${view.asset.id}/decision`, { status: 'changes' }, w.reviewer);
    await t.put(`/api/v1/assets/${view.asset.id}/note`, { text: 'Shorter, please.' }, w.reviewer);
    const reviews = agentAssetListSchema.parse(
      await (
        await proposer.get('/api/v1/workspaces/acme/projects/APP/assets?status=changes')
      ).json(),
    );
    expect(reviews.items).toHaveLength(1);
    expect(reviews.items[0]!.notes[0]?.text).toMatchObject({
      kind: 'human_text',
      by: 'Rex Reviewer (reviewer)',
      text: 'Shorter, please.',
    });
    const turn = await bodyOf<{ lines: { kind: string; turn: { reason: string } }[] }>(
      await proposer.get('/api/v1/workspaces/acme/turn'),
    );
    expect(turn.lines.some((line) => line.kind === 'asset' && line.turn.reason === 'changes')).toBe(
      true,
    );
  });

  it('an agent cannot archive an asset; a Member can', async () => {
    expect(
      (await errorOf(await proposer.post(`/api/v1/assets/${view.asset.id}/archive`, {}))).rule,
    ).toBe('R39');
    // No scope names asset_group.write: an agent changes no group.
    expect(
      (await errorOf(await proposer.patch(`/api/v1/asset-groups/${view.group.id}`, { title: 'x' })))
        .rule,
    ).toBe('R13');
  });

  it('an upload: declared, PUT, completed; then a variant takes it (R47)', async () => {
    const image = await upload(proposer, png, 'asset_variant');
    expect(image.declared.status).toBe(201);
    expect(image.stored?.status).toBe(200);
    // A file that is not ready is refused.
    const early = await proposer.put('/api/v1/workspaces/acme/projects/APP/assets/icon', {
      title: 'Icon',
      group: 'icons',
      kind: 'image',
      variants: [{ locale: 'en', fileId: image.fileId }],
    });
    expect(early.status).toBe(422);
    expect((await errorOf(early)).code).toBe('file_not_ready');
    const done = await image.complete!();
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ width: 1, height: 1, bytes: png.length });
    const uploaded = (await eventsOf(t, 'acme')).filter((event) => event.type === 'file.uploaded');
    expect(uploaded).toHaveLength(1);
    const icon = await bodyOf<AssetView>(
      await proposer.put('/api/v1/workspaces/acme/projects/APP/assets/icon', {
        title: 'Icon',
        group: 'icons',
        kind: 'image',
        variants: [{ locale: 'en', fileId: image.fileId }],
      }),
    );
    expect(icon.variants[0]).toMatchObject({ fileId: image.fileId, width: 1, height: 1 });
  });

  it('a token uploads only for the purpose of its scope, and never post media', async () => {
    const wrong = await upload(proposer, png, 'gate_evidence');
    expect(wrong.declared.status).toBe(403);
    expect((await errorOf(wrong.declared)).rule).toBe('R47');
    expect((await errorOf((await upload(proposer, png, 'post_media')).declared)).rule).toBe('R47');
  });

  it('file_not_usable for a file of another purpose, and for one another principal uploaded', async () => {
    // A file the same agent uploaded as gate evidence is not an asset variant.
    const checker = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['gates:check', 'assets:propose'], [w.app.id]),
    );
    const evidence = await upload(checker, makePng(4), 'gate_evidence');
    await evidence.complete!();
    const wrongPurpose = await checker.put('/api/v1/workspaces/acme/projects/APP/assets/r47', {
      title: 'R47',
      group: 'r47',
      kind: 'image',
      variants: [{ locale: 'en', fileId: evidence.fileId }],
    });
    expect(wrongPurpose.status).toBe(422);
    expect((await errorOf(wrongPurpose)).code).toBe('file_not_usable');
    // A file another agent uploaded, attached to nothing, is not this agent's to use.
    const otherAgent = await makeAgent(t, w.owner, 'other-designer', 'script');
    const stranger = asAgent(
      t,
      await makeToken(t, w.owner, otherAgent.id, ['assets:propose'], [w.app.id]),
    );
    const mine = await upload(stranger, makePng(5), 'asset_variant');
    await mine.complete!();
    const other = await checker.put('/api/v1/workspaces/acme/projects/APP/assets/r47', {
      title: 'R47',
      group: 'r47',
      kind: 'image',
      variants: [{ locale: 'en', fileId: mine.fileId }],
    });
    expect(other.status).toBe(422);
    expect((await errorOf(other)).code).toBe('file_not_usable');
  });

  it('a token has at most 50 uploads that are not complete', async () => {
    const busy = asAgent(t, await makeToken(t, w.owner, bot.id, ['assets:propose'], [w.app.id]));
    const declare = (index: number) =>
      busy.post('/api/v1/workspaces/acme/projects/APP/files', {
        name: `shot-${index}.png`,
        mime: 'image/png',
        bytes: png.length,
        sha256: createHash('sha256').update(png).digest('hex'),
        purpose: 'asset_variant',
      });
    for (let index = 0; index < 50; index += 1) expect((await declare(index)).status).toBe(201);
    const refused = await declare(50);
    expect(refused.status).toBe(429);
    expect((await errorOf(refused)).code).toBe('too_many_requests');
    // Another token of the same agent has its own count.
    expect((await upload(proposer, png, 'asset_variant')).declared.status).toBe(201);
  });

  it('a download of a file with a name that is not ASCII names it with filename*', async () => {
    const declared = await proposer.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'Größe ä.png',
      mime: 'image/png',
      bytes: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
      purpose: 'asset_variant',
    });
    const body = await bodyOf<DeclareFileResponse>(declared);
    const url = new URL(body.upload.url);
    await t.runtime.app.request(new URL(`${url.pathname}${url.search}`, t.base).toString(), {
      method: 'PUT',
      headers: body.upload.headers,
      body: png,
    });
    await proposer.post(`/api/v1/files/${body.fileId}/complete`, {});
    const download = await proposer.get(`/api/v1/files/${body.fileId}`);
    const location = new URL(download.headers.get('location')!);
    const file = await t.runtime.app.request(
      new URL(`${location.pathname}${location.search}`, t.base).toString(),
    );
    expect(file.headers.get('content-disposition')).toContain(
      `filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%C3%A4.png`,
    );
  });

  it('a PUT of a local file without Content-Length is cut at the declared size', async () => {
    const declared = await proposer.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'shot.png',
      mime: 'image/png',
      bytes: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
      purpose: 'asset_variant',
    });
    const body = await bodyOf<DeclareFileResponse>(declared);
    const url = new URL(body.upload.url);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 8 * 1024 * 1024) return controller.close();
        sent += 64 * 1024;
        controller.enqueue(new Uint8Array(64 * 1024).fill(1));
      },
    });
    const headers = Object.fromEntries(
      Object.entries(body.upload.headers).filter(
        ([name]) => name.toLowerCase() !== 'content-length',
      ),
    );
    const put = await t.runtime.app.request(
      new URL(`${url.pathname}${url.search}`, t.base).toString(),
      { method: 'PUT', headers, body: stream, duplex: 'half' },
    );
    expect(put.status).toBe(422);
    expect(sent).toBeLessThan(1024 * 1024);
    expect((await proposer.post(`/api/v1/files/${body.fileId}/complete`, {})).status).toBe(422);
  });

  it('a checksum that does not match is refused at completion, and the size limit is 413', async () => {
    const declared = await proposer.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'big.png',
      mime: 'image/png',
      bytes: 200 * 1024 * 1024,
      sha256: 'a'.repeat(64),
      purpose: 'asset_variant',
    });
    expect(declared.status).toBe(413);
    const liar = await proposer.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'x.png',
      mime: 'image/png',
      bytes: png.length,
      sha256: 'b'.repeat(64),
      purpose: 'asset_variant',
    });
    const body = await bodyOf<DeclareFileResponse>(liar);
    const url = new URL(body.upload.url);
    const put = await t.runtime.app.request(
      new URL(`${url.pathname}${url.search}`, t.base).toString(),
      {
        method: 'PUT',
        headers: body.upload.headers,
        body: png,
      },
    );
    expect(put.status).toBe(422);
    expect((await proposer.post(`/api/v1/files/${body.fileId}/complete`, {})).status).toBe(422);
  });

  it('a file is read through an item the reader may read, and a file attached to nothing by its uploader alone', async () => {
    const lonely = await upload(proposer, png, 'asset_variant');
    await lonely.complete!();
    expect((await t.get(`/api/v1/files/${lonely.fileId}`, w.owner)).status).toBe(404);
    expect((await proposer.get(`/api/v1/files/${lonely.fileId}`)).status).toBe(302);
    const attached = (
      await bodyOf<{ items: AssetView[] }>(
        await t.get('/api/v1/workspaces/acme/projects/app/assets', w.viewer),
      )
    ).items
      .flatMap((item) => item.variants)
      .find((variant) => variant.fileId !== null);
    const download = await t.get(`/api/v1/files/${attached!.fileId}`, w.viewer);
    expect(download.status).toBe(302);
    const location = new URL(download.headers.get('location')!);
    const file = await t.runtime.app.request(
      new URL(`${location.pathname}${location.search}`, t.base).toString(),
    );
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(png);
    // A Tester reads no asset, so not its file either.
    expect((await t.get(`/api/v1/files/${attached!.fileId}`, w.tester)).status).toBe(404);
  });
  describe('an approval holds for the content it was given on, never for a reused version', () => {
    const proposeAt = (key: string, kind: 'text' | 'image', variants: unknown[]) =>
      proposer.put(`/api/v1/workspaces/acme/projects/APP/assets/${key}`, {
        title: `Asset ${key}`,
        group: 'r21',
        kind,
        variants,
      });
    const approve = async (id: string) =>
      bodyOf<AssetView>(
        await t.post(`/api/v1/assets/${id}/decision`, { status: 'approved' }, w.reviewer),
      );
    const statusOf = async (key: string) => {
      const list = await bodyOf<{ items: AssetView[] }>(
        await t.get(`/api/v1/workspaces/acme/projects/app/assets?asset=${key}`, w.owner),
      );
      return list.items[0]!;
    };

    it('approve en, replace it with fr, add en again with new text: not approved', async () => {
      const first = await bodyOf<AssetView>(
        await proposeAt('r21-swap', 'text', [{ locale: 'en', text: 'Seen and approved' }]),
      );
      expect((await approve(first.asset.id)).status).toBe('approved');
      await proposeAt('r21-swap', 'text', [{ locale: 'fr', text: 'Remplacé' }]);
      await proposeAt('r21-swap', 'text', [{ locale: 'en', text: 'Never seen by anyone' }]);
      const now = await statusOf('r21-swap');
      expect(now).toMatchObject({ status: 'waiting', changedSinceDecision: true });
      // The version of en is not 1 again: a number is never given twice on one asset.
      expect(now.variants[0]!.version).toBeGreaterThan(2);
      expect(now.decision?.hashes).toEqual({
        en: createHash('sha256').update('Seen and approved', 'utf8').digest('hex'),
      });
    });

    it('one locale of several: de removed and added again with new text undoes the approval', async () => {
      const first = await bodyOf<AssetView>(
        await proposeAt('r21-one', 'text', [
          { locale: 'en', text: 'Same in English' },
          { locale: 'de', text: 'Gesehen' },
        ]),
      );
      await approve(first.asset.id);
      await proposeAt('r21-one', 'text', [{ locale: 'en', text: 'Same in English' }]);
      await proposeAt('r21-one', 'text', [
        { locale: 'en', text: 'Same in English' },
        { locale: 'de', text: 'Nie gesehen' },
      ]);
      expect(await statusOf('r21-one')).toMatchObject({ status: 'waiting' });
    });

    it('file variants: another file for en is a change, and the same bytes uploaded again are not', async () => {
      const a = await upload(proposer, makePng(2), 'asset_variant');
      await a.complete!();
      const first = await bodyOf<AssetView>(
        await proposeAt('r21-file', 'image', [{ locale: 'en', fileId: a.fileId }]),
      );
      await approve(first.asset.id);

      // The same bytes, uploaded again, are the same content: nothing changes and the
      // variant keeps the file it had (7.2).
      const again = await upload(proposer, makePng(2), 'asset_variant');
      await again.complete!();
      const before = (await eventsOf(t, 'acme')).length;
      const same = await bodyOf<AssetView>(
        await proposeAt('r21-file', 'image', [{ locale: 'en', fileId: again.fileId }]),
      );
      expect(same.variants[0]).toMatchObject({ fileId: a.fileId, version: 1 });
      expect((await eventsOf(t, 'acme')).length).toBe(before);
      expect((await statusOf('r21-file')).status).toBe('approved');

      const b = await upload(proposer, makePng(3), 'asset_variant');
      await b.complete!();
      await proposeAt('r21-file', 'image', [{ locale: 'fr', fileId: a.fileId }]);
      await proposeAt('r21-file', 'image', [{ locale: 'en', fileId: b.fileId }]);
      const now = await statusOf('r21-file');
      expect(now).toMatchObject({ status: 'waiting', changedSinceDecision: true });
      expect(now.decision?.hashes).toEqual({
        en: createHash('sha256').update(makePng(2)).digest('hex'),
      });
    });
  });
});
