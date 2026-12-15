import type { AssetDecision } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { asset, post, SAM, variant } from '@/testing/review';
import {
  assetCounts,
  draftSourceOf,
  filtersFor,
  isNewSince,
  localeDiffs,
  matchesFilter,
  postActions,
  postDateOf,
  postsByDay,
  pressedDecision,
  proposeWithText,
  standingOf,
  type PostAbilities,
  type PostAction,
} from './review-model';

const decision = (
  status: 'approved' | 'changes',
  hashes: Record<string, string>,
): AssetDecision => ({
  status,
  by: { kind: 'user', id: SAM },
  at: '2026-11-08T10:00:00.000Z',
  versions: Object.fromEntries(Object.keys(hashes).map((locale) => [locale, 1])),
  agentId: null,
  quote: null,
  hashes,
});

describe('where an asset stands (R21)', () => {
  it('no decision is open; a decision that still counts is pressed; a changed one is not', () => {
    expect(standingOf(asset())).toEqual({ kind: 'open' });
    const approved = decision('approved', { en: 'hash-en' });
    expect(standingOf(asset({ decision: approved })).kind).toBe('approved');
    expect(standingOf(asset({ decision: approved, changedSinceDecision: true })).kind).toBe(
      'changed',
    );
    const changes = decision('changes', { en: 'hash-en' });
    expect(standingOf(asset({ decision: changes })).kind).toBe('changes');
    expect(standingOf(asset({ decision: changes, changedSinceDecision: true })).kind).toBe(
      'redone',
    );
    // Approve and Needs changes: the decision that counts is the pressed toggle; after a
    // change the approval no longer counts and the button reads Approve again.
    expect(pressedDecision(standingOf(asset({ decision: approved })))).toBe('approved');
    expect(pressedDecision(standingOf(asset({ decision: changes })))).toBe('changes');
    expect(
      pressedDecision(standingOf(asset({ decision: approved, changedSinceDecision: true }))),
    ).toBeNull();
    expect(pressedDecision(standingOf(asset()))).toBeNull();
  });
});

describe('Show differences', () => {
  it('compares each locale with the hash its decision recorded: same, changed, added, removed', () => {
    const view = asset({
      variants: [
        variant('en', { sha256: 'hash-en' }),
        variant('de', { sha256: 'new-de', changedAt: '2026-11-11T09:00:00.000Z' }),
        variant('fr', { sha256: 'hash-fr', changedAt: '2026-11-11T10:00:00.000Z' }),
      ],
      decision: decision('approved', { en: 'HASH-EN', de: 'hash-de', es: 'hash-es' }),
      changedSinceDecision: true,
    });
    expect(localeDiffs(view, ['en', 'de', 'es'])).toEqual([
      { locale: 'en', kind: 'same' },
      { locale: 'de', kind: 'changed', at: '2026-11-11T09:00:00.000Z' },
      { locale: 'es', kind: 'removed' },
      { locale: 'fr', kind: 'added', at: '2026-11-11T10:00:00.000Z' },
    ]);
  });

  it('has nothing to compare with when the asset has no decision', () => {
    expect(localeDiffs(asset(), ['en'])).toEqual([]);
  });
});

describe('the filters of the Review view', () => {
  it('Needs your OK is the default for a viewer who may decide; anyone else starts on All', () => {
    expect(filtersFor(true)).toEqual({
      filters: ['needs_ok', 'new', 'changes', 'approved', 'all'],
      initial: 'needs_ok',
    });
    expect(filtersFor(false)).toEqual({
      filters: ['new', 'changes', 'approved', 'all'],
      initial: 'all',
    });
  });

  it('New since your last visit: proposed, or a variant changed, after seenAt; everything without one', () => {
    const view = asset({
      variants: [
        variant('en', { changedAt: '2026-11-10T09:00:00.000Z' }),
        variant('de', { changedAt: '2026-11-11T12:00:00.000Z' }),
      ],
    });
    expect(isNewSince(view, null)).toBe(true);
    expect(isNewSince(view, '2026-11-11T11:00:00.000Z')).toBe(true);
    expect(isNewSince(view, '2026-11-11T13:00:00.000Z')).toBe(false);
    // Proposed after the visit, with variants that changed before it.
    expect(
      isNewSince(
        asset({
          variants: [variant('en', { changedAt: '2026-11-01T09:00:00.000Z' })],
          asset: { ...asset().asset, createdAt: '2026-11-12T09:00:00.000Z' },
        }),
        '2026-11-11T13:00:00.000Z',
      ),
    ).toBe(true);
    expect(matchesFilter(view, 'new', '2026-11-11T13:00:00.000Z')).toBe(false);
    expect(matchesFilter(view, 'new', null)).toBe(true);
  });

  it('each filter keeps its status, and the head counts open, approved and needs changes', () => {
    const items = [
      asset({ status: 'waiting' }),
      asset({ status: 'waiting' }),
      asset({ status: 'approved' }),
      asset({ status: 'changes' }),
    ];
    expect(items.filter((item) => matchesFilter(item, 'needs_ok', null))).toHaveLength(2);
    expect(items.filter((item) => matchesFilter(item, 'approved', null))).toHaveLength(1);
    expect(items.filter((item) => matchesFilter(item, 'changes', null))).toHaveLength(1);
    expect(items.filter((item) => matchesFilter(item, 'all', null))).toHaveLength(4);
    expect(assetCounts(items)).toEqual({ open: 2, approved: 1, changes: 1 });
  });
});

describe('Draft in <language> on an asset', () => {
  it('drafts from the first locale of the project, other than the one asked for, that has text', () => {
    const view = asset({
      variants: [variant('de', { text: 'Notizen' }), variant('en', { text: 'Notes' })],
    });
    expect(draftSourceOf(view, 'fr', ['en', 'de', 'fr'])).toEqual({ locale: 'en', text: 'Notes' });
    expect(draftSourceOf(view, 'en', ['en', 'de'])).toEqual({ locale: 'de', text: 'Notizen' });
    // Not on a picture, and not when no other locale has text.
    expect(draftSourceOf(asset({ kind: 'image' }), 'de', ['en', 'de'])).toBeNull();
    expect(draftSourceOf(asset({ variants: [variant('en')] }), 'en', ['en', 'de'])).toBeNull();
  });

  it('a locale the project no longer has is never the source, as on the server', () => {
    // Only `ja` has text, and the project's locales are en and de: the server refuses with
    // 422, so the page offers no Draft in… at all.
    const view = asset({
      variants: [variant('ja', { text: 'メモ' }), variant('en', { text: null })],
    });
    expect(draftSourceOf(view, 'en', ['en', 'de'])).toBeNull();
    expect(draftSourceOf(view, 'de', ['en', 'de'])).toBeNull();
  });

  it('Save as <language> text proposes the asset as it stands, with this locale’s text and the call', () => {
    const view = asset({
      kind: 'image',
      variants: [
        variant('en', { fileId: '00000000-0000-4000-8000-000000000900', text: null }),
        variant('de', { fileId: '00000000-0000-4000-8000-000000000901', text: null }),
      ],
    });
    expect(proposeWithText(view, 'de', 'Notizen als PDF', 'call-1')).toEqual({
      title: 'Short description',
      group: 'play',
      kind: 'image',
      note: 'German headline is one word longer.',
      flags: [],
      variants: [
        { locale: 'en', fileId: '00000000-0000-4000-8000-000000000900' },
        { locale: 'de', text: 'Notizen als PDF', draft: 'call-1' },
      ],
    });
  });
});

// --- Posts ------------------------------------------------------------------------------

const roles: Record<'owner' | 'member' | 'reviewer' | 'viewer', PostAbilities> = {
  owner: { write: true, skip: true, approve: true, send: true, translate: true },
  member: { write: true, skip: true, approve: false, send: true, translate: true },
  reviewer: { write: false, skip: false, approve: true, send: false, translate: false },
  viewer: { write: false, skip: false, approve: false, send: false, translate: false },
};

describe('the buttons of a post (the table of every change of status, from the page)', () => {
  const cases: {
    name: string;
    fields: Parameters<typeof post>[0];
    publisher: boolean;
    expected: Record<keyof typeof roles, PostAction[]>;
  }[] = [
    {
      name: 'draft: Submit (post.write), Edit, Skip (post.skip)',
      fields: { status: 'draft' },
      publisher: true,
      expected: {
        owner: ['submit', 'edit', 'draft', 'skip'],
        member: ['submit', 'edit', 'draft', 'skip'],
        reviewer: [],
        viewer: [],
      },
    },
    {
      name: 'needs_ok: Approve (post.approve, a person), Edit, Skip',
      fields: { status: 'needs_ok' },
      publisher: true,
      expected: {
        owner: ['approve', 'edit', 'draft', 'skip'],
        member: ['edit', 'draft', 'skip'],
        reviewer: ['approve'],
        viewer: [],
      },
    },
    {
      name: 'approved, sent by the job at its time: Undo approval, Edit, Skip; no Mark posted',
      fields: {
        status: 'approved',
        approvedBy: { kind: 'user', id: SAM },
        scheduledAt: '2099-01-01T10:00:00.000Z',
      },
      publisher: true,
      expected: {
        owner: ['unapprove', 'edit', 'draft', 'skip'],
        member: ['edit', 'draft', 'skip'],
        reviewer: ['unapprove'],
        viewer: [],
      },
    },
    {
      name: 'approved for the job with no date: Send now for whoever may send',
      fields: { status: 'approved', approvedBy: { kind: 'user', id: SAM } },
      publisher: true,
      expected: {
        owner: ['unapprove', 'send_now', 'edit', 'draft', 'skip'],
        member: ['send_now', 'edit', 'draft', 'skip'],
        reviewer: ['unapprove'],
        viewer: [],
      },
    },
    {
      name: 'approved, no outbound webhook: Mark posted (post.send), Copy text',
      fields: { status: 'approved', approvedBy: { kind: 'user', id: SAM } },
      publisher: false,
      expected: {
        owner: ['unapprove', 'posted', 'edit', 'draft', 'copy', 'skip'],
        member: ['posted', 'edit', 'draft', 'copy', 'skip'],
        reviewer: ['unapprove', 'copy'],
        viewer: ['copy'],
      },
    },
    {
      name: 'approved and manual, with a webhook: Mark posted and Copy text; no Open channel for its link',
      fields: {
        status: 'approved',
        manual: true,
        link: 'https://example.com/channel',
        approvedBy: { kind: 'user', id: SAM },
      },
      publisher: true,
      expected: {
        owner: ['unapprove', 'posted', 'edit', 'draft', 'copy', 'skip'],
        member: ['posted', 'edit', 'draft', 'copy', 'skip'],
        reviewer: ['unapprove', 'copy'],
        viewer: ['copy'],
      },
    },
    {
      name: 'sending allows nothing',
      fields: { status: 'sending', approvedBy: { kind: 'user', id: SAM } },
      publisher: true,
      expected: { owner: [], member: [], reviewer: [], viewer: [] },
    },
    {
      name: 'posted is final: no button (its Undo is only By hand’s toast)',
      fields: { status: 'posted', approvedBy: { kind: 'user', id: SAM } },
      publisher: true,
      expected: { owner: [], member: [], reviewer: [], viewer: [] },
    },
    {
      name: 'failed with its approval: Try again (an approval), Mark posted (R36), Copy text',
      fields: { status: 'failed', approvedBy: { kind: 'user', id: SAM }, error: 'No answer.' },
      publisher: true,
      expected: {
        owner: ['retry', 'posted', 'edit', 'draft', 'copy', 'skip'],
        member: ['posted', 'edit', 'draft', 'copy', 'skip'],
        reviewer: ['retry', 'copy'],
        viewer: ['copy'],
      },
    },
    {
      name: 'failed without its approval: no Mark posted',
      fields: { status: 'failed', approvedBy: null },
      publisher: true,
      expected: {
        owner: ['retry', 'edit', 'draft', 'copy', 'skip'],
        member: ['edit', 'draft', 'copy', 'skip'],
        reviewer: ['retry', 'copy'],
        viewer: ['copy'],
      },
    },
    {
      name: 'skipped: Bring back (post.skip), Edit',
      fields: { status: 'skipped' },
      publisher: true,
      expected: {
        owner: ['restore', 'edit', 'draft'],
        member: ['restore', 'edit', 'draft'],
        reviewer: [],
        viewer: [],
      },
    },
  ];

  for (const { name, fields, publisher, expected } of cases) {
    it(name, () => {
      for (const role of Object.keys(roles) as (keyof typeof roles)[]) {
        expect(postActions(post(fields), publisher, roles[role]), role).toEqual(expected[role]);
      }
    });
  }

  it('Draft in… is not drawn on a thread or a poll, nor while the assistant is off', () => {
    expect(postActions(post({ thread: ['Part two'] }), true, roles.owner)).not.toContain('draft');
    expect(postActions(post({ poll: ['PDF', 'Word'] }), true, roles.owner)).not.toContain('draft');
    expect(postActions(post(), true, { ...roles.owner, translate: false })).not.toContain('draft');
  });
});

describe('a post’s date line and day', () => {
  it('scheduledAt; else plannedAt, Projected; else No date yet', () => {
    expect(
      postDateOf(post({ scheduledAt: '2026-11-14T10:00:00.000Z', plannedAt: '2026-12-02' })),
    ).toEqual({
      kind: 'scheduled',
      at: '2026-11-14T10:00:00.000Z',
    });
    expect(postDateOf(post({ plannedAt: '2026-12-02' }))).toEqual({
      kind: 'planned',
      date: '2026-12-02',
    });
    expect(postDateOf(post())).toEqual({ kind: 'none' });
  });

  it('groups the queue by day, earliest first, in the order of the time, the posts with no date last', () => {
    const view = (id: number, fields: Parameters<typeof post>[0]) => ({
      post: post({ id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`, ...fields }),
    });
    const items = [
      view(1, {}),
      view(2, { scheduledAt: '2026-11-14T16:00:00.000Z' }),
      view(3, { plannedAt: '2026-12-02' }),
      view(4, { scheduledAt: '2026-11-14T10:00:00.000Z' }),
      view(5, { scheduledAt: '2026-11-09T18:00:00.000Z' }),
    ];
    const days = postsByDay(items, 'UTC');
    expect(days.map((day) => day.day)).toEqual(['2026-11-09', '2026-11-14', '2026-12-02', null]);
    expect(days[1]!.items.map((item) => item.post.id.slice(-1))).toEqual(['4', '2']);
  });

  it('puts a time on its day in the viewer’s zone', () => {
    const late = { post: post({ scheduledAt: '2026-11-14T23:30:00.000Z' }) };
    expect(postsByDay([late], 'Europe/Berlin')[0]!.day).toBe('2026-11-15');
    expect(postsByDay([late], 'America/New_York')[0]!.day).toBe('2026-11-14');
  });
});
