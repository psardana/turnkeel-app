import type { Page } from '@playwright/test';
import { callFrom, uniqueKey } from './cards.ts';
import type { Call } from './seed.ts';
import { callAsAgent } from './testing.ts';

/**
 * Launch for the browser tests: a project whose gate and listing files an
 * agent syncs through the REST API, as `turnkeel sync` does. The names are made up for
 * the tests; they are not the demo's content.
 */

/** A date `days` from today, as the server counts days (UTC). */
export function dayFromToday(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The gate files: a human gate by hand with a due date, an agent's, a check, two parties. */
export function gateFiles(agentName: string, screensPass: 'human' | 'agent' = 'human') {
  return [
    {
      path: '.turnkeel/gates/app-store.md',
      text: `---
area: App Store
waitsOn: @owner
---

## Screenshots uploaded for every locale
- id: screens
- pass: ${screensPass}
- due: ${dayFromToday(3)}
- byHand: true
- where: App Store Connect, App Store tab, each locale
- link: https://example.com/console

All five sizes.
English and German.

## Build uploaded
- id: upload
- pass: agent
- waitsOn: agent:${agentName}

## Review status is Ready for distribution
- id: asc-review
- pass: check
- check: app-store-connect.review-status
- waitsOn: party:Apple
- params:
  - platform: ios
`,
    },
    {
      path: '.turnkeel/gates/legal.md',
      text: `---
area: Legal
waitsOn: party:Counsel
---

## Privacy policy reviewed
- id: privacy
- pass: human

The policy names every service that sees data.
`,
    },
  ];
}

export const listingFile = {
  path: '.turnkeel/listings/chrome.md',
  text: `---
id: chrome-web-store
title: Chrome Web Store
store: chrome
---

Fill these in on the developer dashboard.

| Fact | Value |
|---|---|
| Category | Productivity |

## Store listing

Shown to everyone who finds the extension.

### Name
- id: name
- limit: 20

Harbor Clipper for Teams and Families

### Summary
- id: summary
- limit: 132
- where: Store listing tab, Summary
- link: https://example.com/devconsole
- note: The store cuts the summary off in search results, so the first words matter.

Save any page with one click.

## Steps

### Accept the developer agreement
- id: agree
- do: Press Accept on the agreement page
- when: Before the first upload
`,
};

export interface SeededLaunch {
  project: { id: string; key: string };
  agent: { id: string; name: string };
  agentCall: Call;
  /** The agent's token, for the real `turnkeel sync` (gates:sync on the project). */
  token: string;
  card: { id: string; key: string };
}

/**
 * A project with gates, a held change on its human gate, a listing, a card to do by hand
 * and a launch date twelve days away.
 */
export async function seedLaunch(page: Page, key = uniqueKey()): Promise<SeededLaunch> {
  const call = callFrom(page);
  const project = (await call('POST', '/workspaces/my-workspace/projects', {
    name: `Harbor ${key}`,
    key,
    slug: key.toLowerCase(),
    kind: 'app',
  })) as { id: string; key: string };
  const agent = (await call('POST', '/workspaces/my-workspace/agents', {
    name: `releaser-${key.toLowerCase()}`,
    kind: 'script',
  })) as { id: string; name: string };
  const token = (await call('POST', `/agents/${agent.id}/tokens`, {
    name: 'Sync',
    scopes: ['gates:sync', 'gates:read', 'gates:check', 'cards:read'],
    projectIds: [project.id],
    // A gate file may name a new party, which belongs to the workspace.
    workspaceWide: true,
  })) as { value: string };
  const agentCall = callAsAgent(page, token.value);
  await agentCall('POST', `/workspaces/my-workspace/projects/${key}/gates/sync`, {
    files: gateFiles(agent.name),
  });
  // The human gate's pass moves to agent: a change that weakens a human gate is held.
  await agentCall('POST', `/workspaces/my-workspace/projects/${key}/gates/sync`, {
    files: gateFiles(agent.name, 'agent'),
  });
  await agentCall('POST', `/workspaces/my-workspace/projects/${key}/listings/sync`, {
    files: [listingFile],
  });
  await call('PATCH', `/workspaces/my-workspace/projects/${key}`, {
    launchDate: dayFromToday(12),
  });
  const me = (await call('GET', '/me')) as { user: { id: string } };
  const view = (await call('POST', `/workspaces/my-workspace/projects/${key}/cards`, {
    title: 'Fill in the privacy form by hand',
    owner: { kind: 'user', id: me.user.id },
    byHand: true,
  })) as { card: { id: string; key: string } };
  return {
    project,
    agent: { id: agent.id, name: agent.name },
    agentCall,
    token: token.value,
    card: { id: view.card.id, key: view.card.key },
  };
}
