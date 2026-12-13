import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Me, PlanningSwitches, ProjectRole, WorkspaceRole } from '@turnkeel/protocol';
import { describe, expect, it, vi } from 'vitest';
import { planningAbilities } from '@/lib/planning';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { MoreMenu, moreItems } from './more-menu';

const WORKSPACE = testId(1);
const PROJECT = testId(2);
const stamp = { kind: 'user' as const, id: testId(10) };

function meWith(role: WorkspaceRole | null, projectRoles: Record<string, ProjectRole> = {}): Me {
  return {
    user: {
      id: testId(10),
      name: 'Pat',
      email: 'pat@example.com',
      emailVerified: true,
      createdAt: '2026-11-11T09:00:00.000Z',
    },
    local: false,
    canCreateWorkspace: false,
    workspaces: [
      {
        workspace: {
          id: WORKSPACE,
          workspaceId: WORKSPACE,
          createdAt: '2026-11-11T09:00:00.000Z',
          createdBy: stamp,
          updatedAt: '2026-11-11T09:00:00.000Z',
          updatedBy: stamp,
          name: 'Acme',
          slug: 'acme',
          baseCurrency: 'USD',
          timeZone: 'UTC',
          planning: allOn,
          tabsOff: [],
          tabsKeptAt: null,
          demo: false,
          deletedAt: null,
        },
        role,
        handle: role === null ? null : 'pat',
        projectRoles,
        view: { hiddenTabs: [], introsSeen: [], start: 'new' },
      },
    ],
  };
}

const itemsFor = (
  me: Me,
  options: { switches?: PlanningSwitches; items?: number; fromRule?: boolean } = {},
) =>
  moreItems({
    switches: options.switches ?? allOn,
    can: planningAbilities(me, WORKSPACE, PROJECT),
    checklistItems: options.items ?? 0,
    checklistOpen: false,
    fromRule: options.fromRule ?? false,
  });

describe("the open card's More menu", () => {
  it('holds Add checklist, Repeat… and Add time for a Member with every feature on', () => {
    expect(itemsFor(meWith('member'))).toEqual(['checklist', 'repeat', 'time']);
  });

  it('holds only what the role may use: nothing for a Reviewer, a Viewer or a Tester', () => {
    expect(itemsFor(meWith('reviewer'))).toEqual([]);
    expect(itemsFor(meWith('viewer'))).toEqual([]);
    expect(itemsFor(meWith(null, { [PROJECT]: 'tester' }))).toEqual([]);
  });

  it('leaves out a feature whose switch is off (R79)', () => {
    const me = meWith('admin');
    expect(itemsFor(me, { switches: { ...allOn, recurring: false } })).toEqual([
      'checklist',
      'time',
    ]);
    expect(itemsFor(me, { switches: { ...allOn, timeTracking: false } })).toEqual([
      'checklist',
      'repeat',
    ]);
    expect(
      itemsFor(me, {
        switches: { recurring: false, timeTracking: false, gantt: false, savedViews: false },
      }),
    ).toEqual(['checklist']);
  });

  it('has no Add checklist once the card has items, and no Repeat… on a card a rule made', () => {
    expect(itemsFor(meWith('member'), { items: 2, fromRule: true })).toEqual(['time']);
  });

  it('is not drawn when it holds nothing, and offers each entry it holds', async () => {
    const { rerender } = render(<MoreMenu items={[]} onChoose={() => undefined} />);
    expect(screen.queryByRole('button', { name: messages.planning.more })).toBeNull();
    const onChoose = vi.fn();
    rerender(<MoreMenu items={['checklist', 'time']} onChoose={onChoose} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: messages.planning.more }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      messages.planning.addChecklist,
      messages.planning.addTime,
    ]);
    await user.click(screen.getByRole('menuitem', { name: messages.planning.addTime }));
    expect(onChoose).toHaveBeenCalledWith('time');
  });
});
