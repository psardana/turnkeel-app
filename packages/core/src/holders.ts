import { can } from './can.js';
import { allow, forbid, type Decision } from './decision.js';
import { messages } from './messages.js';
import type { AgentPrincipal, Principal } from './principal.js';
import { tokenUsable, type AgentState, type TokenState } from './tokens.js';

/**
 * Who may hold a card, and who may make a party by naming it.
 */

/**
 * A party belongs to the workspace, so making one is a write with no project: an agent
 * token needs `workspaceWide` for it. A person who may write the card may name a
 * new party in it.
 */
export function canCreateParty(principal: Principal): Decision {
  if (principal.kind === 'agent' && !principal.workspaceWide) {
    return forbid(messages.partyNeedsWorkspaceWide, 'R11');
  }
  return allow;
}

/**
 * The one exception to `canCreateParty`: a
 * gate sync that may run in the project makes a party its gate files name in `waitsOn`,
 * also for a token that lists only that project and has no `workspaceWide`. A gate file
 * is reviewed in the product's repository, and a template names its stores before the
 * workspace has them. Every other way an agent might make a party stays with
 * `canCreateParty`.
 */
export function canCreatePartyInGateSync(
  principal: Principal,
  place: { workspaceId: string; projectId: string },
): Decision {
  return can(principal, 'gate.sync', place);
}

/** An agent's token as `agentCanHoldCard` reads it. */
export interface HolderToken extends TokenState {
  readonly id: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly scopes: readonly string[];
  readonly projectIds: readonly string[];
  readonly workspaceWide: boolean;
}

/**
 * True when the agent can read cards in the project: it is not disabled, and one of its
 * tokens works now, names the project and has a scope that reads cards. A card is
 * not given to an agent that would never see it, as it is not given to a person who
 * does not read cards there.
 */
export function agentCanHoldCard(
  agent: AgentState & { readonly id: string },
  tokens: readonly HolderToken[],
  place: { workspaceId: string; projectId: string },
  now: Date,
): boolean {
  if (agent.disabledAt !== null) return false;
  return tokens.some((token) => {
    if (token.agentId.toLowerCase() !== agent.id.toLowerCase()) return false;
    if (!tokenUsable(token, agent, now)) return false;
    const principal: AgentPrincipal = {
      kind: 'agent',
      agentId: token.agentId,
      tokenId: token.id,
      workspaceId: token.workspaceId,
      scopes: token.scopes,
      projectIds: token.projectIds,
      workspaceWide: token.workspaceWide,
    };
    return can(principal, 'card.read', place).allowed;
  });
}
