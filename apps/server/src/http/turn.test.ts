import { testEngines } from '@turnkeel/db/testing';
import {
  HUMAN_TEXT_NOTICE,
  agentTurnAnswerSchema,
  turnAnswerSchema,
  type Agent,
  type CardView,
  type CreateTokenResponse,
  type TurnAnswer,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  type Session,
  type TestServer,
  type World,
} from '../testing/harness.js';

/**
 * `GET /workspaces/:ws/turn`: the lines and the counts of Your
 * turn, for a person of each role and for an agent token.
 */
describe.each(testEngines)('Your turn on %s', (engine) => {
  let t: TestServer;
  let w: World;
  /** Holds only the Member role in the project `web`. */
  let pat: Session;
  let patId: string;
  let bot: Agent;
  let cardsReader: CreateTokenResponse;

  const cards: Record<string, CardView> = {};

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    pat = await t.join(w.owner, 'acme', 'pat@example.com', 'member', {
      projectId: w.web.id,
      name: 'Pat Project',
    });
    const people = await bodyOf<{ people: { userId: string; name: string }[] }>(
      await t.get('/api/v1/workspaces/acme/people', w.owner),
    );
    patId = people.people.find((person) => person.name === 'Pat Project')!.userId;
    bot = await bodyOf<Agent>(
      await t.post('/api/v1/workspaces/acme/agents', { name: 'builder', kind: 'script' }, w.owner),
    );
    cardsReader = await token(['cards:read']);

    const make = async (name: string, body: Record<string, unknown>, project = 'app') => {
      const response = await t.post(
        `/api/v1/workspaces/acme/projects/${project}/cards`,
        { title: name, ...body },
        w.owner,
      );
      expect(response.status, name).toBe(201);
      cards[name] = await bodyOf<CardView>(response);
      return cards[name];
    };
    const mine = await make('Mia first', { owner: '@mia-member' });
    await make('Mia second', { owner: '@mia-member', column: 'doing' });
    await make('Behind Mia', { owner: '@olive', blockedBy: [mine.card.id] });
    await make('Olive', { owner: '@olive' });
    await make('Rex', { owner: '@rex-reviewer' });
    await make('Vic', { owner: '@vic-viewer' });
    await make('Agent', { owner: 'agent:builder' });
    await make('Apple', { owner: '@mia-member', waitingFor: { party: 'party:Apple' } });
    await make('Later', { owner: '@mia-member', waitingFor: { until: '2099-01-01' } });
    await make('Due', { owner: '@mia-member', waitingFor: { until: '2020-01-01' } });
    await make('Nobody', {});
    await make('Done', { owner: '@mia-member', column: 'done' });
    const archived = await make('Archived', { owner: '@mia-member' });
    expect((await t.post(`/api/v1/cards/${archived.card.id}/archive`, {}, w.owner)).status).toBe(
      200,
    );
    await make('Web for Pat', { owner: { kind: 'user', id: patId } }, 'web');
    await make('Web for Mia', { owner: '@mia-member' }, 'web');
    // A status line after the card was made: it is who handed the card over, and when.
    await t.post(`/api/v1/cards/${mine.card.id}/status`, { text: 'Half way' }, w.admin);
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  async function token(scopes: string[], projectIds?: string[]): Promise<CreateTokenResponse> {
    const response = await t.post(
      `/api/v1/agents/${bot.id}/tokens`,
      { name: 'CI', scopes, projectIds: projectIds ?? [w.app.id] },
      w.owner,
    );
    expect(response.status).toBe(201);
    return bodyOf<CreateTokenResponse>(response);
  }

  const turn = async (as: Session, query = ''): Promise<TurnAnswer> => {
    const response = await t.get(`/api/v1/workspaces/acme/turn${query}`, as);
    expect(response.status).toBe(200);
    return turnAnswerSchema.parse(await response.json());
  };

  const titles = (answer: TurnAnswer) => answer.lines.map((line) => line.title);

  it('lists what waits on the viewer, newest first, with the counts, and writes nothing', async () => {
    const before = (await eventsOf(t, 'acme')).length;
    const answer = await turn(w.member);
    expect([...titles(answer)].sort()).toEqual(
      ['Due', 'Mia first', 'Mia second', 'Web for Mia'].sort(),
    );
    // The status line came last, so its card is on top, handed over by the Admin.
    expect(answer.lines[0]).toMatchObject({
      kind: 'card',
      tab: 'board',
      title: 'Mia first',
      ref: { id: cards['Mia first']!.card.id, key: cards['Mia first']!.card.key },
      turn: { holder: { kind: 'user', id: w.ids.member }, reason: 'owner' },
      count: 1,
      from: { kind: 'user', id: w.ids.admin },
      context: { statusLine: 'Half way', column: 'todo' },
    });
    expect(answer.counts).toEqual({
      yourTurn: 4,
      tabs: {
        board: 4,
        agents: 0,
        launch: 0,
        testing: 0,
        review: 0,
        decisions: 0,
        inbox: 0,
        money: 0,
        releases: 0,
      },
    });
    expect(answer.total).toBe(4);
    expect(answer.nextAfter).toBeUndefined();
    expect(answer.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(answer.todayEndsAt).getTime()).toBeGreaterThan(Date.now());
    expect((await eventsOf(t, 'acme')).length).toBe(before);
  });

  it("a card blocked by the viewer's own open card is in Waiting on others and is not counted", async () => {
    const mine = await turn(w.member);
    expect(titles(mine)).not.toContain('Behind Mia');
    const others = await turn(w.member, '?list=others');
    const line = others.lines.find((one) => one.title === 'Behind Mia');
    expect(line).toMatchObject({
      group: { kind: 'behind_you' },
      turn: {
        holder: { kind: 'user', id: w.ids.member },
        reason: 'blocked',
        via: cards['Mia first']!.card.id,
      },
    });
    expect(others.counts).toEqual(mine.counts);
  });

  it('Waiting on others is grouped in its order, with each group counted', async () => {
    const others = await turn(w.member, '?list=others&project=app');
    expect(others.groups?.map((entry) => entry.group.kind)).toEqual([
      'behind_you',
      'agent',
      'person',
      'person',
      'person',
      'party',
      'until',
      'unassigned',
    ]);
    expect(others.groups?.reduce((sum, entry) => sum + entry.count, 0)).toBe(others.total);
    // People by name: Olive Owner, Rex Reviewer, Vic Viewer.
    const people = others.lines
      .filter((line) => line.group?.kind === 'person')
      .map((line) => line.title);
    expect(people).toEqual(['Olive', 'Rex', 'Vic']);
    expect(others.lines.find((line) => line.title === 'Later')?.group).toEqual({
      kind: 'until',
      date: '2099-01-01',
    });
    // A done card and an archived one are in neither list.
    expect(titles(others)).not.toContain('Done');
    expect(titles(others)).not.toContain('Archived');
  });

  it('narrows the lines by kind and by project, never the counts of the answer', async () => {
    const onlyCards = await turn(w.member, '?kind=card');
    expect(onlyCards.total).toBe(4);
    const gates = await turn(w.member, '?kind=gate');
    expect(gates.lines).toEqual([]);
    expect(gates.total).toBe(0);
    expect(gates.counts.yourTurn).toBe(4);
    const app = await turn(w.member, '?project=APP');
    expect(titles(app)).not.toContain('Web for Mia');
    expect(app.counts.yourTurn).toBe(3);
    expect((await turn(w.member, '?project=web')).counts.yourTurn).toBe(1);
  });

  it('pages: nextAfter of one page is after of the next', async () => {
    const first = await turn(w.member, '?limit=3');
    expect(first.lines).toHaveLength(3);
    expect(first.nextAfter).toBeDefined();
    const second = await turn(w.member, `?limit=3&after=${encodeURIComponent(first.nextAfter!)}`);
    expect(second.lines).toHaveLength(1);
    expect(second.nextAfter).toBeUndefined();
    expect([...titles(first), ...titles(second)]).toEqual(titles(await turn(w.member)));
    expect((await t.get('/api/v1/workspaces/acme/turn?limit=0', w.member)).status).toBe(400);
  });

  it('a Reviewer and a Viewer get the cards that name them', async () => {
    expect(titles(await turn(w.reviewer))).toEqual(['Rex']);
    expect(titles(await turn(w.viewer))).toEqual(['Vic']);
    expect((await turn(w.viewer)).counts.tabs.board).toBe(1);
  });

  it('a Tester gets no Card line, no count, and an empty other list', async () => {
    const mine = await turn(w.tester);
    expect(mine.lines).toEqual([]);
    expect(mine.counts.yourTurn).toBe(0);
    expect((await turn(w.tester, '?list=others')).lines).toEqual([]);
    expect((await turn(w.tester, '?project=app')).lines).toEqual([]);
  });

  it('a person with a role in one project gets that project alone, and the one 404 for another', async () => {
    const answer = await turn(pat);
    expect(titles(answer)).toEqual(['Web for Pat']);
    const others = await turn(pat, '?list=others');
    expect(others.lines.every((line) => line.projectId === w.web.id)).toBe(true);
    expect(titles(others)).toEqual(['Web for Mia']);
    const response = await t.get('/api/v1/workspaces/acme/turn?project=app', pat);
    expect(response.status).toBe(404);
    expect((await t.get('/api/v1/workspaces/acme/turn', w.stranger)).status).toBe(404);
    expect((await t.get('/api/v1/workspaces/acme/turn?project=nope', w.member)).status).toBe(404);
  });

  it('an agent gets the cards that wait on it, the titles a person wrote wrapped, and the notice', async () => {
    const response = await t.request('GET', '/api/v1/workspaces/acme/turn', {
      headers: { authorization: `Bearer ${cardsReader.value}` },
    });
    expect(response.status).toBe(200);
    const answer = agentTurnAnswerSchema.parse(await response.json());
    expect(answer.notice).toBe(HUMAN_TEXT_NOTICE);
    expect(answer.lines).toHaveLength(1);
    expect(answer.lines[0]).toMatchObject({
      title: { kind: 'human_text', by: 'a person', text: 'Agent' },
      turn: { holder: { kind: 'agent', id: bot.id }, reason: 'owner' },
    });
    expect(answer.counts.tabs.board).toBe(1);
    const others = agentTurnAnswerSchema.parse(
      await (
        await t.request('GET', '/api/v1/workspaces/acme/turn?list=others', {
          headers: { authorization: `Bearer ${cardsReader.value}` },
        })
      ).json(),
    );
    // Only the project on its token.
    expect(others.lines.every((line) => line.projectId === w.app.id)).toBe(true);
    // A status line a person wrote reaches the agent wrapped, with who wrote it.
    const status = others.lines.find((line) => line.ref.id === cards['Mia first']!.card.id);
    expect(status?.group).toEqual({ kind: 'person', holder: { kind: 'user', id: w.ids.member } });
    expect(
      status?.context && 'statusLine' in status.context && status.context.statusLine,
    ).toMatchObject({
      kind: 'human_text',
      by: 'Adam Admin (admin)',
      text: 'Half way',
    });
  });

  it('an agent with another read scope gets no Card line; one with no read scope is refused', async () => {
    const gates = await token(['gates:read']);
    const answer = await t.request('GET', '/api/v1/workspaces/acme/turn', {
      headers: { authorization: `Bearer ${gates.value}` },
    });
    expect(answer.status).toBe(200);
    expect((await bodyOf<TurnAnswer>(answer)).lines).toEqual([]);
    const writer = await token(['cards:write']);
    const refused = await t.request('GET', '/api/v1/workspaces/acme/turn', {
      headers: { authorization: `Bearer ${writer.value}` },
    });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).rule).toBe('R12');
    const outside = await t.request('GET', '/api/v1/workspaces/acme/turn?project=web', {
      headers: { authorization: `Bearer ${cardsReader.value}` },
    });
    expect(outside.status).toBe(404);
  });

  it('follows a card as it is handed on: the line leaves one list and joins the other', async () => {
    const card = cards['Mia second']!;
    const moved = await t.post(`/api/v1/cards/${card.card.id}/move`, { owner: '@olive' }, w.member);
    expect(moved.status).toBe(200);
    expect(titles(await turn(w.member))).not.toContain('Mia second');
    expect(titles(await turn(w.owner))).toContain('Mia second');
    await t.post(`/api/v1/cards/${card.card.id}/move`, { owner: '@mia-member' }, w.member);
  });
});
