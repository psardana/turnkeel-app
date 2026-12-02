import { describe, expect, it } from 'vitest';
import { personPrincipal, type AgentPrincipal } from './principal.js';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const otherProject = '33333333-3333-4333-8333-333333333333';
const agent = { id: '44444444-4444-4444-8444-444444444444', disabledAt: null };
const now = new Date('2026-11-11T12:00:00Z');

const token = (fields: Partial<HolderToken> = {}): HolderToken => ({
  id: '55555555-5555-4555-8555-555555555555',
  agentId: agent.id,
  workspaceId,
  scopes: ['cards:read'],
  projectIds: [projectId],
  workspaceWide: false,
  revokedAt: null,
  expiresAt: null,
  ...fields,
});

const agentPrincipal = (workspaceWide: boolean): AgentPrincipal => ({
  kind: 'agent',
  agentId: agent.id,
  tokenId: 't',
  workspaceId,
  scopes: ['cards:write'],
  projectIds: [projectId],
  workspaceWide,
});

describe('canCreateParty', () => {
  it('an agent token makes a party only with workspaceWide; a person who writes the card may', () => {
    expect(canCreateParty(personPrincipal({ userId: 'u' })).allowed).toBe(true);
    expect(canCreateParty(agentPrincipal(true)).allowed).toBe(true);
    const narrow = canCreateParty(agentPrincipal(false));
    expect(narrow).toMatchObject({ allowed: false, kind: 'forbidden', rule: 'R11' });
  });
});

describe('canCreatePartyInGateSync', () => {
  const place = { workspaceId, projectId };
  const syncer = (fields: Partial<AgentPrincipal> = {}): AgentPrincipal => ({
    ...agentPrincipal(false),
    scopes: ['gates:sync'],
    ...fields,
  });

  it('a sync with gates:sync on the project makes a party its gate files name, without workspaceWide', () => {
    expect(canCreatePartyInGateSync(syncer(), place).allowed).toBe(true);
    expect(canCreatePartyInGateSync(syncer({ workspaceWide: true }), place).allowed).toBe(true);
    // The same token makes no party any other way.
    expect(canCreateParty(syncer())).toMatchObject({ allowed: false, rule: 'R11' });
  });

  it('not without gates:sync, and not in a project that is not on the token', () => {
    expect(canCreatePartyInGateSync(syncer({ scopes: ['cards:write'] }), place).allowed).toBe(
      false,
    );
    expect(
      canCreatePartyInGateSync(syncer(), { workspaceId, projectId: otherProject }).allowed,
    ).toBe(false);
    expect(
      canCreatePartyInGateSync(syncer({ workspaceWide: true }), {
        workspaceId,
        projectId: otherProject,
      }).allowed,
    ).toBe(false);
  });
});

describe('agentCanHoldCard', () => {
  const place = { workspaceId, projectId };

  it('is true for an agent with a working token that reads cards in the project', () => {
    expect(agentCanHoldCard(agent, [token()], place, now)).toBe(true);
    expect(agentCanHoldCard(agent, [token({ workspaceWide: true })], place, now)).toBe(true);
  });

  it('is false with no token, or only tokens that are revoked, expired, elsewhere or without a read of cards', () => {
    expect(agentCanHoldCard(agent, [], place, now)).toBe(false);
    for (const one of [
      token({ revokedAt: new Date('2026-11-01') }),
      token({ expiresAt: new Date('2026-11-11T11:59:59Z') }),
      token({ projectIds: [otherProject] }),
      token({ projectIds: [otherProject], workspaceWide: true }),
      token({ scopes: ['docs:read'] }),
      token({ workspaceId: '66666666-6666-4666-8666-666666666666' }),
      token({ agentId: '77777777-7777-4777-8777-777777777777' }),
    ]) {
      expect(agentCanHoldCard(agent, [one], place, now), JSON.stringify(one)).toBe(false);
    }
  });

  it('is false for a disabled agent, whatever its tokens', () => {
    expect(agentCanHoldCard({ ...agent, disabledAt: now }, [token()], place, now)).toBe(false);
  });
});
