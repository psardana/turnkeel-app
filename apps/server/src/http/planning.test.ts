import { addDays, dayIn } from '@turnkeel/core';
import { testEngines } from '@turnkeel/db/testing';
import {
  standardScopes,
  calendarSchema,
  cardViewSchema,
  ganttSchema,
  timelineSchema,
  type Agent,
  type Board,
  type CardView,
  type Checklist,
  type Gantt,
  type Label,
  type Milestone,
  type Project,
  type RecurrenceRule,
  type SavedView,
  type SavedViewList,
  type TimeEntry,
  type TimeTotals,
  type TurnAnswer,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '../log.js';
import { makeRecurringCards } from '../services/recurrence.js';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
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

/*
 * Planning through the API, one block per rule of
 * planning: R72 to R82. The pure parts are tested in `packages/core/src/planning.test.ts`.
 */

const quiet: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

describe.each(testEngines)('planning on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let every: AgentClient;
  let planner: AgentClient;
  let calls = 0;

  const base = '/api/v1/workspaces/acme/projects/app';
  const today = () => dayIn(new Date(), 'UTC');

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'planner');
    // Every scope there is, both projects and workspace-wide: still no human-only action.
    every = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, [...standardScopes], [w.app.id, w.web.id], {
        workspaceWide: true,
      }),
    );
    planner = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['cards:read', 'cards:write', 'planning:write'],
        [w.app.id],
      ),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const card = async (
    fields: Record<string, unknown> = {},
    as: Session = w.owner,
    project = 'app',
  ) => {
    const response = await t.post(
      `/api/v1/workspaces/acme/projects/${project}/cards`,
      { title: 'A card', owner: '@olive', ...fields },
      as,
    );
    expect(response.status).toBe(201);
    return bodyOf<CardView>(response);
  };
  const milestone = async (key: string, on: string, project = 'app', as: Session = w.owner) => {
    const response = await t.post(
      `/api/v1/workspaces/acme/projects/${project}/milestones`,
      { key, name: `Milestone ${key}`, on },
      as,
    );
    expect(response.status).toBe(201);
    return bodyOf<Milestone>(response);
  };
  const label = async (name: string, project = 'app') => {
    const response = await t.post(
      `/api/v1/workspaces/acme/projects/${project}/labels`,
      { name, colour: 'blue' },
      w.owner,
    );
    expect(response.status).toBe(201);
    return bodyOf<Label>(response);
  };
  const plan = (id: string, json: unknown, as: Session = w.owner) =>
    t.post(`/api/v1/cards/${id}/plan`, json, as);
  const rpc = (token: string, method: string, params: unknown = {}) =>
    t.request('POST', '/mcp', {
      json: { jsonrpc: '2.0', id: (calls += 1), method, params },
      headers: {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        authorization: `Bearer ${token}`,
      },
    });
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const response = await rpc(token, 'tools/call', { name, arguments: args });
    return ((await response.json()) as { result: ToolResult }).result;
  };
  const setPlanning = async (planning: Record<string, boolean>) => {
    const response = await t.patch('/api/v1/workspaces/acme', { planning }, w.owner);
    expect(response.status).toBe(200);
  };

  describe('a plan changes its four fields and nothing else', () => {
    it('sets the dates, milestone and labels, and moves neither rev nor updatedAt nor the turn', async () => {
      const m = await milestone('r81', '2026-12-01');
      const l = await label('R81 label');
      const blocker = await card({ title: 'Blocker' });
      const view = await card({ blockedBy: [blocker.card.id] });
      const response = await plan(view.card.id, {
        dueOn: '2026-12-01',
        startOn: '2026-12-05',
        milestone: 'r81',
        addLabels: ['R81 label'],
      });
      expect(response.status).toBe(200);
      const planned = cardViewSchema.parse(await response.json());
      expect(planned.card).toMatchObject({
        dueOn: '2026-12-01',
        // A start after the due date is not refused.
        startOn: '2026-12-05',
        milestoneId: m.id,
        labelIds: [l.id],
        rev: view.card.rev,
        updatedAt: view.card.updatedAt,
        owner: view.card.owner,
        column: view.card.column,
        rank: view.card.rank,
        blockedBy: view.card.blockedBy,
      });
      expect(planned.turn).toEqual(view.turn);
      expect(planned.labels.map((one) => one.name)).toEqual(['R81 label']);
      expect(planned.milestone?.key).toBe('r81');
      const events = (await eventsOf(t, 'acme')).filter(
        (event) => event.type === 'card.planned' && event.subject.id === view.card.id,
      );
      expect(events).toHaveLength(1);
      expect(events[0]?.data).toMatchObject({
        dueOn: [null, '2026-12-01'],
        labels: { added: [l.id], removed: [] },
      });
      // A plan that changes nothing writes nothing.
      expect((await plan(view.card.id, { dueOn: '2026-12-01' })).status).toBe(200);
      expect(
        (await eventsOf(t, 'acme')).filter(
          (event) => event.type === 'card.planned' && event.subject.id === view.card.id,
        ),
      ).toHaveLength(1);
    });

    it('a Reviewer may not plan a card (R6), an archived card is 409, and a plan by key works for an agent', async () => {
      const view = await card();
      expect((await plan(view.card.id, { dueOn: '2026-12-01' }, w.reviewer)).status).toBe(403);
      const byKey = await planner.post(`/api/v1/workspaces/acme/cards/${view.card.key}/plan`, {
        dueOn: '2026-12-02',
      });
      expect(byKey.status).toBe(200);
      expect((await bodyOf<CardView>(byKey)).card.dueOn).toBe('2026-12-02');
      await t.post(`/api/v1/cards/${view.card.id}/archive`, {}, w.owner);
      expect((await errorOf(await plan(view.card.id, { dueOn: null }))).code).toBe('card_archived');
    });

    it('plan_card over MCP returns the card and its turn, which the plan does not change (R72)', async () => {
      const view = await card();
      const result = await tool(planner.value, 'plan_card', {
        card: view.card.key,
        dueOn: '2026-11-01',
      });
      expect(result.isError).toBeUndefined();
      const answer = result.structuredContent as unknown as CardView;
      expect(answer.card.dueOn).toBe('2026-11-01');
      expect(answer.turn).toEqual(view.turn);
      expect(answer.overdue).toBe(true);
    });
  });

  describe('a date changes no turn; overdue by the workspace date everywhere', () => {
    it('Your turn, the Board, the Calendar and list_cards agree on overdue, and the lines do not move', async () => {
      const before = await bodyOf<TurnAnswer>(
        await t.get('/api/v1/workspaces/acme/turn?project=app&list=mine&limit=100', w.owner),
      );
      const overdue = await card({ title: 'Late one', dueOn: addDays(today(), -2) });
      const due = await card({ title: 'Due today', dueOn: today() });
      const turn = await bodyOf<TurnAnswer>(
        await t.get('/api/v1/workspaces/acme/turn?project=app&list=mine&limit=100', w.owner),
      );
      expect(turn.counts.yourTurn).toBe(before.counts.yourTurn + 2);
      const lineOf = (id: string) => turn.lines.find((line) => line.ref.id === id);
      expect(lineOf(overdue.card.id)?.context).toMatchObject({ overdue: true });
      expect(lineOf(due.card.id)?.context).toMatchObject({ overdue: false, dueOn: today() });
      expect(lineOf(overdue.card.id)?.turn).toEqual(overdue.turn);

      const board = await bodyOf<Board>(await t.get(`${base}/cards?due=overdue`, w.owner));
      const tiles = board.groups.flatMap((group) =>
        group.rows.flatMap((row) => [...row.todo, ...row.doing]),
      );
      expect(tiles.map((tile) => tile.card.id)).toContain(overdue.card.id);
      expect(tiles.map((tile) => tile.card.id)).not.toContain(due.card.id);
      expect(tiles.every((tile) => tile.overdue)).toBe(true);

      const calendar = calendarSchema.parse(
        await (
          await t.get(`${base}/calendar?from=${addDays(today(), -5)}&to=${today()}`, w.owner)
        ).json(),
      );
      expect(calendar.cards.find((one) => one.id === overdue.card.id)?.overdue).toBe(true);
      expect(calendar.cards.find((one) => one.id === due.card.id)?.overdue).toBe(false);

      const listed = await tool(planner.value, 'list_cards', { due: 'overdue' });
      const items = (
        listed.structuredContent as { items: { card: { id: string }; overdue: boolean }[] }
      ).items;
      expect(items.map((item) => item.card.id)).toContain(overdue.card.id);
      expect(items.every((item) => item.overdue)).toBe(true);
    });

    it('overdue goes by the workspace time zone', async () => {
      const zone = 'Pacific/Kiritimati';
      expect((await t.patch('/api/v1/workspaces/acme', { timeZone: zone }, w.owner)).status).toBe(
        200,
      );
      try {
        const there = dayIn(new Date(), zone);
        const view = await card({ dueOn: addDays(there, -1) });
        expect(view.planToday).toBe(there);
        expect(view.overdue).toBe(true);
        const onTheDay = await card({ dueOn: there });
        expect(onTheDay.overdue).toBe(false);
      } finally {
        await t.patch('/api/v1/workspaces/acme', { timeZone: 'UTC' }, w.owner);
      }
      expect(
        (
          await errorOf(
            await t.patch('/api/v1/workspaces/acme', { timeZone: 'Mars/Base' }, w.owner),
          )
        ).code,
      ).toBe('unprocessable');
    });
  });

  describe('the labels and milestones of the item own project', () => {
    it('refuses a label or a milestone of another project, or a removed one, on every channel', async () => {
      await milestone('elsewhere', '2026-12-01', 'web');
      await label('Web only', 'web');
      const view = await card();
      const unknownMilestone = await errorOf(await plan(view.card.id, { milestone: 'elsewhere' }));
      expect(unknownMilestone).toMatchObject({ code: 'unknown_milestone', rule: 'R74' });
      expect((await errorOf(await plan(view.card.id, { addLabels: ['Web only'] }))).code).toBe(
        'unknown_label',
      );
      const byTool = await tool(planner.value, 'plan_card', {
        card: view.card.key,
        addLabels: ['Web only'],
      });
      expect(byTool.isError).toBe(true);
      expect(byTool.content[0]?.text).toMatch(/^R74:/);
      const created = await t.post(`${base}/cards`, { title: 'x', labels: ['Nope'] }, w.owner);
      expect((await errorOf(created)).code).toBe('unknown_label');
      const posted = await every.put('/api/v1/workspaces/acme/projects/app/builds/b-r74', {
        build: { title: 'B', platform: 'ios', milestone: 'elsewhere' },
        features: [],
      });
      expect(posted.status).toBe(422);
      const synced = await every.post(`${base}/gates/sync`, {
        files: [
          {
            path: '.turnkeel/gates/r74.md',
            text: '## A gate\n- id: r74-gate\n- waitsOn: @olive\n- milestone: elsewhere\n',
          },
        ],
      });
      expect(synced.status).toBe(422);
      expect((await errorOf(synced)).message).toMatch(/r74\.md:4/);
    });

    it('a milestone a gate names is not removed (409 milestone_in_use, nothing changed); a label goes off every card and rule', async () => {
      const m = await milestone('gated', '2026-12-10');
      const synced = await t.post(
        `${base}/gates/sync`,
        {
          files: [
            {
              path: '.turnkeel/gates/gated.md',
              text: '## A gate\n- id: gated-gate\n- waitsOn: @olive\n- milestone: gated\n',
            },
          ],
        },
        w.owner,
      );
      expect(synced.status).toBe(200);
      const refused = await t.delete(`/api/v1/milestones/${m.id}`, w.owner);
      expect(refused.status).toBe(409);
      expect((await errorOf(refused)).code).toBe('milestone_in_use');
      const plan = await bodyOf<{ items: Milestone[] }>(await t.get(`${base}/milestones`, w.owner));
      expect(plan.items.some((one) => one.id === m.id)).toBe(true);
      // The gate file stops naming it: then it goes.
      const resynced = await t.post(
        `${base}/gates/sync`,
        {
          files: [
            {
              path: '.turnkeel/gates/gated.md',
              text: '## A gate\n- id: gated-gate\n- waitsOn: @olive\n',
            },
          ],
        },
        w.owner,
      );
      expect(resynced.status).toBe(200);
      expect((await t.delete(`/api/v1/milestones/${m.id}`, w.owner)).status).toBe(200);

      const l = await label('Goes away');
      const a = await card({ labels: ['Goes away'] });
      const rule = await t.post(
        `${base}/recurring`,
        { fromCard: a.card.id, rule: { every: 1, unit: 'day', startsOn: '2027-01-01' } },
        w.owner,
      );
      expect(rule.status).toBe(201);
      const removed = await t.delete(`/api/v1/labels/${l.id}`, w.owner);
      expect(removed.status).toBe(200);
      const after = await bodyOf<CardView>(await t.get(`/api/v1/cards/${a.card.id}`, w.owner));
      expect(after.card.labelIds).toEqual([]);
      const rules = await bodyOf<{ items: RecurrenceRule[] }>(
        await t.get(`${base}/recurring`, w.owner),
      );
      expect(rules.items.every((one) => !one.template.labelIds.includes(l.id))).toBe(true);
      const event = (await eventsOf(t, 'acme')).find(
        (one) =>
          one.type === 'label.changed' && one.subject.id === l.id && one.data.change === 'removed',
      );
      expect(event?.data.cards).toEqual([a.card.key]);
      // The rule goes, so that the job's counts of the tests after this one are their own.
      const ruleId = (await bodyOf<RecurrenceRule>(rule)).id;
      expect((await t.delete(`/api/v1/recurring/${ruleId}`, w.owner)).status).toBe(200);
    });
  });

  describe('the launch milestone and removal', () => {
    it('a Member changes a milestone and not the launch milestone; the launch date follows in the same write', async () => {
      const launch = await milestone('launch-r75', '2027-02-01');
      const other = await milestone('other-r75', '2027-01-15');
      expect(
        (await t.patch(`/api/v1/milestones/${other.id}`, { on: '2027-01-16' }, w.member)).status,
      ).toBe(200);
      const linked = await t.patch(
        '/api/v1/workspaces/acme/projects/app',
        { launchMilestoneId: launch.id },
        w.owner,
      );
      expect((await bodyOf<Project>(linked)).launchDate).toBe('2027-02-01');
      const refused = await t.patch(
        `/api/v1/milestones/${launch.id}`,
        { on: '2027-03-01' },
        w.member,
      );
      expect(refused.status).toBe(403);
      expect((await errorOf(refused)).rule).toBe('R75');
      // Nor rename it: any change of the launch milestone needs project.update.
      const renamed = await t.patch(
        `/api/v1/milestones/${launch.id}`,
        { name: 'The launch' },
        w.member,
      );
      expect(renamed.status).toBe(403);
      expect((await errorOf(renamed)).rule).toBe('R75');
      expect(
        (await t.patch(`/api/v1/milestones/${launch.id}`, { name: 'The launch' }, w.admin)).status,
      ).toBe(200);
      const byAgent = await tool(planner.value, 'save_milestone', {
        key: 'launch-r75',
        on: '2027-03-01',
      });
      expect(byAgent.isError).toBe(true);
      expect(byAgent.content[0]?.text).toMatch(/^R75:/);
      expect(
        (await t.patch(`/api/v1/milestones/${launch.id}`, { on: '2027-03-02' }, w.admin)).status,
      ).toBe(200);
      const project = await bodyOf<Project>(
        await t.get('/api/v1/workspaces/acme/projects/app', w.owner),
      );
      expect(project.launchDate).toBe('2027-03-02');
      // A launch date sent with a PATCH moves the milestone.
      await t.patch('/api/v1/workspaces/acme/projects/app', { launchDate: '2027-03-09' }, w.owner);
      const moved = await bodyOf<{ items: Milestone[] }>(
        await t.get(`${base}/milestones`, w.owner),
      );
      expect(moved.items.find((one) => one.id === launch.id)?.on).toBe('2027-03-09');
      // Removing it needs project.update too; then it is unlinked and the date kept.
      expect((await t.delete(`/api/v1/milestones/${launch.id}`, w.member)).status).toBe(403);
      expect((await t.delete(`/api/v1/milestones/${launch.id}`, w.owner)).status).toBe(200);
      const after = await bodyOf<Project>(
        await t.get('/api/v1/workspaces/acme/projects/app', w.owner),
      );
      expect([after.launchMilestoneId, after.launchDate]).toEqual([null, '2027-03-09']);
    });

    it('an agent with planning:write makes and changes milestones and labels, and removes none (REST and MCP have no way)', async () => {
      const made = await tool(planner.value, 'save_milestone', {
        key: 'by-agent',
        name: 'By an agent',
        on: '2027-04-01',
      });
      expect(made.isError).toBeUndefined();
      const madeLabel = await tool(planner.value, 'save_label', {
        name: 'Agent label',
        colour: 'green',
      });
      expect(madeLabel.isError).toBeUndefined();
      const id = (madeLabel.structuredContent as { id: string }).id;
      const removeLabel = await planner.delete(`/api/v1/labels/${id}`);
      expect(removeLabel.status).toBe(403);
      expect((await errorOf(removeLabel)).rule).toBe('R75');
      const m = (made.structuredContent as { id: string }).id;
      expect((await every.delete(`/api/v1/milestones/${m}`)).status).toBe(403);
      const names = (
        (await (await rpc(every.value, 'tools/list')).json()) as {
          result: { tools: { name: string }[] };
        }
      ).result.tools.map((one) => one.name);
      expect(names.filter((name) => /remove|delete/.test(name))).toEqual([]);
    });
  });

  describe('time is people own, in hours only', () => {
    it('an agent token with every scope is refused on every time route, with access.denied, and reads no time in a card', async () => {
      const view = await card();
      const entry = await bodyOf<TimeEntry>(
        await t.post(`/api/v1/cards/${view.card.id}/time`, { on: today(), minutes: 30 }, w.owner),
      );
      const routes = [
        () => every.get(`/api/v1/cards/${view.card.id}/time`),
        () => every.post(`/api/v1/cards/${view.card.id}/time`, { on: today(), minutes: 5 }),
        () => every.patch(`/api/v1/time-entries/${entry.id}`, { minutes: 5 }),
        () => every.delete(`/api/v1/time-entries/${entry.id}`),
        () => every.get(`${base}/time`),
      ];
      for (const route of routes) {
        const response = await route();
        expect(response.status).toBe(403);
        expect((await errorOf(response)).rule).toBe('R76');
      }
      const denied = (await eventsOf(t, 'acme')).filter(
        (event) => event.type === 'access.denied' && event.data.rule === 'R76',
      );
      expect(denied.length).toBeGreaterThan(0);
      const read = await bodyOf<CardView>(await every.get(`/api/v1/cards/${view.card.id}`));
      expect(read.time).toBeNull();
      const own = await bodyOf<CardView>(await t.get(`/api/v1/cards/${view.card.id}`, w.owner));
      expect(own.time?.totalMinutes).toBe(30);
    });

    it('a Member records only in their own name, reads only their own, and cannot change another entry; an Admin can', async () => {
      const view = await card();
      const named = await t.post(
        `/api/v1/cards/${view.card.id}/time`,
        { on: today(), minutes: 20, userId: w.ids.admin },
        w.member,
      );
      expect(named.status).toBe(400);
      const mine = await bodyOf<TimeEntry>(
        await t.post(`/api/v1/cards/${view.card.id}/time`, { on: today(), minutes: 20 }, w.member),
      );
      expect(mine.userId).toBe(w.ids.member);
      const admins = await bodyOf<TimeEntry>(
        await t.post(`/api/v1/cards/${view.card.id}/time`, { on: today(), minutes: 40 }, w.admin),
      );
      const memberRead = await bodyOf<{ entries: TimeEntry[]; everyone: boolean }>(
        await t.get(`/api/v1/cards/${view.card.id}/time`, w.member),
      );
      expect(memberRead.everyone).toBe(false);
      expect(memberRead.entries.map((one) => one.id)).toEqual([mine.id]);
      expect(
        (await t.patch(`/api/v1/time-entries/${admins.id}`, { minutes: 1 }, w.member)).status,
      ).toBe(404);
      expect(
        (await t.patch(`/api/v1/time-entries/${mine.id}`, { minutes: 25 }, w.admin)).status,
      ).toBe(200);
      const adminRead = await bodyOf<{ entries: TimeEntry[]; everyone: boolean }>(
        await t.get(`/api/v1/cards/${view.card.id}/time`, w.admin),
      );
      expect(adminRead.everyone).toBe(true);
      expect(adminRead.entries).toHaveLength(2);
      expect(
        (
          await t.post(
            `/api/v1/cards/${view.card.id}/time`,
            { on: today(), minutes: 5 },
            w.reviewer,
          )
        ).status,
      ).toBe(403);
      const tooLate = await t.post(
        `/api/v1/cards/${view.card.id}/time`,
        { on: addDays(today(), 3), minutes: 5 },
        w.member,
      );
      expect(tooLate.status).toBe(422);
    });

    it('the totals hold minutes and no amount', async () => {
      const totals = await bodyOf<TimeTotals>(await t.get(`${base}/time?by=area`, w.owner));
      expect(totals.everyone).toBe(true);
      const text = JSON.stringify(totals);
      expect(text).not.toMatch(/amount|cost|rate|currency/i);
      expect(totals.rows.every((row) => Number.isInteger(row.minutes))).toBe(true);
    });
  });

  describe('recurrence rules and their job', () => {
    it('an agent token is refused on every write of a rule; a person makes one from a card', async () => {
      const view = await card({
        title: 'Send the weekly update',
        checklist: ['Write it', 'Send it'],
      });
      const refused = await every.post(`${base}/recurring`, {
        fromCard: view.card.id,
        rule: { every: 1, unit: 'week', weekdays: [1], startsOn: '2027-01-04' },
      });
      expect(refused.status).toBe(403);
      expect((await errorOf(refused)).rule).toBe('R78');
      const made = await t.post(
        `${base}/recurring`,
        {
          fromCard: view.card.id,
          rule: { every: 1, unit: 'week', weekdays: [1], startsOn: '2027-01-04', dueAfterDays: 2 },
        },
        w.member,
      );
      expect(made.status).toBe(201);
      const rule = await bodyOf<RecurrenceRule>(made);
      expect(rule.template.checklist).toEqual(['Write it', 'Send it']);
      expect((await every.patch(`/api/v1/recurring/${rule.id}`, { paused: true })).status).toBe(
        403,
      );
      expect((await every.delete(`/api/v1/recurring/${rule.id}`)).status).toBe(403);
      // The job: no card before the first date, one on it, no second while it is open.
      const at = (date: string) => new Date(`${date}T00:05:00.000Z`);
      expect(await makeRecurringCards(t.test.db, quiet, at('2027-01-03'))).toBe(0);
      expect(await makeRecurringCards(t.test.db, quiet, at('2027-01-04'))).toBe(1);
      expect(await makeRecurringCards(t.test.db, quiet, at('2027-01-11'))).toBe(0);
      const rules = await bodyOf<{ items: RecurrenceRule[] }>(
        await t.get(`${base}/recurring`, w.owner),
      );
      const first = rules.items.find((one) => one.id === rule.id)!.lastCard!;
      expect(first.open).toBe(true);
      const made1 = await bodyOf<CardView>(await t.get(`/api/v1/cards/${first.id}`, w.owner));
      expect(made1.card).toMatchObject({
        recurrenceId: rule.id,
        dueOn: '2027-01-06',
        titleBy: 'user',
      });
      expect(made1.checklist.map((item) => [item.text, item.done])).toEqual([
        ['Write it', false],
        ['Send it', false],
      ]);
      // Wrapped for an agent: the template is a person's text.
      const forAgent = await bodyOf<{ card: { title: unknown } }>(
        await every.get(`/api/v1/cards/${first.id}`),
      );
      expect(forAgent.card.title).toMatchObject({ kind: 'human_text' });
      const created = (await eventsOf(t, 'acme')).find(
        (event) => event.type === 'card.created' && event.subject.id === first.id,
      );
      expect(created).toMatchObject({ actor: { kind: 'system' }, via: 'job' });
      // Done: the next card on the first date after that day; reopened before it, none.
      await t.post(`/api/v1/cards/${first.id}/move`, { column: 'done' }, w.owner);
      expect(await makeRecurringCards(t.test.db, quiet, new Date())).toBe(0);
      await t.post(`/api/v1/cards/${first.id}/move`, { column: 'todo' }, w.owner);
      expect(await makeRecurringCards(t.test.db, quiet, new Date())).toBe(0);
      const waiting = await bodyOf<{ items: RecurrenceRule[] }>(
        await t.get(`${base}/recurring`, w.owner),
      );
      expect(waiting.items.find((one) => one.id === rule.id)?.nextOn).toBeNull();
    });

    it('makes none for missed dates, none in an archived project, and one when two runs meet', async () => {
      const response = await t.post(
        '/api/v1/workspaces/acme/projects',
        { name: 'Gone', key: 'GONE', slug: 'gone' },
        w.owner,
      );
      expect(response.status).toBe(201);
      const view = await card({ title: 'Every day' }, w.owner, 'gone');
      const rule = await bodyOf<RecurrenceRule>(
        await t.post(
          '/api/v1/workspaces/acme/projects/gone/recurring',
          { fromCard: view.card.id, rule: { every: 1, unit: 'day', startsOn: '2026-01-01' } },
          w.owner,
        ),
      );
      const now = new Date();
      const [a, b] = await Promise.all([
        makeRecurringCards(t.test.db, quiet, now),
        makeRecurringCards(t.test.db, quiet, now),
      ]);
      // A startsOn in the past makes no card for the dates gone: one card, today's.
      const made = (await eventsOf(t, 'acme')).filter(
        (event) => event.type === 'card.created' && event.data.recurrenceId === rule.id,
      );
      expect(made).toHaveLength(1);
      expect(a + b).toBeGreaterThanOrEqual(1);
      await t.post(`/api/v1/cards/${made[0]!.subject.id}/move`, { column: 'done' }, w.owner);
      await t.post('/api/v1/workspaces/acme/projects/gone/archive', {}, w.owner);
      expect(
        await makeRecurringCards(t.test.db, quiet, new Date(now.getTime() + 2 * 86_400_000)),
      ).toBe(0);
    });
  });

  describe('a switch that is off', () => {
    it('answers 409 feature_off to a caller who may, the one 404 to a stranger and 403 to a role without the action', async () => {
      const view = await card({ dueOn: '2027-05-01' });
      await plan(view.card.id, { startOn: '2027-04-20' });
      await setPlanning({ gantt: false, timeTracking: false, recurring: false });
      try {
        expect((await errorOf(await t.get(`${base}/gantt`, w.owner))).code).toBe('feature_off');
        expect((await t.get(`${base}/gantt`, w.stranger)).status).toBe(404);
        const start = await errorOf(await plan(view.card.id, { startOn: '2027-04-21' }));
        expect(start).toMatchObject({ code: 'feature_off', rule: 'R79' });
        // A due date before the kept start date is saved.
        expect((await plan(view.card.id, { dueOn: '2027-04-01' })).status).toBe(200);
        const hidden = await bodyOf<CardView>(
          await t.get(`/api/v1/cards/${view.card.id}`, w.owner),
        );
        expect(hidden.card.startOn).toBeNull();
        expect(
          (await errorOf(await t.get(`/api/v1/cards/${view.card.id}/time`, w.owner))).code,
        ).toBe('feature_off');
        expect(
          (
            await t.post(
              `/api/v1/cards/${view.card.id}/time`,
              { on: today(), minutes: 5 },
              w.viewer,
            )
          ).status,
        ).toBe(403);
        expect((await errorOf(await t.get(`${base}/recurring`, w.owner))).code).toBe('feature_off');
        const list = (await (await rpc(planner.value, 'tools/list')).json()) as {
          result: {
            tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[];
          };
        };
        const planTool = list.result.tools.find((one) => one.name === 'plan_card')!;
        expect(Object.keys(planTool.inputSchema.properties)).not.toContain('startOn');
        expect(Object.keys(planTool.inputSchema.properties)).toContain('dueOn');
        expect(
          await makeRecurringCards(t.test.db, quiet, new Date(Date.now() + 400 * 86_400_000)),
        ).toBe(0);
      } finally {
        await setPlanning({ gantt: true, timeTracking: true, recurring: true });
      }
      const shown = await bodyOf<CardView>(await t.get(`/api/v1/cards/${view.card.id}`, w.owner));
      expect(shown.card.startOn).toBe('2027-04-20');
      const me = await bodyOf<{ workspaces: { workspace: { slug: string; planning: unknown } }[] }>(
        await t.get('/api/v1/me', w.owner),
      );
      expect(
        me.workspaces.find((one) => one.workspace.slug === 'acme')?.workspace.planning,
      ).toEqual({
        recurring: true,
        timeTracking: true,
        gantt: true,
        savedViews: true,
      });
      expect(
        (await t.patch('/api/v1/workspaces/acme', { planning: { gantt: false } }, w.member)).status,
      ).toBe(403);
    });
  });

  describe('saved views', () => {
    it('a view that is not shared is its owner only and appends no event; a shared one is read by a Viewer and changed under view.share', async () => {
      const before = (await eventsOf(t, 'acme')).length;
      const mine = await t.post(
        `${base}/views`,
        { name: 'Overdue', view: 'calendar', query: { due: 'overdue' } },
        w.viewer,
      );
      expect(mine.status).toBe(201);
      const view = await bodyOf<SavedView>(mine);
      expect((await eventsOf(t, 'acme')).length).toBe(before);
      const others = await bodyOf<SavedViewList>(await t.get(`${base}/views`, w.member));
      expect(others.items.map((one) => one.id)).not.toContain(view.id);
      expect((await t.patch(`/api/v1/views/${view.id}`, { name: 'Late' }, w.member)).status).toBe(
        404,
      );
      // A Viewer may not share it.
      expect((await t.patch(`/api/v1/views/${view.id}`, { shared: true }, w.viewer)).status).toBe(
        403,
      );
      const shared = await bodyOf<SavedView>(
        await t.post(`${base}/views`, { name: 'Team', shared: true, view: 'timeline' }, w.member),
      );
      expect((await eventsOf(t, 'acme')).some((event) => event.type === 'view.changed')).toBe(true);
      const read = await bodyOf<SavedViewList>(await t.get(`${base}/views`, w.viewer));
      expect(read.items.map((one) => one.id)).toContain(shared.id);
      expect((await t.patch(`/api/v1/views/${shared.id}`, { name: 'Ours' }, w.viewer)).status).toBe(
        403,
      );
      expect((await t.patch(`/api/v1/views/${shared.id}`, { name: 'Ours' }, w.admin)).status).toBe(
        200,
      );
      for (const response of [
        await every.get(`${base}/views`),
        await every.post(`${base}/views`, { name: 'x', view: 'lanes' }),
        await every.patch(`/api/v1/views/${shared.id}`, { name: 'y' }),
        await every.delete(`/api/v1/views/${shared.id}`),
      ]) {
        expect(response.status).toBe(403);
        expect((await errorOf(response)).rule).toBe('R80');
      }
    });
  });

  describe('a checklist item is not a card', () => {
    it('refuses a 51st item and an item of 201 characters; ticking sets who and when and moves nothing of the card', async () => {
      const view = await card();
      const tooLong = await t.post(
        `/api/v1/cards/${view.card.id}/checklist`,
        { texts: ['x'.repeat(201)] },
        w.owner,
      );
      expect(tooLong.status).toBe(400);
      const fifty = Array.from({ length: 50 }, (_, index) => `Item ${index + 1}`);
      const full = await t.post(
        `/api/v1/cards/${view.card.id}/checklist`,
        { texts: fifty },
        w.owner,
      );
      expect(full.status).toBe(201);
      const one = await t.post(
        `/api/v1/cards/${view.card.id}/checklist`,
        { texts: ['51'] },
        w.owner,
      );
      expect(one.status).toBe(422);
      expect((await errorOf(one)).rule).toBe('R82');

      const small = await card();
      await t.post(`/api/v1/cards/${small.card.id}/checklist`, { texts: ['A', 'B'] }, w.owner);
      const result = await tool(planner.value, 'update_checklist', { card: small.card.key });
      expect(result.isError).toBe(true);
      const items = (await bodyOf<CardView>(await t.get(`/api/v1/cards/${small.card.id}`, w.owner)))
        .checklist;
      const ticked = await tool(planner.value, 'update_checklist', {
        card: small.card.key,
        done: items.map((item) => item.id),
      });
      const list = ticked.structuredContent as unknown as Checklist;
      expect(
        list.items.every((item) => item.done && item.doneBy?.kind === 'agent' && item.doneAt),
      ).toBe(true);
      const after = await bodyOf<CardView>(await t.get(`/api/v1/cards/${small.card.id}`, w.owner));
      expect(after.card).toMatchObject({
        column: small.card.column,
        rev: small.card.rev,
        updatedAt: small.card.updatedAt,
      });
      expect(after.turn).toEqual(small.turn);
      // A Reviewer ticks nothing.
      expect(
        (await t.patch(`/api/v1/checklist-items/${items[0]!.id}`, { done: false }, w.reviewer))
          .status,
      ).toBe(403);
      // An agent reads an item a person wrote wrapped.
      const wrapped = await bodyOf<{ checklist: { text: unknown }[] }>(
        await every.get(`/api/v1/cards/${small.card.id}`),
      );
      expect(wrapped.checklist[0]?.text).toMatchObject({ kind: 'human_text' });
    });
  });

  describe('the views of the Board', () => {
    it('the Timeline counts done cards and passed gates; the Gantt draws cards with both dates and lists the rest', async () => {
      const m = await milestone('views', '2027-06-01');
      const done = await card({ milestone: 'views' });
      await t.post(`/api/v1/cards/${done.card.id}/move`, { column: 'done' }, w.owner);
      await card({ milestone: 'views' });
      const timeline = timelineSchema.parse(
        await (await t.get(`${base}/timeline`, w.owner)).json(),
      );
      const section = timeline.milestones.find((one) => one.id === m.id);
      expect(section?.progress).toEqual({ done: 1, of: 2 });

      const blocker = await card({ title: 'Blocker', dueOn: '2027-06-10', startOn: '2027-06-01' });
      const later = await card({
        title: 'After',
        startOn: '2027-06-05',
        dueOn: '2027-06-20',
        blockedBy: [blocker.card.id],
      });
      const lone = await card({ title: 'Only due', dueOn: '2027-06-15' });
      const gantt: Gantt = ganttSchema.parse(
        await (await t.get(`${base}/gantt?from=2027-05-25&to=2027-07-01`, w.owner)).json(),
      );
      expect(gantt.rows.map((row) => row.id)).toEqual([blocker.card.id, later.card.id]);
      expect(gantt.rows[1]?.startsBeforeDue).toEqual([blocker.card.key]);
      expect(gantt.notOnChart.map((row) => row.id)).toContain(lone.card.id);
      const tooLong = await t.get(`${base}/gantt?from=2027-01-01&to=2028-06-01`, w.owner);
      expect(tooLong.status).toBe(422);
    });

    it('a build names its milestone in Testing, and a Tester reads its name', async () => {
      await milestone('beta', '2027-07-01');
      const posted = await every.put('/api/v1/workspaces/acme/projects/app/builds/b-beta', {
        build: { title: 'Beta', platform: 'ios', milestone: 'beta' },
        features: [],
      });
      expect(posted.status).toBe(200);
      const build = (
        await bodyOf<{ build: { id: string; milestone: { key: string } | null } }>(posted)
      ).build;
      expect(build.milestone?.key).toBe('beta');
      const read = await bodyOf<{ build: { milestone: { name: string } | null } }>(
        await t.get(`/api/v1/builds/${build.id}`, w.tester),
      );
      expect(read.build.milestone?.name).toBe('Milestone beta');
      const cleared = await t.put(
        `/api/v1/builds/${build.id}/milestone`,
        { milestone: null },
        w.member,
      );
      expect(cleared.status).toBe(200);
      expect(
        (await t.put(`/api/v1/builds/${build.id}/milestone`, { milestone: 'beta' }, w.reviewer))
          .status,
      ).toBe(403);
    });
  });
});
