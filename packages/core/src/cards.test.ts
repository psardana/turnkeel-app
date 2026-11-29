import {
  eventTypesByArea,
  type AgentScope,
  type ProjectRole,
  type WorkspaceRole,
} from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { can, canReadEvent, personPrincipal, type AgentPrincipal } from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const p2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userId = '33333333-3333-4333-8333-333333333333';

const person = (role: WorkspaceRole | null, projectRoles: Record<string, ProjectRole> = {}) =>
  personPrincipal({ userId, memberships: [{ workspaceId: ws, role, projectRoles }] });

function agent(
  scopes: AgentScope[],
  options: { projectIds?: string[]; workspaceWide?: boolean } = {},
): AgentPrincipal {
  return {
    kind: 'agent',
    agentId: '55555555-5555-4555-8555-555555555555',
    tokenId: '66666666-6666-4666-8666-666666666666',
    workspaceId: ws,
    scopes,
    projectIds: options.projectIds ?? [p1],
    workspaceWide: options.workspaceWide ?? false,
  };
}

const renameParty = { workspaceId: ws, projectId: null, party: true } as const;

describe('renaming a party: card.update, judged by the workspace role (notes)', () => {
  it('an Owner, an Admin and a Member may; a Reviewer and a Viewer may not', () => {
    for (const role of ['owner', 'admin', 'member'] as const) {
      expect(can(person(role), 'card.update', renameParty)).toEqual({ allowed: true });
    }
    expect(can(person('reviewer'), 'card.update', renameParty)).toMatchObject({
      allowed: false,
      kind: 'forbidden',
      rule: 'R6',
    });
    expect(can(person('viewer'), 'card.update', renameParty)).toMatchObject({
      allowed: false,
      kind: 'forbidden',
      rule: 'R5',
    });
  });

  it('a project role does not allow it, a Member of a project included', () => {
    expect(can(person(null, { [p1]: 'member' }), 'card.update', renameParty)).toMatchObject({
      allowed: false,
      kind: 'forbidden',
      rule: 'R30',
    });
    // A Viewer of the workspace who is Member of a project is judged as a Viewer here.
    expect(can(person('viewer', { [p1]: 'member' }), 'card.update', renameParty)).toMatchObject({
      allowed: false,
      rule: 'R5',
    });
  });

  it('an agent needs cards:write and workspaceWide', () => {
    expect(can(agent(['cards:write']), 'card.update', renameParty)).toMatchObject({
      allowed: false,
      kind: 'forbidden',
      rule: 'R11',
    });
    expect(
      can(agent(['cards:write'], { workspaceWide: true }), 'card.update', renameParty),
    ).toEqual({ allowed: true });
    expect(
      can(agent(['cards:read'], { workspaceWide: true }), 'card.update', renameParty),
    ).toMatchObject({ allowed: false, rule: 'R12' });
  });

  it('a party has no project, and asking with one is a mistake of the caller', () => {
    expect(() =>
      can(person('owner'), 'card.update', { workspaceId: ws, projectId: p1, party: true }),
    ).toThrow(TypeError);
  });
});

describe('the events of the Board reach those who may read the card', () => {
  const cardTypes = eventTypesByArea.board.filter((type) => type !== 'party.renamed');

  it.each(cardTypes)('%s reaches whoever reads cards in the project, and no Tester', (type) => {
    for (const role of ['owner', 'admin', 'member', 'reviewer', 'viewer'] as const) {
      expect(canReadEvent(person(role), { workspaceId: ws, projectId: p1, type }).allowed).toBe(
        true,
      );
    }
    expect(
      canReadEvent(person(null, { [p1]: 'tester' }), { workspaceId: ws, projectId: p1, type }),
    ).toMatchObject({ allowed: false, kind: 'not_found' });
    expect(
      canReadEvent(person(null, { [p1]: 'member' }), { workspaceId: ws, projectId: p2, type }),
    ).toMatchObject({ allowed: false, kind: 'not_found' });
  });

  it.each(cardTypes)('%s reaches an agent with cards:read on that project only', (type) => {
    expect(
      canReadEvent(agent(['cards:read']), { workspaceId: ws, projectId: p1, type }).allowed,
    ).toBe(true);
    expect(
      canReadEvent(agent(['cards:read']), { workspaceId: ws, projectId: p2, type }).allowed,
    ).toBe(false);
    expect(
      canReadEvent(agent(['gates:read']), { workspaceId: ws, projectId: p1, type }).allowed,
    ).toBe(false);
    expect(
      canReadEvent(agent(['cards:write']), { workspaceId: ws, projectId: p1, type }).allowed,
    ).toBe(false);
  });

  it('party.renamed reaches people who read names, and no Tester', () => {
    const event = { workspaceId: ws, projectId: null, type: 'party.renamed' } as const;
    for (const role of ['owner', 'admin', 'member', 'reviewer', 'viewer'] as const) {
      expect(canReadEvent(person(role), event).allowed).toBe(true);
    }
    expect(canReadEvent(person(null, { [p1]: 'viewer' }), event).allowed).toBe(true);
    expect(canReadEvent(person(null, { [p1]: 'tester' }), event)).toMatchObject({
      allowed: false,
      kind: 'not_found',
    });
    expect(canReadEvent(personPrincipal({ userId }), event).allowed).toBe(false);
  });

  it('party.renamed reaches an agent only with workspaceWide and a read scope', () => {
    const event = { workspaceId: ws, projectId: null, type: 'party.renamed' } as const;
    expect(canReadEvent(agent(['cards:read']), event).allowed).toBe(false);
    expect(canReadEvent(agent(['cards:read'], { workspaceWide: true }), event).allowed).toBe(true);
    expect(canReadEvent(agent(['cards:write'], { workspaceWide: true }), event).allowed).toBe(
      false,
    );
  });
});

describe('the card actions of the role and scope tables', () => {
  it('no agent archives a card, whatever its scopes', () => {
    expect(
      can(agent(['cards:read', 'cards:write']), 'card.archive', { workspaceId: ws, projectId: p1 }),
    ).toMatchObject({ allowed: false, kind: 'forbidden', rule: 'R39' });
  });

  it('a Reviewer adds status lines and changes nothing else of a card', () => {
    const reviewer = person('reviewer');
    expect(can(reviewer, 'card.status.add', { workspaceId: ws, projectId: p1 }).allowed).toBe(true);
    for (const action of ['card.create', 'card.update', 'card.move', 'card.archive'] as const) {
      expect(can(reviewer, action, { workspaceId: ws, projectId: p1 })).toMatchObject({
        allowed: false,
        rule: 'R6',
      });
    }
  });

  it('a Viewer reads cards and writes nothing', () => {
    const viewer = person('viewer');
    expect(can(viewer, 'card.read', { workspaceId: ws, projectId: p1 }).allowed).toBe(true);
    for (const action of ['card.create', 'card.status.add', 'card.move'] as const) {
      expect(can(viewer, action, { workspaceId: ws, projectId: p1 })).toMatchObject({
        allowed: false,
        rule: 'R5',
      });
    }
  });

  it('a Tester reads no card', () => {
    expect(
      can(person(null, { [p1]: 'tester' }), 'card.read', { workspaceId: ws, projectId: p1 }),
    ).toMatchObject({ allowed: false, rule: 'R3' });
  });
});
