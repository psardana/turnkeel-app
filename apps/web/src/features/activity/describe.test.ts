import { eventTypes, type EventType, type Project } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { ADA, eventOf, OLIVE, testId, WORKSPACE_ID } from '@/testing/events';
import { messages } from '@/messages';
import { describeEvent, type DescribeContext, type Described } from './describe';
import { parseActivitySearch } from './search';

const PROJECT_ID = testId(20);
const stamp = { kind: 'user' as const, id: OLIVE.id };

const project: Project = {
  id: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  createdAt: '2026-11-11T09:00:00.000Z',
  createdBy: stamp,
  updatedAt: '2026-11-11T09:00:00.000Z',
  updatedBy: stamp,
  name: 'Harbor app',
  key: 'HAR',
  slug: 'harbor-app',
  kind: 'app',
  launchDate: null,
  launchMilestoneId: null,
  locales: ['en'],
  repoUrl: null,
  shipsTo: [],
  changelogPublic: false,
  archivedAt: null,
};

const context: DescribeContext = {
  workspaceName: 'Acme',
  projects: new Map([[PROJECT_ID, project]]),
  people: new Map([
    [OLIVE.id, OLIVE.name],
    [ADA.id, ADA.name],
  ]),
};

/** The line as it reads, with the linked item in brackets. */
const line = (described: Described) =>
  [described.before, described.item ? `[${described.item.label}]` : '', described.after]
    .filter(Boolean)
    .join(' ');

describe('describeEvent', () => {
  it('says what happened to agents and tokens, and never shows a token', () => {
    expect(
      line(describeEvent(eventOf(1, 'agent.created', { data: { name: 'board-keeper' } }), context)),
    ).toBe('added the agent [board-keeper]');
    expect(
      line(
        describeEvent(
          eventOf(2, 'agent.updated', { data: { ownerUserId: [OLIVE.id, ADA.id] } }),
          context,
        ),
      ),
    ).toBe('changed the owner of the agent [an agent]');
    expect(
      line(
        describeEvent(eventOf(3, 'token.created', { data: { prefix: 'tk_AbCdEfGh' } }), context),
      ),
    ).toBe('made a token (tk_AbCdEfGh…) for the agent');
    expect(
      line(
        describeEvent(
          eventOf(4, 'access.denied', { data: { action: 'member.manage', rule: 'R20' } }),
          context,
        ),
      ),
    ).toBe('was refused: member.manage');
    expect(
      line(
        describeEvent(
          eventOf(5, 'access.denied', {
            data: { action: 'project.update', rule: 'R13', repeats: 99 },
          }),
          context,
        ),
      ),
    ).toBe('was refused: project.update and 99 more times since the line before');
    expect(
      line(
        describeEvent(
          eventOf(6, 'token.revoked', {
            data: { prefix: 'tk_AbCdEfGh', reason: 'member_removed' },
          }),
          context,
        ),
      ),
    ).toBe(
      'revoked a token (tk_AbCdEfGh…) of the agent, because the person who made it left the workspace',
    );
    expect(
      line(
        describeEvent(
          eventOf(7, 'token.revoked', { data: { prefix: 'tk_AbCdEfGh', reason: 'role_changed' } }),
          context,
        ),
      ),
    ).toBe(
      'revoked a token (tk_AbCdEfGh…) of the agent, because the person who made it no longer manages agents',
    );
    expect(
      line(
        describeEvent(
          eventOf(8, 'token.revoked', { data: { prefix: 'tk_AbCdEfGh', reason: 'demo_removed' } }),
          context,
        ),
      ),
    ).toBe('revoked a token (tk_AbCdEfGh…) of the agent, because the demo data was removed');
    // An Owner turned an opt-in scope on, then off.
    expect(
      line(
        describeEvent(
          eventOf(9, 'token.updated', {
            data: { prefix: 'tk_AbCdEfGh', optInScopes: [[], ['decisions:decide']] },
          }),
          context,
        ),
      ),
    ).toBe('turned on decisions:decide on the token tk_AbCdEfGh…');
    expect(
      line(
        describeEvent(
          eventOf(10, 'token.updated', {
            data: { prefix: 'tk_AbCdEfGh', optInScopes: [['decisions:decide'], []] },
          }),
          context,
        ),
      ),
    ).toBe('turned off decisions:decide on the token tk_AbCdEfGh…');
    // An Owner changed the standard scopes of a working token.
    expect(
      line(
        describeEvent(
          eventOf(11, 'token.updated', {
            data: {
              prefix: 'tk_AbCdEfGh',
              optInScopes: [[], []],
              scopes: [
                ['cards:read', 'cards:write'],
                ['cards:read', 'routines:run'],
              ],
            },
          }),
          context,
        ),
      ),
    ).toBe('turned on routines:run and turned off cards:write on the token tk_AbCdEfGh…');
    // An Owner chose a preset, and a list of the token's own made it custom.
    expect(
      line(
        describeEvent(
          eventOf(12, 'token.updated', {
            data: {
              prefix: 'tk_AbCdEfGh',
              optInScopes: [[], []],
              scopes: [['cards:read'], ['cards:read', 'routines:run']],
              preset: [null, 'builder'],
            },
          }),
          context,
        ),
      ),
    ).toBe('turned on routines:run and chose the preset Builder on the token tk_AbCdEfGh…');
    expect(
      line(
        describeEvent(
          eventOf(13, 'token.updated', {
            data: { prefix: 'tk_AbCdEfGh', optInScopes: [[], []], preset: ['builder', null] },
          }),
          context,
        ),
      ),
    ).toBe('made the scopes custom on the token tk_AbCdEfGh…');
    // The system gave a token the scope its preset gained in a release.
    expect(
      line(
        describeEvent(
          eventOf(14, 'token.updated', {
            data: {
              prefix: 'tk_AbCdEfGh',
              optInScopes: [[], []],
              scopes: [['cards:read'], ['cards:read', 'epics:write']],
              followsPreset: 'builder',
            },
          }),
          context,
        ),
      ),
    ).toBe('turned on epics:write on the token tk_AbCdEfGh…, which follows Builder');
  });

  it('says what happened to the workspace, and links to its settings', () => {
    const created = describeEvent(
      eventOf(1, 'workspace.created', { data: { name: 'Acme' } }),
      context,
    );
    expect(line(created)).toBe('created the workspace [Acme]');
    expect(created.item?.link).toEqual({ kind: 'settings' });

    const updated = describeEvent(
      eventOf(2, 'workspace.updated', {
        data: { name: ['Acme', 'Acme Ltd'], slug: ['acme', 'acme-ltd'] },
      }),
      context,
    );
    expect(line(updated)).toBe('changed the name and address of the workspace [Acme]');

    const transferred = describeEvent(
      eventOf(3, 'workspace.transferred', { data: { from: OLIVE.id, to: ADA.id } }),
      context,
    );
    expect(line(transferred)).toBe('handed the workspace [Acme] over to Ada Admin');

    // The tabs turned off, and Keep these tabs.
    const tabs = describeEvent(
      eventOf(4, 'workspace.updated', { data: { tabsOff: [[], ['releases']] } }),
      context,
    );
    expect(line(tabs)).toBe('changed the tabs of the workspace [Acme]');
    const kept = describeEvent(
      eventOf(5, 'workspace.tabs_kept', { data: { off: ['releases', 'money'] } }),
      context,
    );
    expect(line(kept)).toBe('kept the tabs of the workspace [Acme] with Releases and Money off');
    const allOn = describeEvent(eventOf(6, 'workspace.tabs_kept', { data: { off: [] } }), context);
    expect(line(allOn)).toBe('kept the tabs of the workspace [Acme] with every tab on');
    // Data of another shape names no tab.
    expect(
      describeEvent(eventOf(7, 'workspace.tabs_kept', { data: { off: 3 } }), context).before,
    ).not.toBe('');
  });

  it('names the card a call of the assistant was for, and links to it, with how it ended', () => {
    const called = describeEvent(
      eventOf(40, 'assistant.called', {
        subject: { type: 'card', id: testId(41) },
        data: { callId: testId(42), key: 'HAR-12', feature: 'catch_up', outcome: 'stopped' },
      }),
      context,
    );
    expect(line(called)).toBe('asked the assistant to catch up on [HAR-12] and stopped it');
    expect(called.item).toEqual({ label: 'HAR-12', link: { kind: 'card', key: 'HAR-12' } });
    // An event without the key names no card.
    expect(
      line(
        describeEvent(
          eventOf(43, 'assistant.called', { data: { feature: 'catch_up', outcome: 'ok' } }),
          context,
        ),
      ),
    ).toBe('asked the assistant to catch up on a card');
  });

  it('names a project by its current name and links to it by its key', () => {
    const event = eventOf(4, 'project.updated', {
      projectId: PROJECT_ID,
      data: {
        launchDate: [null, '2027-03-01'],
        locales: [['en'], ['en', 'de']],
        kind: ['app', 'web'],
      },
    });
    const described = describeEvent(event, context);
    expect(line(described)).toBe(
      'changed the launch date, languages and kind of the project [Harbor app]',
    );
    expect(described.item?.link).toEqual({ kind: 'project', key: 'HAR' });
  });

  it('falls back to what the event carries for a project the viewer cannot list', () => {
    const described = describeEvent(
      eventOf(5, 'project.created', {
        projectId: testId(99),
        data: { name: 'Gone', key: 'GON' },
      }),
      context,
    );
    expect(line(described)).toBe('created the project [Gone]');
    expect(described.item?.link).toEqual({ kind: 'project', key: 'GON' });
  });

  it('describes invitations by the address they went to', () => {
    expect(
      line(
        describeEvent(
          eventOf(6, 'member.invited', { data: { email: 'new@example.com', role: 'reviewer' } }),
          context,
        ),
      ),
    ).toBe('invited [new@example.com] as Reviewer');
    expect(
      line(
        describeEvent(
          eventOf(7, 'member.invited', {
            projectId: PROJECT_ID,
            data: { email: 'tess@example.com', role: 'tester', projectId: PROJECT_ID },
          }),
          context,
        ),
      ),
    ).toBe('invited [tess@example.com] as Tester to the project Harbor app');
    expect(
      line(
        describeEvent(
          eventOf(8, 'member.invite_revoked', {
            data: { email: 'new@example.com', role: 'reviewer', reason: 'revoked' },
          }),
          context,
        ),
      ),
    ).toBe('revoked the invitation for [new@example.com]');
    expect(
      line(
        describeEvent(
          eventOf(9, 'member.invite_revoked', {
            data: { email: 'new@example.com', role: 'reviewer', reason: 'replaced' },
          }),
          context,
        ),
      ),
    ).toBe('replaced the invitation for [new@example.com]');
  });

  it('tells a person who joined from a person who was added', () => {
    const joined = describeEvent(
      eventOf(10, 'member.joined', {
        actor: ADA,
        data: { userId: ADA.id, role: 'admin', handle: 'ada' },
      }),
      context,
    );
    expect(line(joined)).toBe('joined the workspace as Admin');
    expect(joined.item).toBeNull();

    const added = describeEvent(
      eventOf(11, 'member.joined', {
        projectId: PROJECT_ID,
        data: { userId: ADA.id, role: 'tester', projectId: PROJECT_ID },
      }),
      context,
    );
    expect(line(added)).toBe('added [Ada Admin] to the project Harbor app as Tester');
    expect(added.item?.link).toEqual({ kind: 'members' });
  });

  it('describes a change of role, of handle, and a removal', () => {
    expect(
      line(
        describeEvent(
          eventOf(12, 'member.role_changed', {
            data: { userId: ADA.id, role: ['member', 'admin'] },
          }),
          context,
        ),
      ),
    ).toBe('changed the role of [Ada Admin] from Member to Admin');
    expect(
      line(
        describeEvent(
          eventOf(13, 'member.handle_changed', {
            actor: ADA,
            data: { userId: ADA.id, handle: ['ada', 'ada-a'] },
          }),
          context,
        ),
      ),
    ).toBe('changed their handle from @ada to @ada-a');
    expect(
      line(
        describeEvent(
          eventOf(14, 'member.removed', {
            data: { userId: testId(77), role: 'viewer', handle: 'vic' },
          }),
          context,
        ),
      ),
    ).toBe('removed [@vic] from the workspace');
    expect(
      line(
        describeEvent(
          eventOf(15, 'member.removed', {
            projectId: PROJECT_ID,
            data: { userId: testId(77), role: 'tester', projectId: PROJECT_ID },
          }),
          context,
        ),
      ),
    ).toBe('removed [a person] from the project Harbor app');
  });

  it('never throws on data that has another shape', () => {
    for (const type of [
      'workspace.updated',
      'project.created',
      'member.invited',
      'member.joined',
      'member.role_changed',
      'member.handle_changed',
      'member.removed',
    ] as const) {
      const described = describeEvent(
        eventOf(20, type, { data: { role: 7, email: null } }),
        context,
      );
      expect(described.before).not.toBe('');
    }
  });

  it('says so for a type that a later step adds', () => {
    const described = describeEvent(eventOf(21, 'later.kind' as EventType), context);
    expect(described.before).toContain('later.kind');
  });

  it('describes the events of sessions, files, builds, gates, assets and decisions from the data each service appends, and never shows what someone wrote', () => {
    const say = (type: EventType, data: Record<string, unknown>) =>
      line(describeEvent(eventOf(30, type, { data }), context));
    const session = describeEvent(
      eventOf(31, 'session.started', {
        data: { title: 'Fix the crash', tool: 'claude-code', state: 'working', line: 'Working' },
      }),
      context,
    );
    expect(line(session)).toBe('started the session [Fix the crash] in Claude Code');
    expect(session.item?.link).toEqual({ kind: 'agents' });
    expect(say('session.updated', { state: ['working', 'stale'], line: ['Working', 'x'] })).toBe(
      'set [a session] to Not heard from',
    );
    expect(say('session.linked', { cardId: testId(40) })).toBe('linked [a session] to a card');
    expect(say('session.dismissed', { state: ['needs_you', 'dismissed'] })).toBe(
      'dismissed [a session]',
    );
    expect(say('gate.synced', { created: true, title: 'Privacy policy', pass: 'human' })).toBe(
      'added the gate [Privacy policy]',
    );
    expect(say('gate.synced', { due: [null, '2026-12-01'], commit: 'abc', branch: null })).toBe(
      'changed the due date of a gate',
    );
    expect(say('gate.synced', { removedAt: [null, '2026-11-12T10:00:00.000Z'] })).toBe(
      'removed a gate',
    );
    expect(
      say('gate.checked', { result: 'fail', text: 'Secret evidence', evidenceId: testId(41) }),
    ).toBe('checked a gate and it failed');
    expect(say('gate.change_held', { pass: ['human', 'agent'] })).toBe(
      'held a change to how it passes for a gate until a person confirms it',
    );
    expect(say('build.posted', { key: '1.4.0', title: 'Beta 3', created: false })).toBe(
      'posted the build [Beta 3] again',
    );
    expect(say('step.noted', { rev: [null, 1], text: 'My private note' })).toBe(
      'wrote a note on a step',
    );
    expect(say('feature.marked', { done: [true, false] })).toBe('marked a feature not done');
    expect(say('step.replied', { replyId: testId(42), text: 'Agent reply' })).toBe(
      'replied under a step',
    );
    expect(say('asset.decided', { status: ['waiting', 'changes'], versions: {} })).toBe(
      'asked for changes to an asset',
    );
    expect(say('asset_group.changed', { title: ['Icons', 'App icons'] })).toBe(
      'changed the title of the asset group [App icons]',
    );
    expect(
      say('decision.decided', { status: ['proposed', 'accepted'], supersedes: testId(43) }),
    ).toBe('accepted [a decision] in place of an earlier one');
    // R83: an agent's change on a person's word names that person; the actor is the agent.
    expect(
      say('decision.decided', {
        status: ['proposed', 'accepted'],
        onWordOf: { kind: 'user', id: OLIVE.id },
        quote: 'Accept it.',
      }),
    ).toBe("accepted [a decision] on Olive Owner's word");
    expect(
      say('decision.decided', { status: ['proposed', 'parked'], onWordOf: { kind: 'user' } }),
    ).toBe("parked [a decision] on a person's word");
    expect(say('decision.updated', { words: ['a', 'b'], rev: [1, 2] })).toBe(
      'changed the words of [a decision]',
    );
    expect(say('file.uploaded', { name: 'shot.png', mime: 'image/png', bytes: 10 })).toBe(
      'uploaded the file [shot.png]',
    );
  });

  it('says which row the importer wrote, from the project hub', () => {
    const say = (data: Record<string, unknown>) =>
      line(describeEvent(eventOf(40, 'import.item', { data }), context));
    expect(say({ object: 'card', label: 'Pick a theme', key: 'HAR-3' })).toBe(
      'imported the card [Pick a theme] from the project hub',
    );
    expect(say({ object: 'status_line', key: 'HAR-3' })).toBe(
      'imported a status line of [HAR-3] from the project hub',
    );
    expect(say({ object: 'post', label: 'Launch day' })).toBe(
      'imported the post [Launch day] from the project hub',
    );
    expect(say({})).toBe('imported a row from the project hub');
    // Notes, marks and replies name the step by its text, and a mark may be on a feature.
    expect(say({ object: 'step_note', label: 'Open the app' })).toBe(
      'imported a note on the step [Open the app] from the project hub',
    );
    expect(say({ object: 'step_mark', label: 'Onboarding', on: 'feature' })).toBe(
      'imported a done mark on the feature [Onboarding] from the project hub',
    );
    expect(say({ object: 'step_mark', label: 'Open the app', on: 'step' })).toBe(
      'imported a done mark on the step [Open the app] from the project hub',
    );
    // A later --repo run's changes are not a second import.
    expect(say({ object: 'post', label: 'Launch day', change: 'files' })).toBe(
      'added the files of the post [Launch day] from the checkout',
    );
    expect(say({ object: 'asset_decision', label: 'Home screen', change: 'versions' })).toBe(
      'recorded again the versions of the imported decision on [Home screen] with the files from the checkout',
    );
  });

  it('says what happened to listings and connector installs, and never a secret', () => {
    const say = (type: EventType, data: Record<string, unknown>) =>
      line(describeEvent(eventOf(30, type, { data }), context));
    expect(say('listing.synced', { created: true, key: 'chrome-web-store', rows: 4 })).toBe(
      'added the listing [chrome-web-store]',
    );
    expect(say('listing.synced', { rows: ['name'], untick: ['name', 'summary'] })).toBe(
      'synced a listing and cleared 2 ticks, because the text changed',
    );
    expect(say('listing.synced', { removedAt: [null, '2026-11-12T10:00:00.000Z'] })).toBe(
      'removed a listing',
    );
    expect(say('listing.row_marked', { row: 'name', done: true })).toBe(
      'ticked a row of a listing (name)',
    );
    expect(say('listing.row_marked', { row: 'name', done: false })).toBe(
      'unticked a row of a listing (name)',
    );
    expect(
      say('connector.installed', {
        connector: 'app-store-connect',
        name: 'main',
        secretsSet: ['keyId'],
      }),
    ).toBe('set up the connection [main] of app-store-connect');
    expect(
      say('connector.updated', { name: 'main', changed: ['disabledAt'], disabled: true }),
    ).toBe('disabled the connection [main]');
    expect(say('connector.updated', { name: 'main', changed: ['secrets.keyId'] })).toBe(
      'changed the secrets or settings of the connection [main]',
    );
    expect(say('connector.removed', { name: 'main' })).toBe('removed the connection [main]');
    expect(say('connector.failed', { name: 'main' })).toBe(
      'marked the connection [main] as failing',
    );
    expect(say('connector.recovered', { name: 'main' })).toBe(
      'marked the connection [main] as working again',
    );
  });

  it('says what happened to decisions, releases and the inbox, links each, and never shows what someone wrote', () => {
    const at = (type: EventType, data: Record<string, unknown>, actor = OLIVE) =>
      describeEvent(
        eventOf(50, type, {
          data,
          projectId: PROJECT_ID,
          subject: { type: type.startsWith('inbox') ? 'inbox_item' : 'release', id: testId(51) },
          actor,
        }),
        context,
      );
    const decision = describeEvent(
      eventOf(52, 'decision.proposed', {
        data: { title: 'Yearly price', words: 'Secret words' },
        subject: { type: 'decision', id: testId(53) },
      }),
      context,
    );
    expect(line(decision)).toBe('recorded the decision [Yearly price]');
    expect(decision.item?.link).toEqual({ kind: 'decision', id: testId(53) });

    const created = at('release.created', { version: '1.4.0', items: 3 });
    expect(line(created)).toBe('created the release [1.4.0]');
    expect(created.item?.link).toEqual({ kind: 'release', project: 'HAR', id: testId(51) });
    expect(
      line(
        at('release.updated', {
          changelog: ['- a', 'Secret changelog'],
          changelogDraft: [null, 'assistant'],
          draft: testId(54),
          rev: [1, 2],
        }),
      ),
    ).toBe('changed the changelog of [a release] with a changelog drafted by the assistant');
    expect(line(at('release.published', { publishedVersion: '1.4.0', again: true }))).toBe(
      'published the release [1.4.0] to the public changelog again',
    );
    expect(line(at('release.unpublished', { publishedVersion: '1.4.0' }))).toBe(
      'took the release [1.4.0] off the public changelog',
    );
    expect(line(at('changes.received', { count: 2 }))).toBe('brought in 2 pull requests');

    const received = at('inbox.received', { source: 'appstore_review', rating: 2 }, {
      kind: 'system',
      id: testId(0),
      name: 'System',
    } as never);
    expect(line(received)).toBe('received [an inbox item] from the App Store');
    expect(received.item?.link).toEqual({ kind: 'inbox', project: 'HAR', id: testId(51) });
    expect(line(at('inbox.received', { source: 'manual' }))).toBe('added [an inbox item] by hand');
    expect(line(at('inbox.carded', { cardId: testId(55), cardKey: 'HAR-12' }))).toBe(
      'made a card from [an inbox item] as the card HAR-12',
    );
    expect(line(at('inbox.archived', { status: ['new', 'archived'] }))).toBe(
      'archived [an inbox item]',
    );
    expect(
      line(at('assistant.called', { feature: 'draft_changelog', key: '1.4.0', outcome: 'ok' })),
    ).toBe('asked the assistant to draft the changelog of the release [1.4.0]');
    expect(line(at('assistant.called', { feature: 'draft_reply', outcome: 'stopped' }))).toBe(
      'asked the assistant to draft a reply to [an inbox item] and stopped it',
    );
  });

  it.each(eventTypes)('describes %s, with data and without', (type) => {
    const unknown = messages.activity.unknownEvent(type).before;
    for (const data of [{}, { title: 7, state: 'x', status: [1], name: null }]) {
      const described = describeEvent(eventOf(22, type, { data }), context);
      expect(described.before).not.toBe(unknown);
      expect(described.before).not.toBe('');
    }
  });
});

describe('the filters in the address', () => {
  it('reads project, area, actor and the range of days', () => {
    expect(
      parseActivitySearch({
        project: 'har',
        area: 'people',
        actor: OLIVE.id,
        from: '2026-11-01',
        to: '2026-11-11',
      }),
    ).toEqual({
      project: 'HAR',
      area: 'people',
      actor: OLIVE.id,
      from: '2026-11-01',
      to: '2026-11-11',
    });
  });

  it('leaves out what does not fit, and never fails', () => {
    expect(
      parseActivitySearch({
        project: 'not a key',
        area: 'ops',
        actor: 'olive',
        from: 'yesterday',
        to: 20261111,
        other: 'x',
      }),
    ).toEqual({});
    expect(parseActivitySearch({})).toEqual({});
  });
});
