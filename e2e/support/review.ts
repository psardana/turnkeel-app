import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { callFrom, uniqueKey } from './cards.ts';
import type { Call } from './seed.ts';
import { callAsAgent } from './testing.ts';

/**
 * Assets and posts for the browser tests of Review, made through the
 * REST API: an agent with a token proposes the assets and changes them, as `propose_asset`
 * does, and the local owner decides, writes notes and posts. Two projects: one in English
 * and German without an outbound webhook, and one with a `webhook-publisher` install,
 * whose address is under `.invalid` and so never resolves. No post of that project is
 * approved and due, so the publishing job sends nothing. The names are made up for the
 * tests; they are not the demo's content.
 */

/** What the seeding calls: the owner's session, an agent's token, and a PUT of bytes. */
export interface ReviewApi {
  call: Call;
  agent: (token: string) => Call;
  /** PUTs bytes to an upload address, which the declaration of a file gave. */
  put: (url: string, headers: Record<string, string>, bytes: Buffer) => Promise<void>;
}

/** A picture of a phone screen, `width` by `height`, in PNG: a ground, a headline band and rows. */
export function phonePng(width: number, height: number, ground: number[], band: number[]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const inBand = y > height * 0.1 && y < height * 0.16 && x > width * 0.15 && x < width * 0.85;
      const inRow =
        x > width * 0.1 &&
        x < width * 0.9 &&
        [0.25, 0.4, 0.55, 0.7].some((top) => y > height * top && y < height * (top + 0.1));
      const colour = inBand ? band : inRow ? ground.map((value) => value - 18) : ground;
      row[1 + x * 3] = colour[0]!;
      row[2 + x * 3] = colour[1]!;
      row[3 + x * 3] = colour[2]!;
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface SeededReview {
  workspace: string;
  project: { id: string; key: string; name: string };
  /** The project with the outbound webhook. */
  webhookProject: { id: string; key: string };
  agent: { id: string; name: string; call: Call };
  me: { id: string };
  assets: Record<
    'approved' | 'needsOk' | 'changed' | 'redone' | 'graphic' | 'text',
    { id: string; key: string; title: string }
  >;
  posts: Record<
    'pdf' | 'thread' | 'poll' | 'byHand' | 'skipped' | 'webhook',
    { id: string; title: string }
  >;
  /** Proposes `screenshot-3` again with a new German picture, as the agent. */
  changeGerman: () => Promise<void>;
}

const DAY = 24 * 60 * 60 * 1000;

/** A time some days from now at 09:00 UTC, as the server keeps a time. */
export function daysFromNow(days: number): string {
  const date = new Date(Date.now() + days * DAY);
  date.setUTCHours(9, 0, 0, 0);
  return date.toISOString();
}

/** A date some days from today, in UTC. */
export function dateFromNow(days: number): string {
  return new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
}

export async function seedReview(
  api: ReviewApi,
  key = uniqueKey(),
  workspace = 'my-workspace',
  /** Install the outbound webhook on the second project; a server without a secrets key cannot. */
  withWebhook = true,
): Promise<SeededReview> {
  const { call } = api;
  const project = (await call('POST', `/workspaces/${workspace}/projects`, {
    name: `Notes ${key}`,
    key,
    slug: key.toLowerCase(),
    kind: 'app',
    locales: ['en', 'de'],
  })) as { id: string; key: string; name: string };
  const webhookKey = `W${key.slice(1)}`;
  const webhookProject = (await call('POST', `/workspaces/${workspace}/projects`, {
    name: `Hooks ${webhookKey}`,
    key: webhookKey,
    slug: webhookKey.toLowerCase(),
    kind: 'web',
    locales: ['en'],
  })) as { id: string; key: string };
  if (withWebhook)
    await call('POST', `/workspaces/${workspace}/connectors`, {
      connector: 'webhook-publisher',
      name: 'scheduler',
      project: webhookProject.key,
      settings: { url: 'https://scheduler.example.invalid/turnkeel' },
      secrets: { signingSecret: 'a-signing-secret-of-the-tests' },
    });
  const me = (await call('GET', '/me')) as { user: { id: string } };
  const agentRow = (await call('POST', `/workspaces/${workspace}/agents`, {
    name: `builder-${key.toLowerCase()}`,
    kind: 'claude-code',
  })) as { id: string; name: string };
  const token = (await call('POST', `/agents/${agentRow.id}/tokens`, {
    name: 'Review',
    scopes: ['assets:read', 'assets:propose', 'posts:read', 'posts:write'],
    projectIds: [project.id],
  })) as { value: string };
  const agent = api.agent(token.value);
  const base = `/workspaces/${workspace}/projects/${key}`;

  /** Uploads a picture as the agent, in the three calls of the files API, and answers its id. */
  const upload = async (name: string, ground: number[], band: number[], wide = false) => {
    const bytes = wide ? phonePng(512, 250, ground, band) : phonePng(195, 422, ground, band);
    const declared = (await agent('POST', `${base}/files`, {
      name,
      mime: 'image/png',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      purpose: 'asset_variant',
    })) as { fileId: string; upload: { url: string; headers: Record<string, string> } };
    await api.put(declared.upload.url, declared.upload.headers, bytes);
    await agent('POST', `/files/${declared.fileId}/complete`, {});
    return declared.fileId;
  };
  const light = [250, 250, 250];
  const dark = [32, 32, 36];
  const ink = [24, 24, 27];
  const teal = [15, 118, 110];

  const propose = async (
    assetKey: string,
    body: {
      title: string;
      group: string;
      groupTitle: string;
      kind: string;
      note?: string;
      variants: unknown[];
    },
  ) =>
    (await agent('PUT', `${base}/assets/${assetKey}`, body)) as {
      asset: { id: string; key: string; title: string };
    };
  const screens = { group: 'appstore', groupTitle: 'App Store screenshots', kind: 'image' };

  const approved = await propose('screenshot-1', {
    ...screens,
    title: 'Screenshot 1: Your notes',
    variants: [
      { locale: 'en', fileId: await upload('notes-en.png', light, ink) },
      { locale: 'de', fileId: await upload('notes-de.png', light, ink) },
    ],
  });
  const needsOk = await propose('screenshot-2', {
    ...screens,
    title: 'Screenshot 2: Export as PDF',
    note: 'The German headline is one word longer; the font is one step smaller so it fits.',
    variants: [
      { locale: 'en', fileId: await upload('pdf-en.png', light, teal) },
      { locale: 'de', fileId: await upload('pdf-de.png', light, teal) },
    ],
  });
  const searchEn = await upload('search-en.png', light, ink);
  const changed = await propose('screenshot-3', {
    ...screens,
    title: 'Screenshot 3: Search',
    variants: [
      { locale: 'en', fileId: searchEn },
      { locale: 'de', fileId: await upload('search-de.png', light, ink) },
    ],
  });
  const darkEn = await upload('dark-en.png', dark, light);
  const redone = await propose('screenshot-4', {
    ...screens,
    title: 'Screenshot 4: Dark mode',
    variants: [
      { locale: 'en', fileId: darkEn },
      { locale: 'de', fileId: await upload('dark-de.png', dark, light) },
    ],
  });
  const graphic = await propose('feature-graphic', {
    group: 'play',
    groupTitle: 'Google Play',
    kind: 'image',
    title: 'Feature graphic',
    variants: [{ locale: 'en', fileId: await upload('graphic-en.png', teal, light, true) }],
  });
  const text = await propose('short-description', {
    group: 'play',
    groupTitle: 'Google Play',
    kind: 'text',
    title: 'Short description',
    variants: [{ locale: 'en', text: 'Write, export and share your notes.' }],
  });

  // The owner approves two screenshots and asks for changes on one; the agent redoes it.
  await call('POST', `/assets/${approved.asset.id}/decision`, { status: 'approved' });
  await call('POST', `/assets/${changed.asset.id}/decision`, { status: 'approved' });
  await call('POST', `/assets/${redone.asset.id}/decision`, { status: 'changes' });
  await call('PUT', `/assets/${redone.asset.id}/note`, {
    text: 'The text is too small on the German one.',
  });
  await propose('screenshot-4', {
    ...screens,
    title: 'Screenshot 4: Dark mode',
    variants: [
      { locale: 'en', fileId: darkEn },
      { locale: 'de', fileId: await upload('dark-de-2.png', dark, teal) },
    ],
  });
  const changeGerman = async () => {
    await propose('screenshot-3', {
      ...screens,
      title: 'Screenshot 3: Search',
      variants: [
        { locale: 'en', fileId: searchEn },
        { locale: 'de', fileId: await upload('search-de-2.png', light, teal) },
      ],
    });
  };

  // Posts: none of them is sent, because this project has no outbound webhook.
  const post = async (body: Record<string, unknown>, by: Call = call) =>
    (await by('POST', `${base}/posts`, body)) as {
      post: { id: string; title: string; rev: number };
    };
  const pdf = await post(
    {
      title: 'Export any note as a PDF',
      channel: 'X',
      text: 'Open a note, choose Share, then Export as PDF.',
      scheduledAt: daysFromNow(2),
      status: 'needs_ok',
      assetId: needsOk.asset.id,
    },
    agent,
  );
  const thread = await post({
    title: 'Launch thread',
    channel: 'LinkedIn',
    text: 'Our notes app is out today.',
    thread: ['Write, export and share your notes.', 'Search looks inside every note.'],
    plannedAt: dateFromNow(20),
    plannedNote: 'on launch day',
  });
  const poll = await post({
    title: 'Which export format next?',
    channel: 'X',
    text: 'Which export format should we add next?',
    poll: ['PDF', 'Word', 'Markdown'],
    scheduledAt: daysFromNow(4),
    status: 'needs_ok',
  });
  await call('POST', `/posts/${poll.post.id}/approve`, { rev: poll.post.rev });
  const byHand = await post({
    title: 'Post on the forum',
    channel: 'Forum',
    text: 'The app is out. Notes export to PDF.',
    manual: true,
    how: 'Post it in the announcements board.',
    plannedAt: dateFromNow(8),
    status: 'needs_ok',
  });
  await call('POST', `/posts/${byHand.post.id}/approve`, { rev: byHand.post.rev });
  const skipped = await post({
    title: 'Search inside notes',
    channel: 'Mastodon',
    text: 'Search now looks inside every note.',
  });
  await call('POST', `/posts/${skipped.post.id}/skip`, {});
  const webhook = (await call(
    'POST',
    `/workspaces/${workspace}/projects/${webhookProject.key}/posts`,
    {
      title: 'Dark mode is here',
      channel: 'Instagram',
      text: 'Dark mode is here. Turn it on in Settings.',
      scheduledAt: daysFromNow(30),
      status: 'needs_ok',
    },
  )) as { post: { id: string; title: string } };

  const brief = (view: { asset: { id: string; key: string; title: string } }) => ({
    id: view.asset.id,
    key: view.asset.key,
    title: view.asset.title,
  });
  const postBrief = (view: { post: { id: string; title: string } }) => ({
    id: view.post.id,
    title: view.post.title,
  });
  return {
    workspace,
    project: { id: project.id, key: project.key, name: project.name },
    webhookProject: { id: webhookProject.id, key: webhookProject.key },
    agent: { id: agentRow.id, name: agentRow.name, call: agent },
    me: { id: me.user.id },
    assets: {
      approved: brief(approved),
      needsOk: brief(needsOk),
      changed: brief(changed),
      redone: brief(redone),
      graphic: brief(graphic),
      text: brief(text),
    },
    posts: {
      pdf: postBrief(pdf),
      thread: postBrief(thread),
      poll: postBrief(poll),
      byHand: postBrief(byHand),
      skipped: postBrief(skipped),
      webhook: postBrief(webhook),
    },
    changeGerman,
  };
}

/** The seeding with the page's session, as the browser tests run it. */
export function seedReviewFrom(page: Page, key?: string): Promise<SeededReview> {
  const origin = () => new URL(page.url()).origin;
  return seedReview(
    {
      call: callFrom(page),
      agent: (token) => callAsAgent(page, token),
      put: async (url, headers, bytes) => {
        const response = await page.request.fetch(new URL(url, origin()).toString(), {
          method: 'PUT',
          headers,
          data: bytes,
        });
        if (!response.ok()) throw new Error(`The upload answered ${response.status()}.`);
      },
    },
    key,
  );
}
