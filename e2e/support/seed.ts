/**
 * Cards for the browser tests of Your turn and the Board, made through the REST API as
 * the local owner. The names are made up
 * for the tests; they are not the demo's content.
 */

/** Calls the API as the browser's session does. */
export type Call = (method: string, path: string, body?: unknown) => Promise<unknown>;

export interface SeedCard {
  id: string;
  key: string;
  title: string;
}

export interface Seeded {
  project: { key: string; name: string; id: string };
  agent: { id: string; name: string };
  cards: Record<string, SeedCard>;
}

interface View {
  card: { id: string; key: string; title: string };
}

/**
 * A project with one card in each place of the Board: three in Your turn (two in To do,
 * one in In progress), one with an agent, one that waits on a party, one until a date,
 * one blocked by a card of Your turn, one unassigned and one done.
 */
export async function seedBoard(call: Call, workspace: string, key: string): Promise<Seeded> {
  const project = (await call('POST', `/workspaces/${workspace}/projects`, {
    name: `Harbor ${key}`,
    key,
    slug: key.toLowerCase(),
    kind: 'app',
  })) as { id: string; key: string; name: string };
  const agent = (await call('POST', `/workspaces/${workspace}/agents`, {
    name: `builder-${key.toLowerCase()}`,
    kind: 'claude-code',
  })) as { id: string; name: string };
  // A card is given only to an agent with a token that reads cards in its project.
  await call('POST', `/agents/${agent.id}/tokens`, {
    name: 'Seed',
    scopes: ['cards:read', 'cards:write'],
    projectIds: [project.id],
  });
  const me = (await call('GET', '/me')) as { user: { id: string } };
  const you = { kind: 'user', id: me.user.id };

  const cards: Record<string, SeedCard> = {};
  const make = async (name: string, body: Record<string, unknown>, status?: string) => {
    const view = (await call('POST', `/workspaces/${workspace}/projects/${key}/cards`, {
      title: body.title ?? name,
      ...body,
    })) as View;
    if (status) await call('POST', `/cards/${view.card.id}/status`, { text: status });
    cards[name] = { id: view.card.id, key: view.card.key, title: view.card.title };
    return view.card;
  };

  await make(
    'first',
    { title: 'Write the store description', owner: you, priority: 'high', area: 'Store' },
    'The first draft is in the doc. It needs a shorter opening line.',
  );
  await make(
    'second',
    { title: 'Check the export on a small screen', owner: you },
    'Works on a phone; the tablet layout is next.',
  );
  await make(
    'doing',
    { title: 'Fix the sync on slow networks', owner: you, column: 'doing', priority: 'low' },
    'Retries now wait longer between tries.',
  );
  await make(
    'agent',
    { title: 'Write the release notes', owner: { kind: 'agent', id: agent.id } },
    'Drafted from the merged pull requests.',
  );
  await make('party', {
    title: 'Get the review back from the store',
    owner: you,
    waitingFor: { party: 'party:Store review', note: 'Sent on Monday' },
  });
  await make('until', {
    title: 'Renew the certificate',
    owner: you,
    waitingFor: { until: '2099-01-15' },
  });
  const blocker = cards.first!;
  await make('blocked', { title: 'Publish the store page', owner: you, blockedBy: [blocker.id] });
  await make('unassigned', { title: 'Pick a launch date' });
  await make('done', { title: 'Set up the project', owner: you, column: 'done' });
  return { project, agent: { id: agent.id, name: agent.name }, cards };
}
