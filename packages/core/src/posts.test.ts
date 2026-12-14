import {
  POST_UNPOST_WINDOW_MS,
  postStatuses,
  type AgentScope,
  type PostStatus,
  type ProjectRole,
  type Ref,
  type WorkspaceRole,
} from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  byHandGroupsOf,
  can,
  canReadEvent,
  cardLookup,
  draftSourceOf,
  editResetsApproval,
  personPrincipal,
  postAsk,
  postChanges,
  postEditable,
  postMoveTarget,
  postTurn,
  readyToSend,
  sentByJob,
  turnCounts,
  turnLines,
  unpostAllowed,
  type AgentPrincipal,
  type AssetLineItem,
  type PostFields,
  type PostLineItem,
  type PostMove,
  type Principal,
} from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const today = '2026-11-12';
const viewerId = '33333333-3333-4333-8333-333333333333';
const me: Ref = { kind: 'user', id: viewerId };
const sam: Ref = { kind: 'user', id: '44444444-4444-4444-8444-444444444444' };
const bot: Ref = { kind: 'agent', id: '55555555-5555-4555-8555-555555555555' };

let made = 0;
const id = () => `00000000-0000-4000-8000-${String((made += 1)).padStart(12, '0')}`;

function person(role: WorkspaceRole | null, projectRoles: Record<string, ProjectRole> = {}) {
  return personPrincipal({
    userId: viewerId,
    memberships: [{ workspaceId: ws, role, projectRoles }],
  });
}

function agent(scopes: AgentScope[]): AgentPrincipal {
  return {
    kind: 'agent',
    agentId: bot.id,
    tokenId: '66666666-6666-4666-8666-666666666666',
    workspaceId: ws,
    scopes,
    projectIds: [p1],
    workspaceWide: false,
  };
}

function post(fields: Partial<PostLineItem> = {}): PostLineItem {
  return {
    id: id(),
    projectId: p1,
    title: `Post ${made}`,
    channel: 'X',
    status: 'needs_ok',
    manual: false,
    publisher: false,
    scheduledAt: null,
    plannedAt: null,
    plannedNote: null,
    updatedBy: { kind: 'agent', id: bot.id },
    updatedAt: `2026-11-11T10:${String(made % 60).padStart(2, '0')}:00.000Z`,
    approvedBy: null,
    approvedAt: null,
    ...fields,
  };
}

describe('whose turn a post is', () => {
  it('needs an OK from anyone who may approve posts, Mark posted from anyone who may mark it, and Try again from an approver', () => {
    expect(postTurn({ status: 'needs_ok', manual: false, publisher: true })).toEqual({
      holder: { can: 'post.approve' },
      reason: 'approve',
    });
    // Approved: a person marks it posted when it is manual or there is no outbound webhook…
    expect(postTurn({ status: 'approved', manual: true, publisher: true })).toEqual({
      holder: { can: 'post.send' },
      reason: 'send',
    });
    expect(postTurn({ status: 'approved', manual: false, publisher: false })).toEqual({
      holder: { can: 'post.send' },
      reason: 'send',
    });
    // …and nobody's turn when the job will send it.
    expect(postTurn({ status: 'approved', manual: false, publisher: true }).reason).toBe('none');
    expect(postTurn({ status: 'failed', manual: false, publisher: true })).toEqual({
      holder: { can: 'post.approve' },
      reason: 'retry',
    });
    for (const status of ['draft', 'sending', 'posted', 'skipped'] as const) {
      expect(postTurn({ status, manual: false, publisher: false }).reason).toBe('none');
    }
  });

  it('says what a line asks: an OK, Mark posted or Try again', () => {
    expect(postAsk(postTurn({ status: 'needs_ok', manual: false, publisher: false }))).toBe(
      'approve',
    );
    expect(postAsk(postTurn({ status: 'approved', manual: true, publisher: false }))).toBe(
      'mark_posted',
    );
    expect(postAsk(postTurn({ status: 'failed', manual: false, publisher: true }))).toBe(
      'try_again',
    );
    expect(postAsk(postTurn({ status: 'draft', manual: false, publisher: true }))).toBeNull();
  });
});

describe('the table of every allowed change of status', () => {
  const moves: PostMove[] = [
    'submit',
    'approve',
    'unapprove',
    'skip',
    'restore',
    'posted',
    'unpost',
  ];
  const by = (
    status: PostStatus,
    extra: Partial<{ manual: boolean; publisher: boolean; approvedBy: Ref | null }> = {},
  ) => ({
    status,
    manual: false,
    publisher: false,
    approvedBy: status === 'approved' || status === 'failed' ? sam : null,
    ...extra,
  });

  /** Every row of the table, and nothing else (a person's moves; the job's are below). */
  const allowed: Record<PostStatus, Partial<Record<PostMove, PostStatus>>> = {
    draft: { submit: 'needs_ok', skip: 'skipped' },
    needs_ok: { approve: 'approved', skip: 'skipped' },
    approved: { unapprove: 'needs_ok', posted: 'posted', skip: 'skipped' },
    sending: {},
    posted: { unpost: 'approved' },
    skipped: { restore: 'needs_ok' },
    failed: { approve: 'approved', posted: 'posted', skip: 'skipped' },
  };

  it.each(postStatuses)(
    'from %s, only the changes of the table are allowed; anything else is refused (409)',
    (status) => {
      for (const move of moves) {
        expect(postMoveTarget(move, by(status)), `${status} ${move}`).toBe(
          allowed[status][move] ?? null,
        );
      }
    },
  );

  it('Mark posted needs an approved post that a person posts, or a failed one that still carries its approval', () => {
    // An approved post that the job sends is not marked posted by a person.
    expect(postMoveTarget('posted', by('approved', { publisher: true }))).toBeNull();
    expect(postMoveTarget('posted', by('approved', { publisher: true, manual: true }))).toBe(
      'posted',
    );
    expect(postMoveTarget('posted', by('approved', { publisher: false }))).toBe('posted');
    expect(postMoveTarget('posted', by('failed', { approvedBy: null }))).toBeNull();
    expect(postMoveTarget('posted', by('failed', { publisher: true }))).toBe('posted');
  });

  it('a post that is sending or posted cannot be edited', () => {
    expect(postStatuses.filter((status) => !postEditable(status))).toEqual(['sending', 'posted']);
  });

  it("the Undo of Mark posted: only a person's mark, only by that person, within ten minutes", () => {
    const markedAt = new Date('2026-11-12T10:00:00Z');
    const marked = { status: 'posted' as const, updatedBy: me };
    expect(unpostAllowed(marked, me, markedAt, new Date('2026-11-12T10:09:59Z'))).toBe(true);
    expect(unpostAllowed(marked, me, markedAt, new Date('2026-11-12T10:10:01Z'))).toBe(false);
    expect(unpostAllowed(marked, sam, markedAt, new Date('2026-11-12T10:01:00Z'))).toBe(false);
    // A post the job sent was written last by the system: never unposted.
    const sent = { status: 'posted' as const, updatedBy: { kind: 'system' as const } };
    expect(unpostAllowed(sent, me, markedAt, new Date('2026-11-12T10:01:00Z'))).toBe(false);
    expect(unpostAllowed({ status: 'approved', updatedBy: me }, me, markedAt, markedAt)).toBe(
      false,
    );
  });

  it('the Undo is taken at exactly ten minutes after the mark, and not a millisecond later', () => {
    const markedAt = new Date('2026-11-12T10:00:00Z');
    const marked = { status: 'posted' as const, updatedBy: me };
    const at = (ms: number) => new Date(markedAt.getTime() + ms);
    expect(unpostAllowed(marked, me, markedAt, at(POST_UNPOST_WINDOW_MS))).toBe(true);
    expect(unpostAllowed(marked, me, markedAt, at(POST_UNPOST_WINDOW_MS + 1))).toBe(false);
  });

  it('the Undo of Mark posted puts back the status it was marked from', () => {
    const posted = (postedFrom?: 'approved' | 'failed' | null) => ({
      ...by('posted'),
      approvedBy: sam,
      ...(postedFrom === undefined ? {} : { postedFrom }),
    });
    expect(postMoveTarget('unpost', posted('failed'))).toBe('failed');
    expect(postMoveTarget('unpost', posted('approved'))).toBe('approved');
    // A post marked before Undo was recorded has no record: approved, as before.
    expect(postMoveTarget('unpost', posted(null))).toBe('approved');
    expect(postMoveTarget('unpost', posted())).toBe('approved');
  });
});

describe('an approval is tied to the content it was given on', () => {
  const fields: PostFields = {
    title: 'Export any note',
    channel: 'X',
    text: 'Open a note, choose Share.',
    thread: null,
    poll: null,
    fileIds: [],
    scheduledAt: '2026-11-14T10:00:00.000Z',
    campaign: null,
    plannedAt: null,
    plannedNote: null,
    manual: false,
    how: null,
    link: null,
  };

  it.each([
    ['title', 'Another title'],
    ['channel', 'Mastodon'],
    ['text', 'Other words.'],
    ['thread', ['Part two']],
    ['poll', ['PDF', 'Word']],
    ['fileIds', ['00000000-0000-4000-8000-000000000999']],
    ['link', 'https://example.com/'],
    ['scheduledAt', '2026-11-15T10:00:00.000Z'],
    ['manual', true],
  ] as const)(
    'a change of %s clears the approval of an approved post and of a failed one',
    (field, value) => {
      const changed = Object.keys(postChanges(fields, { [field]: value })) as (keyof PostFields)[];
      expect(changed).toEqual([field]);
      expect(editResetsApproval({ status: 'approved', approvedBy: sam }, changed)).toBe(true);
      expect(editResetsApproval({ status: 'failed', approvedBy: sam }, changed)).toBe(true);
      // A post that needs an OK has no approval to clear.
      expect(editResetsApproval({ status: 'needs_ok', approvedBy: null }, changed)).toBe(false);
    },
  );

  it.each([
    ['plannedAt', '2026-12-02'],
    ['plannedNote', 'on launch day'],
    ['how', 'Post it from the phone.'],
  ] as const)('%s is not sent, so a change of it keeps the approval', (field, value) => {
    const changed = Object.keys(postChanges(fields, { [field]: value })) as (keyof PostFields)[];
    expect(changed).toEqual([field]);
    expect(editResetsApproval({ status: 'approved', approvedBy: sam }, changed)).toBe(false);
  });

  it('the first date of an approved post with none keeps its approval; a later one does not', () => {
    const undated = { ...fields, scheduledAt: null };
    const first = Object.keys(
      postChanges(undated, { scheduledAt: '2026-11-20T10:00:00.000Z' }),
    ) as (keyof PostFields)[];
    expect(
      editResetsApproval({ status: 'approved', approvedBy: sam, scheduledAt: null }, first),
    ).toBe(false);
    expect(
      editResetsApproval({ status: 'approved', approvedBy: sam, scheduledAt: null }, [
        'scheduledAt',
        'text',
      ]),
    ).toBe(true);
    expect(
      editResetsApproval(
        { status: 'approved', approvedBy: sam, scheduledAt: '2026-11-15T10:00:00.000Z' },
        first,
      ),
    ).toBe(true);
    expect(
      editResetsApproval({ status: 'failed', approvedBy: sam, scheduledAt: null }, first),
    ).toBe(true);
  });

  it('the same value again is no change, a time written another way included', () => {
    expect(postChanges(fields, { text: fields.text, scheduledAt: '2026-11-14T10:00:00Z' })).toEqual(
      {},
    );
  });
});

describe('the publishing job takes only what a person approved, when it is due', () => {
  const now = new Date('2026-11-12T12:00:00Z');
  const base = {
    status: 'approved' as const,
    manual: false,
    publisher: true,
    approvedBy: sam,
    scheduledAt: '2026-11-12T11:59:00Z',
  };

  it('an approved post of a person, due, not manual, in a project with the outbound webhook', () => {
    expect(readyToSend(base, now)).toBe(true);
  });

  it('one with no date is never due by itself, only with Send now', () => {
    expect(readyToSend({ ...base, scheduledAt: null }, now)).toBe(false);
    expect(readyToSend({ ...base, scheduledAt: null }, now, true)).toBe(true);
    // Send now never takes a post no person approved.
    expect(readyToSend({ ...base, scheduledAt: null, approvedBy: bot }, now, true)).toBe(false);
  });

  it('an approved post for the webhook with no date waits on whoever may send posts', () => {
    expect(postTurn({ ...base, scheduledAt: null })).toEqual({
      holder: { can: 'post.send' },
      reason: 'schedule',
    });
    expect(postAsk(postTurn({ ...base, scheduledAt: null }))).toBe('set_date');
    expect(postTurn(base)).toEqual({ holder: null, reason: 'none' });
    // Sent by hand, it waits for Mark posted as before.
    expect(postTurn({ ...base, scheduledAt: null, manual: true }).reason).toBe('send');
  });

  it('a post scheduled at exactly now is due, and one a millisecond later is not', () => {
    expect(readyToSend({ ...base, scheduledAt: now.toISOString() }, now)).toBe(true);
    expect(readyToSend({ ...base, scheduledAt: new Date(now.getTime() + 1) }, now)).toBe(false);
  });

  it('never a post that no person approved, that is not due, manual, or without the webhook', () => {
    expect(readyToSend({ ...base, approvedBy: null }, now)).toBe(false);
    expect(readyToSend({ ...base, approvedBy: bot }, now)).toBe(false);
    expect(readyToSend({ ...base, scheduledAt: '2026-11-12T12:01:00Z' }, now)).toBe(false);
    expect(readyToSend({ ...base, manual: true }, now)).toBe(false);
    expect(readyToSend({ ...base, publisher: false }, now)).toBe(false);
    for (const status of postStatuses.filter((one) => one !== 'approved')) {
      expect(readyToSend({ ...base, status }, now)).toBe(false);
    }
    expect(sentByJob({ manual: false, publisher: true })).toBe(true);
  });

  it('no agent token may approve, mark posted or skip a post, whatever its scopes', () => {
    const everything = agent(['posts:read', 'posts:write']);
    for (const action of ['post.approve', 'post.send'] as const) {
      expect(can(everything, action, { workspaceId: ws, projectId: p1 })).toMatchObject({
        allowed: false,
        rule: 'R17',
      });
    }
    expect(can(everything, 'post.skip', { workspaceId: ws, projectId: p1 }).allowed).toBe(false);
    expect(can(everything, 'post.write', { workspaceId: ws, projectId: p1 }).allowed).toBe(true);
  });
});

describe('Post lines of Your turn', () => {
  const needsOk = post({ status: 'needs_ok' });
  const toMark = post({
    status: 'approved',
    manual: true,
    approvedBy: sam,
    approvedAt: '2026-11-11T12:00:00.000Z',
  });
  const failed = post({ status: 'failed', publisher: true, approvedBy: sam });
  const toSend = post({
    status: 'approved',
    publisher: true,
    approvedBy: sam,
    scheduledAt: '2026-11-20T10:00:00.000Z',
  });
  const draft = post({ status: 'draft' });
  const posts = [needsOk, toMark, failed, toSend, draft];

  it('an approved post for the webhook with no date asks for a date or Send now, from its approver', () => {
    const undated = post({
      status: 'approved',
      publisher: true,
      approvedBy: sam,
      approvedAt: '2026-11-11T12:00:00.000Z',
    });
    const lines = turnLines({
      viewer: person('owner'),
      workspaceId: ws,
      today,
      items: [],
      posts: [undated],
    });
    expect(lines.mine).toHaveLength(1);
    expect(lines.mine[0]).toMatchObject({
      turn: { holder: { can: 'post.send' }, reason: 'schedule' },
      from: sam,
      at: undated.approvedAt,
      context: { ask: 'set_date' },
    });
  });

  const linesOf = (viewer: Principal) =>
    turnLines({ viewer, workspaceId: ws, today, items: [], posts });

  it('an Owner gets the post to approve, the one to mark posted and the failed one, and the Review count is theirs', () => {
    const lines = linesOf(person('owner'));
    expect(lines.mine.map((line) => line.ref.id).sort()).toEqual(
      [needsOk.id, toMark.id, failed.id].sort(),
    );
    const counts = turnCounts(lines.mine);
    expect(counts.tabs.review).toBe(3);
    expect(counts.yourTurn).toBe(3);
    // A draft and a post the job will send ask nothing of anyone.
    for (const one of [draft, toSend]) {
      expect([...lines.mine, ...lines.others].some((line) => line.ref.id === one.id)).toBe(false);
    }
  });

  it('who and when: updatedBy while it needs an OK, the approver once approved, the system once failed', () => {
    const lines = linesOf(person('owner')).mine;
    const of = (one: PostLineItem) => lines.find((line) => line.ref.id === one.id);
    expect(of(needsOk)).toMatchObject({ from: bot, at: needsOk.updatedAt, title: needsOk.title });
    expect(of(toMark)).toMatchObject({ from: sam, at: toMark.approvedAt });
    expect(of(failed)).toMatchObject({ from: { kind: 'system' }, at: failed.updatedAt });
    expect(of(needsOk)?.context).toMatchObject({
      status: 'needs_ok',
      channel: 'X',
      ask: 'approve',
    });
    expect(of(toMark)?.context).toMatchObject({ ask: 'mark_posted' });
    expect(of(failed)?.context).toMatchObject({ ask: 'try_again' });
  });

  it('a post with no title is named by its channel', () => {
    const untitled = post({ title: null, channel: 'Mastodon' });
    const lines = turnLines({
      viewer: person('owner'),
      workspaceId: ws,
      today,
      items: [],
      posts: [untitled],
    });
    expect(lines.mine[0]?.title).toBe('Mastodon');
  });

  it('a Member marks posted but approves nothing: posts to approve are under "Anyone who may …"', () => {
    const lines = linesOf(person('member'));
    expect(lines.mine.map((line) => line.ref.id)).toEqual([toMark.id]);
    expect(lines.others.filter((line) => line.kind === 'post').map((line) => line.group)).toEqual(
      expect.arrayContaining([{ kind: 'anyone', action: 'post.approve' }]),
    );
  });

  it('a Reviewer approves and tries again; posts to mark posted are under Waiting on others', () => {
    const lines = linesOf(person('reviewer'));
    expect(lines.mine.map((line) => line.ref.id).sort()).toEqual([needsOk.id, failed.id].sort());
    expect(lines.others.find((line) => line.ref.id === toMark.id)?.group).toEqual({
      kind: 'anyone',
      action: 'post.send',
    });
  });

  it('a Viewer is asked nothing, a Tester sees no post at all', () => {
    expect(linesOf(person('viewer')).mine).toEqual([]);
    expect(linesOf(person('viewer')).others.length).toBe(3);
    expect(linesOf(person(null, { [p1]: 'tester' }))).toEqual({ mine: [], others: [] });
  });

  it('an agent with posts:read is asked nothing; without it, it sees no post', () => {
    const reader = linesOf(agent(['posts:read', 'posts:write']));
    expect(reader.mine).toEqual([]);
    expect(reader.others.length).toBe(3);
    expect(linesOf(agent(['cards:read']))).toEqual({ mine: [], others: [] });
  });

  it('lines and counts agree with assets and posts together, for each role', () => {
    const asset: AssetLineItem = {
      id: id(),
      projectId: p1,
      key: 'screenshot-2',
      title: 'Screenshot 2',
      note: null,
      archivedAt: null,
      decision: null,
      changed: false,
      proposedBy: bot,
      changedAt: '2026-11-11T09:00:00.000Z',
      decisionBy: null,
      decisionAt: null,
    };
    for (const viewer of [
      person('owner'),
      person('admin'),
      person('member'),
      person('reviewer'),
      person('viewer'),
      agent(['assets:read', 'posts:read']),
    ]) {
      const lines = turnLines({
        viewer,
        workspaceId: ws,
        today,
        items: [],
        posts,
        assets: [asset],
      });
      const counts = turnCounts(lines.mine);
      expect(counts.yourTurn).toBe(lines.mine.length);
      expect(counts.tabs.review).toBe(lines.mine.length);
      const mine = new Set(lines.mine.map((line) => line.ref.id));
      for (const line of lines.others) expect(mine.has(line.ref.id)).toBe(false);
    }
  });
});

describe('By hand: posts that wait for Mark posted', () => {
  it('holds an approved post that a person posts, on a date when it has one, and nothing else', () => {
    const dated = post({
      status: 'approved',
      manual: true,
      approvedBy: sam,
      scheduledAt: '2026-11-14T10:00:00.000Z',
    });
    const planned = post({ status: 'approved', approvedBy: sam, plannedAt: '2026-12-02' });
    const now = post({ status: 'approved', approvedBy: sam });
    const viaJob = post({ status: 'approved', publisher: true, approvedBy: sam });
    const toApprove = post({ status: 'needs_ok' });
    const groups = byHandGroupsOf({
      today,
      gates: [],
      cards: [],
      listings: [],
      posts: [dated, planned, now, viaJob, toApprove].map((one) => ({ ...one, rev: 1 })),
      lookup: cardLookup([]),
    });
    const of = (group: string) =>
      groups.find((one) => one.group === group)?.items.map((item) => item.id) ?? [];
    expect(of('now')).toEqual([now.id]);
    expect(of('date')).toEqual([dated.id, planned.id]);
    expect(of('waiting')).toEqual([]);
    const item = groups.find((one) => one.group === 'date')?.items[0];
    expect(item).toMatchObject({ kind: 'post', date: '2026-11-14', manual: true, rev: 1 });
  });
});

describe('the events of posts reach whoever may read posts', () => {
  it('reaches every role but a Tester, and an agent only with posts:read', () => {
    const event = { workspaceId: ws, projectId: p1, type: 'post.approved' as const };
    for (const role of ['owner', 'admin', 'member', 'reviewer', 'viewer'] as const) {
      expect(canReadEvent(person(role), event).allowed).toBe(true);
    }
    expect(canReadEvent(person(null, { [p1]: 'tester' }), event).allowed).toBe(false);
    expect(canReadEvent(agent(['posts:read']), event).allowed).toBe(true);
    expect(canReadEvent(agent(['assets:read']), event).allowed).toBe(false);
    // An asset's event is still read under asset.read.
    const assetEvent = { workspaceId: ws, projectId: p1, type: 'asset.decided' as const };
    expect(canReadEvent(agent(['assets:read']), assetEvent).allowed).toBe(true);
    expect(canReadEvent(agent(['posts:read']), assetEvent).allowed).toBe(false);
  });
});

describe('the source of Draft in <language>, which the server and the page share', () => {
  const variants = [
    { locale: 'ja', text: 'メモ' },
    { locale: 'de', text: '  ' },
    { locale: 'en', text: 'Notes' },
  ];

  it('is the first locale of the project, other than the one asked for, whose variant has text', () => {
    expect(draftSourceOf(['de', 'en', 'fr'], 'fr', variants)).toEqual({
      locale: 'en',
      text: 'Notes',
    });
    expect(draftSourceOf(['EN', 'fr'], 'fr', variants)).toEqual({ locale: 'en', text: 'Notes' });
  });

  it('never a locale the project does not have, nor the one asked for', () => {
    expect(draftSourceOf(['en', 'de'], 'en', variants)).toBeNull();
    expect(draftSourceOf(['fr'], 'fr', variants)).toBeNull();
  });
});
