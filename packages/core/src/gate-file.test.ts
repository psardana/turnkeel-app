import { describe, expect, it } from 'vitest';
import { holdsCheckChange, parseGateFiles, weakensGate } from './index.js';

const appStore = `---
area: App Store
waitsOn: Apple
---

## Screenshots uploaded for every locale
- id: asc-screenshots
- waitsOn: @sam
- pass: human
- due: 2026-11-18
- byHand: true
- where: App Store Connect, App Store tab, each locale
- link: https://appstoreconnect.apple.com

All five sizes, English and German.

## Review status is "Ready for distribution"
- id: asc-review
- pass: check
- check: app-store-connect.review-status
- install: main
- params:
  - platform: ios
`;

describe('gate files', () => {
  it('reads an example gate file', () => {
    const result = parseGateFiles([{ path: '.turnkeel/gates/app-store.md', text: appStore }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, second] = result.gates;
    expect(first).toMatchObject({
      key: 'asc-screenshots',
      area: 'App Store',
      title: 'Screenshots uploaded for every locale',
      body: 'All five sizes, English and German.',
      waitsOn: '@sam',
      pass: 'human',
      due: '2026-11-18',
      byHand: true,
      where: 'App Store Connect, App Store tab, each locale',
      link: 'https://appstoreconnect.apple.com',
      order: 0,
      sourceFile: '.turnkeel/gates/app-store.md',
      check: null,
    });
    expect(second).toMatchObject({
      key: 'asc-review',
      waitsOn: 'Apple',
      pass: 'check',
      check: {
        connector: 'app-store-connect',
        name: 'review-status',
        install: 'main',
        params: { platform: 'ios' },
      },
      order: 1,
      body: '',
    });
  });

  it('takes the area from the file name and pass human unless given', () => {
    const result = parseGateFiles([
      {
        path: '.turnkeel/gates/legal.md',
        text: '## Privacy policy\n- id: privacy\n- waitsOn: @owner\n',
      },
    ]);
    expect(result.ok && result.gates[0]).toMatchObject({
      area: 'legal',
      pass: 'human',
      byHand: false,
    });
  });

  const fails = (text: string, line: number, words: RegExp) => {
    const result = parseGateFiles([{ path: 'g.md', text }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems[0]).toMatchObject({ file: 'g.md', line });
    expect(result.problems[0]?.message).toMatch(words);
  };

  it('fails with the file and line for a missing id', () => {
    fails('## A gate\n- waitsOn: @a\n', 1, /no id/);
  });
  it('fails for an unknown field', () => {
    fails('## A\n- id: a\n- waitsOn: @a\n- colour: red\n', 4, /no such field/);
  });
  it('fails for a repeated id, across files too', () => {
    const result = parseGateFiles([
      { path: 'a.md', text: '## A\n- id: same\n- waitsOn: @a\n' },
      { path: 'b.md', text: '\n## B\n- id: SAME\n- waitsOn: @a\n' },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatchObject({ file: 'b.md', line: 2 });
  });
  it('fails for text outside a gate, a bad pass, check without pass: check, and a bad date', () => {
    fails('Hello\n## A\n- id: a\n- waitsOn: @a\n', 1, /outside a gate/);
    fails('## A\n- id: a\n- waitsOn: @a\n- pass: robot\n', 4, /human, agent or check/);
    fails('## A\n- id: a\n- waitsOn: @a\n- check: x.y\n', 4, /only with pass: check/);
    fails('## A\n- id: a\n- waitsOn: @a\n- due: tomorrow\n', 4, /date/);
    fails('## A\n- id: a\n- waitsOn: @a\n- milestone: Beta One\n', 4, /key of a milestone/);
    fails('## A\n- id: a\n- waitsOn: @a\n- link: javascript:alert(1)\n', 4, /http/);
    fails('## A\n- id: a\n', 1, /waits on/);
  });
  it('reads the key of a milestone', () => {
    const result = parseGateFiles([
      { path: 'a.md', text: '## A\n- id: a\n- waitsOn: @a\n- milestone: beta-1\n' },
    ]);
    expect(result.ok && result.gates[0]?.milestone).toBe('beta-1');
  });
  it('fails for a direction control in a heading', () => {
    fails('## Pay\u202Eme\n- id: a\n- waitsOn: @a\n', 1, /one line/);
  });
});

describe('what is held for a person', () => {
  it('a pass that moves away from human or check, or the removal of such a gate', () => {
    expect(weakensGate('human', 'agent')).toBe(true);
    expect(weakensGate('human', 'check')).toBe(true);
    expect(weakensGate('human', 'removed')).toBe(true);
    expect(weakensGate('check', 'agent')).toBe(true);
    expect(weakensGate('check', 'human')).toBe(true);
    expect(weakensGate('check', 'removed')).toBe(true);
    expect(weakensGate('human', 'human')).toBe(false);
    expect(weakensGate('check', 'check')).toBe(false);
    expect(weakensGate('agent', 'human')).toBe(false);
    expect(weakensGate('agent', 'check')).toBe(false);
    expect(weakensGate('agent', 'removed')).toBe(false);
  });
  it('a changed check on a gate that stays pass: check, and nothing else', () => {
    expect(holdsCheckChange('check', 'check', true)).toBe(true);
    expect(holdsCheckChange('check', 'check', false)).toBe(false);
    expect(holdsCheckChange('agent', 'check', true)).toBe(false);
    expect(holdsCheckChange('human', 'check', true)).toBe(false);
  });
});
