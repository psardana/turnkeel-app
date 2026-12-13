import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MyWorkspace, Workspace } from '@turnkeel/protocol';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceContext, type WorkspaceSession } from '@/features/session/session';
import type { WorkspaceAbilities } from '@/lib/permissions';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { PlanningSettings } from './planning-settings';

const stamp = { kind: 'user' as const, id: testId(10) };
const workspace: Workspace = {
  id: testId(1),
  workspaceId: testId(1),
  createdAt: '2026-11-11T09:00:00.000Z',
  createdBy: stamp,
  updatedAt: '2026-11-11T09:00:00.000Z',
  updatedBy: stamp,
  name: 'Acme',
  slug: 'acme',
  baseCurrency: 'USD',
  timeZone: 'Europe/Berlin',
  planning: { recurring: true, timeTracking: true, gantt: true, savedViews: true },
  tabsOff: [],
  tabsKeptAt: null,
  demo: false,
  deletedAt: null,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(updateWorkspace: boolean) {
  const session = {
    slug: 'acme',
    entry: {
      workspace,
      role: updateWorkspace ? 'admin' : 'member',
      handle: 'pat',
      projectRoles: {},
    },
    abilities: { updateWorkspace } as WorkspaceAbilities,
  } as unknown as WorkspaceSession & { entry: MyWorkspace };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceContext value={session}>
        <PlanningSettings />
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) });

afterEach(() => vi.restoreAllMocks());

describe("the workspace's planning switches (R79)", () => {
  it('draws the four switches with one plain line each and the note, all on', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ items: ['Europe/Berlin', 'UTC'] }));
    setup(true);
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    for (const feature of ['recurring', 'timeTracking', 'gantt', 'savedViews'] as const) {
      const words = messages.planning.switches[feature];
      expect(box(words.name)).toBeChecked();
      expect(box(words.name)).toHaveAccessibleDescription(words.sentence);
    }
    expect(screen.getByText(messages.planning.switchesNote)).toBeInTheDocument();
    expect(screen.getByLabelText(messages.planning.timeZone)).toHaveValue('Europe/Berlin');
  });

  it('saves a switch at once', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((_input, init) =>
        Promise.resolve(
          init?.method === 'PATCH'
            ? json({ ...workspace, planning: { ...workspace.planning, gantt: false } })
            : json({ items: ['Europe/Berlin', 'UTC'] }),
        ),
      );
    const user = setup(true);
    const gantt = box(messages.planning.switches.gantt.name);
    await user.click(gantt);
    expect(gantt).not.toBeChecked();
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true),
    );
    const patch = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
    expect(patch[0] as string).toContain('/workspaces/acme');
    expect(JSON.parse(patch[1]?.body as string)).toEqual({ planning: { gantt: false } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gantt).not.toBeChecked();
  });

  it('puts a refused switch back, with a toast', async () => {
    const error = vi.spyOn(toast, 'error');
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) =>
      Promise.resolve(
        init?.method === 'PATCH'
          ? json({ error: { code: 'forbidden', message: 'Only an Owner or Admin can.' } }, 403)
          : json({ items: ['Europe/Berlin', 'UTC'] }),
      ),
    );
    const user = setup(true);
    const recurring = box(messages.planning.switches.recurring.name);
    await user.click(recurring);
    await vi.waitFor(() => expect(recurring).toBeChecked());
    expect(error).toHaveBeenCalledWith(
      messages.errors.rolledBack('Only an Owner or Admin can.'),
      expect.anything(),
    );
  });

  it('is read-only without workspace.update: no checkbox, no select', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    setup(false);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(
      screen.getByText(messages.planning.switchOn(messages.planning.switches.gantt.name)),
    ).toBeInTheDocument();
    expect(screen.getByText(messages.planning.readOnlySwitches)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
