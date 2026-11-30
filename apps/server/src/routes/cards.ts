import {
  addStatusRequestSchema,
  archiveCardRequestSchema,
  boardQuerySchema,
  createCardRequestSchema,
  moveCardRequestSchema,
  peopleQuerySchema,
  renamePartyRequestSchema,
  turnQuerySchema,
  updateCardRequestSchema,
} from '@turnkeel/protocol';
import type { Hono } from 'hono';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { runKeyed } from '../http/idempotency.js';
import { parseBody, parseQuery, readJson } from '../http/validate.js';
import * as cards from '../services/cards.js';
import * as people from '../services/people.js';
import { whoseTurn } from '../services/turn.js';

/*
 * Cards, status lines, parties, people and Your turn.
 * Handlers are thin: each calls one service function, which the MCP tools call too.
 * In short:
 *
 * | Route                                    | Action          | Answer          | Events             |
 * |------------------------------------------|-----------------|-----------------|--------------------|
 * | GET  /workspaces/:ws/turn                | each line's own | TurnAnswer      | none               |
 * | GET  /workspaces/:ws/projects/:p/cards   | card.read       | Board           | none               |
 * | POST /workspaces/:ws/projects/:p/cards   | card.create     | CardView, 201   | card.created       |
 * | GET  /cards/:id                          | card.read       | CardView        | none               |
 * | PATCH /cards/:id (with rev)              | card.update     | CardView        | card.updated       |
 * | POST /cards/:id/move                     | card.move       | CardView        | card.moved         |
 * | POST /cards/:id/status                   | card.status.add | CardView, 201   | card.status_added  |
 * | POST /cards/:id/archive                  | card.archive    | CardView        | card.archived      |
 * | GET  /workspaces/:ws/people              | people.read     | People          | none               |
 * | GET  /workspaces/:ws/parties             | people.read     | PartyList       | none               |
 * | PATCH /parties/:id                       | card.update (ws)| Party           | party.renamed      |
 *
 * Every POST takes an `Idempotency-Key`. An answer to an agent token has its human
 * text wrapped and carries `notice`.
 */
export function cardRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  // --- Your turn -------------------------------------------------------------------
  v1.get('/workspaces/:ws/turn', async (c) => {
    const query = parseQuery(turnQuerySchema, c);
    return c.json(await whoseTurn(contextOf(c, deps), c.req.param('ws'), query));
  });

  // --- The Board and cards -----------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/cards', async (c) => {
    const query = parseQuery(boardQuerySchema, c);
    return c.json(
      await cards.getBoard(contextOf(c, deps), c.req.param('ws'), c.req.param('p'), query),
    );
  });

  v1.post('/workspaces/:ws/projects/:p/cards', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(createCardRequestSchema, raw);
    const check = (id: string) =>
      cards.checkKeptCreateCard(contextOf(c, deps), id, c.req.param('p'));
    return runKeyed(c, deps.db, { status: 201, body: raw, check }, (keyed) =>
      cards.createCard(contextOf(c, deps, keyed), c.req.param('ws'), c.req.param('p'), body),
    );
  });

  v1.get('/cards/:id', async (c) =>
    c.json(await cards.getCard(contextOf(c, deps), c.req.param('id'))),
  );

  v1.patch('/cards/:id', async (c) => {
    const body = parseBody(updateCardRequestSchema, await readJson(c));
    return c.json(await cards.updateCard(contextOf(c, deps), c.req.param('id'), body));
  });

  v1.post('/cards/:id/move', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(moveCardRequestSchema, raw);
    const check = () =>
      cards.checkKeptCardWrite(contextOf(c, deps), c.req.param('id'), 'card.move');
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, (keyed) =>
      cards.moveCard(contextOf(c, deps, keyed), c.req.param('id'), body),
    );
  });

  v1.post('/cards/:id/status', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(addStatusRequestSchema, raw);
    const check = () =>
      cards.checkKeptCardWrite(contextOf(c, deps), c.req.param('id'), 'card.status.add');
    return runKeyed(c, deps.db, { status: 201, body: raw, check }, (keyed) =>
      cards.addStatusLine(contextOf(c, deps, keyed), c.req.param('id'), body),
    );
  });

  // A person archives; an agent with cards:archive does on a person's word.
  v1.post('/cards/:id/archive', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(archiveCardRequestSchema, raw);
    const check = () =>
      cards.checkKeptCardWrite(contextOf(c, deps), c.req.param('id'), 'card.archive', body);
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, (keyed) =>
      cards.archiveCard(contextOf(c, deps, keyed), c.req.param('id'), body),
    );
  });

  // `archive_card` over REST, for `turnkeel card archive`: by key, with an agent's word,
  // so the token needs cards:archive and no read scope.
  v1.post('/workspaces/:ws/cards/:key/archive', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(archiveCardRequestSchema, raw);
    const idOf = async (context: ReturnType<typeof contextOf>) =>
      cardIdOf(context, await openWorkspace(context, c.req.param('ws')), c.req.param('key'));
    const check = async (workspaceId: string) => {
      const context = contextOf(c, deps);
      const workspace = await openWorkspaceById(context, workspaceId);
      const id = await cardIdOf(context, workspace, c.req.param('key'));
      await cards.checkKeptCardWrite(context, id, 'card.archive', body);
    };
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, async (keyed) => {
      const context = contextOf(c, deps, keyed);
      return cards.archiveCard(context, await idOf(context), body);
    });
  });

  // --- People and parties ----------------------------------------------------------
  v1.get('/workspaces/:ws/people', async (c) => {
    const query = parseQuery(peopleQuerySchema, c);
    return c.json(await people.listPeople(contextOf(c, deps), c.req.param('ws'), query));
  });

  v1.get('/workspaces/:ws/parties', async (c) => {
    const query = parseQuery(peopleQuerySchema, c);
    return c.json(await people.listParties(contextOf(c, deps), c.req.param('ws'), query));
  });

  v1.patch('/parties/:id', async (c) => {
    const body = parseBody(renamePartyRequestSchema, await readJson(c));
    return c.json(await people.renameParty(contextOf(c, deps), c.req.param('id'), body));
  });
}
