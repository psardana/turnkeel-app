import { describe, expect, it } from 'vitest';
import {
  HUMAN_TEXT_NOTICE,
  addStatusRequestSchema,
  agentCardSchema,
  agentPeopleSchema,
  agentTurnAnswerSchema,
  boardQuerySchema,
  cardRevConflictSchema,
  cardSchema,
  createCardRequestSchema,
  errorStatuses,
  moveCardRequestSchema,
  renamePartyRequestSchema,
  rankSchema,
  turnAnswerSchema,
  turnQuerySchema,
  unprocessableIssue,
  updateCardRequestSchema,
  waitingForInputSchema,
  type Card,
} from './index.js';

const id = '0192f0c1-7a3e-4b1c-9d2e-4f5a6b7c8d9e';
const other = '0192f0c1-7a3e-4b1c-9d2e-000000000001';
const at = '2026-11-11T09:30:00.000Z';
const by = { kind: 'user', id } as const;

const card: Card = {
  id,
  workspaceId: id,
  createdAt: at,
  createdBy: by,
  updatedAt: at,
  updatedBy: by,
  projectId: id,
  number: 12,
  key: 'APP-12',
  title: 'Ship the share sheet',
  body: '',
  owner: { kind: 'agent', id: other },
  column: 'doing',
  priority: 'normal',
  rank: 'V',
  area: 'Store',
  waitingFor: { partyId: null, until: '2026-11-20', note: 'Apple review' },
  blockedBy: [other],
  byHand: false,
  links: [{ label: 'Spec', url: 'https://example.com/spec' }],
  source: null,
  doneAt: null,
  archivedAt: null,
  rev: 1,
  titleBy: 'user',
  bodyBy: 'user',
  titleDraft: null,
  bodyDraft: null,
  dueOn: null,
  startOn: null,
  milestoneId: null,
  labelIds: [],
  recurrenceId: null,
  epicId: null,
};

const wrapped = (text: string) => ({ kind: 'human_text', by: 'a person', text }) as const;

describe('cards', () => {
  it('accepts a card as a person reads it', () => {
    expect(cardSchema.parse(card)).toEqual(card);
  });

  it('an agent reads the human text of a card wrapped, and an agent title plain', () => {
    const forAgent = {
      ...card,
      title: 'Written by an agent',
      body: wrapped(''),
      area: wrapped('Store'),
      waitingFor: { ...card.waitingFor, note: wrapped('Apple review') },
      links: [{ label: wrapped('Spec'), url: 'https://example.com/spec' }],
    };
    expect(agentCardSchema.parse(forAgent)).toEqual(forAgent);
    // An area is always wrapped: a plain string does not fit an agent's card.
    expect(agentCardSchema.safeParse({ ...forAgent, area: 'Store' }).success).toBe(false);
    // A person's card holds no wrapper.
    expect(cardSchema.safeParse({ ...card, title: wrapped('x') }).success).toBe(false);
  });

  it('holds the number with its key, and a rank of the fractional digits', () => {
    expect(cardSchema.safeParse({ ...card, key: 'app-12' }).success).toBe(false);
    expect(rankSchema.safeParse('V0').success).toBe(false);
    expect(rankSchema.safeParse('a1Z').success).toBe(true);
    expect(rankSchema.safeParse('').success).toBe(false);
  });

  it('takes a new card with defaults', () => {
    expect(createCardRequestSchema.parse({ title: '  New card  ' })).toEqual({
      title: 'New card',
      body: '',
      owner: null,
      column: 'todo',
      priority: 'normal',
      area: null,
      waitingFor: null,
      blockedBy: [],
      byHand: false,
      links: [],
    });
  });

  it('names an owner by ref, @handle, agent:name or a party name', () => {
    for (const owner of [by, '@mia', 'agent:builder', 'Apple']) {
      expect(createCardRequestSchema.safeParse({ title: 'x', owner }).success).toBe(true);
    }
    expect(createCardRequestSchema.safeParse({ title: 'x', owner: 'two\nlines' }).success).toBe(
      false,
    );
  });

  it('refuses a title over 140 characters, a link that is not http, and a card named twice', () => {
    expect(createCardRequestSchema.safeParse({ title: 'x'.repeat(141) }).success).toBe(false);
    expect(
      createCardRequestSchema.safeParse({
        title: 'x',
        links: [{ label: 'x', url: 'javascript:alert(1)' }],
      }).success,
    ).toBe(false);
    expect(
      createCardRequestSchema.safeParse({ title: 'x', blockedBy: [id, id.toUpperCase()] }).success,
    ).toBe(false);
  });

  it('a waitingFor names a party, a date or both', () => {
    expect(waitingForInputSchema.safeParse({ note: 'only a note' }).success).toBe(false);
    expect(waitingForInputSchema.safeParse({ until: '2026-12-01' }).success).toBe(true);
    expect(waitingForInputSchema.safeParse({ party: 'Apple', until: '2026-12-01' }).success).toBe(
      true,
    );
    expect(waitingForInputSchema.safeParse({ party: 'Apple', partyId: id }).success).toBe(false);
    expect(waitingForInputSchema.safeParse({ until: '2026-13-01' }).success).toBe(false);
  });

  it('a PATCH carries the rev it was based on, and the 409 carries the current card', () => {
    expect(updateCardRequestSchema.safeParse({ title: 'x' }).success).toBe(false);
    expect(updateCardRequestSchema.parse({ rev: 3, title: 'x' })).toEqual({ rev: 3, title: 'x' });
    // A PATCH does not move a card: owner and column go through the move.
    expect(updateCardRequestSchema.safeParse({ rev: 3, owner: null }).success).toBe(false);
    // Nor does it change blockedBy, which goes through the move too.
    expect(updateCardRequestSchema.safeParse({ rev: 3, blockedBy: [] }).success).toBe(false);
    const conflict = {
      error: { code: 'rev_mismatch', message: 'Changed meanwhile.', rule: 'R51' },
      current: card,
    };
    expect(cardRevConflictSchema.parse(conflict)).toEqual(conflict);
    expect(errorStatuses.rev_mismatch).toBe(409);
  });

  it('a blockedBy cycle and a blocker in another project are 422', () => {
    expect(errorStatuses.blocked_cycle).toBe(422);
    expect(errorStatuses.blocked_other_project).toBe(422);
  });

  it('a move says what to change', () => {
    expect(moveCardRequestSchema.safeParse({}).success).toBe(false);
    expect(moveCardRequestSchema.parse({ column: 'done' })).toEqual({ column: 'done' });
    expect(moveCardRequestSchema.parse({ owner: null, waitingFor: null })).toEqual({
      owner: null,
      waitingFor: null,
    });
  });

  it('a status line is text, line breaks allowed, other control characters not', () => {
    expect(addStatusRequestSchema.parse({ text: ' Sent to Apple.\nWaiting. ' })).toEqual({
      text: 'Sent to Apple.\nWaiting.',
    });
    expect(addStatusRequestSchema.safeParse({ text: 'bell\u0007' }).success).toBe(false);
    expect(addStatusRequestSchema.safeParse({ text: '   ' }).success).toBe(false);
  });

  it('a body is text with tabs and line breaks, and no other control character', () => {
    const body = 'First line\r\n\tindented\nlast';
    expect(createCardRequestSchema.parse({ title: 'x', body }).body).toBe(body);
    for (const bad of ['nul\u0000here', 'bell\u0007', 'escape\u001b[31m', 'delete\u007f']) {
      expect(createCardRequestSchema.safeParse({ title: 'x', body: bad }).success, bad).toBe(false);
      expect(updateCardRequestSchema.safeParse({ rev: 1, body: bad }).success, bad).toBe(false);
    }
  });

  it('a status line refuses format characters and the tag block, as it refuses control characters', () => {
    for (const char of [
      '\u200b',
      '\u200e',
      '\u061c',
      '\ufeff',
      '\u00ad',
      '\u2060',
      '\u{E0001}',
      '\u{E0041}',
      '\u{E007F}',
      '\u{E0000}',
    ]) {
      const result = addStatusRequestSchema.safeParse({ text: `before${char}after` });
      expect(result.success, `U+${char.codePointAt(0)!.toString(16)}`).toBe(false);
      expect(unprocessableIssue(result.error!.issues[0]!)).toBe(true);
    }
    expect(addStatusRequestSchema.safeParse({ text: 'Plain é 日本 👍' }).success).toBe(true);
  });

  it('keeps the zero-width non-joiner and joiner that scripts and emoji need in a status line', () => {
    for (const text of ['می\u200cخواهم', 'क्\u200dष', 'Pair 👩\u200d💻 done']) {
      expect(addStatusRequestSchema.safeParse({ text }).success, text).toBe(true);
    }
  });

  it('refuses direction controls and line and paragraph separators in one-line texts and status lines', () => {
    for (const char of ['\u202a', '\u202e', '\u2066', '\u2069', '\u2028', '\u2029']) {
      const text = `before${char}after`;
      expect(createCardRequestSchema.safeParse({ title: text }).success, 'title').toBe(false);
      expect(createCardRequestSchema.safeParse({ title: 'x', area: text }).success, 'area').toBe(
        false,
      );
      expect(waitingForInputSchema.safeParse({ until: '2026-12-01', note: text }).success).toBe(
        false,
      );
      expect(renamePartyRequestSchema.safeParse({ name: text }).success, 'party').toBe(false);
      expect(addStatusRequestSchema.safeParse({ text }).success, 'status').toBe(false);
      expect(
        createCardRequestSchema.safeParse({
          title: 'x',
          links: [{ label: text, url: 'https://example.com' }],
        }).success,
        'link label',
      ).toBe(false);
    }
  });

  it('reads the Board filters from a query string', () => {
    expect(boardQuerySchema.parse({})).toEqual({ done: 6 });
    expect(boardQuerySchema.parse({ owner: `agent:${id}`, done: '20', q: 'share' })).toEqual({
      owner: `agent:${id}`,
      done: 20,
      q: 'share',
    });
    expect(boardQuerySchema.safeParse({ owner: 'agent:builder' }).success).toBe(false);
  });
});

describe('Your turn', () => {
  const line = {
    kind: 'card',
    tab: 'board',
    projectId: id,
    ref: { id, key: 'APP-12' },
    turn: { holder: by, reason: 'owner' },
    count: 1,
    title: 'Ship the share sheet',
    from: { kind: 'system' },
    at,
    context: { statusLine: null, column: 'todo', dueOn: null, overdue: false },
  } as const;
  const counts = {
    yourTurn: 1,
    tabs: {
      board: 1,
      agents: 0,
      launch: 0,
      testing: 0,
      review: 0,
      decisions: 0,
      inbox: 0,
      money: 0,
      releases: 0,
    },
  };

  it('accepts an answer with no nextAfter on the last page', () => {
    const answer = {
      today: '2026-11-11',
      now: '2026-11-11T14:02:10.000Z',
      todayEndsAt: '2026-11-12T00:00:00.000Z',
      counts,
      total: 1,
      lines: [line],
    };
    expect(turnAnswerSchema.parse(answer)).toEqual(answer);
  });

  it('an agent gets the title wrapped when a person wrote it, and the notice', () => {
    const answer = {
      today: '2026-11-11',
      now: '2026-11-11T14:02:10.000Z',
      todayEndsAt: '2026-11-12T00:00:00.000Z',
      counts,
      total: 1,
      lines: [{ ...line, title: wrapped('Ship the share sheet') }],
      notice: HUMAN_TEXT_NOTICE,
    };
    expect(agentTurnAnswerSchema.parse(answer)).toEqual(answer);
    expect(agentTurnAnswerSchema.safeParse({ ...answer, notice: undefined }).success).toBe(false);
  });

  it('reads its query: list, kinds joined by commas, paging', () => {
    expect(turnQuerySchema.parse({})).toEqual({ list: 'mine', limit: 50 });
    expect(turnQuerySchema.parse({ kind: 'card,gate', list: 'others', limit: '10' })).toEqual({
      kind: ['card', 'gate'],
      list: 'others',
      limit: 10,
    });
    expect(turnQuerySchema.safeParse({ kind: 'card,nothing' }).success).toBe(false);
    expect(turnQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });
});

describe('people', () => {
  it('names and handles reach an agent wrapped, agent names plain', () => {
    const answer = {
      people: [{ userId: id, name: wrapped('Mia'), handle: wrapped('mia'), role: 'member' }],
      agents: [{ id: other, name: 'builder', kind: 'script', ownerUserId: id, disabled: false }],
      parties: [{ id: other, name: wrapped('Apple') }],
      notice: HUMAN_TEXT_NOTICE,
    };
    expect(agentPeopleSchema.parse(answer)).toEqual(answer);
    expect(
      agentPeopleSchema.safeParse({
        ...answer,
        people: [{ userId: id, name: 'Mia', handle: null, role: 'member' }],
      }).success,
    ).toBe(false);
  });
});
