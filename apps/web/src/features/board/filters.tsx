import { dueFilters, type DueFilter, type EpicEntry, type Plan } from '@turnkeel/protocol';
import { LabelTag } from '@/components/planning-tags';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { dueFilterNames } from '@/lib/planning';
import { messages } from '@/messages';
import { labelIdsOf, labelParam, type BoardSearch } from './search';

const m = messages.boardViews;

/**
 * The filters of planning in the Board's head: Label, a menu of
 * checkbox items, each a label tag; Milestone, Epic and Due, menus of radio items; and on
 * Lanes, Group by epic, a toggle. Each is drawn only when the project has
 * something to filter by, or while it is set. A set filter takes the pressed look and names
 * what it keeps.
 */
export function PlanningFilters({
  search,
  setSearch,
  plan,
  epics,
  anyDue,
  lanes,
}: {
  search: BoardSearch;
  setSearch: (change: Partial<BoardSearch>) => unknown;
  plan: Plan | undefined;
  /** The project's epics, once read. */
  epics: readonly EpicEntry[] | undefined;
  /** Whether a card of the project has a due date. */
  anyDue: boolean;
  /** Whether the view is Lanes, the one view Group by epic changes. */
  lanes: boolean;
}) {
  const labels = (plan?.labels ?? []).filter((label) => label.removedAt === null);
  const milestones = (plan?.milestones ?? []).filter((one) => one.removedAt === null);
  const chosen = labelIdsOf(search);
  const chosenLabels = labels.filter((label) => chosen.includes(label.id.toLowerCase()));
  const milestone = milestones.find((one) => one.key === search.milestone);
  const epicList = epics ?? [];
  const epic = epicList.find((one) => one.key === search.epic);

  const toggleLabel = (id: string, on: boolean) => {
    const next = on ? [...chosen, id] : chosen.filter((one) => one !== id);
    void setSearch({ label: labelParam(next) });
  };

  return (
    <>
      {labels.length > 0 || search.label !== undefined ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" aria-pressed={search.label !== undefined}>
              {search.label !== undefined ? <CheckIcon aria-hidden="true" /> : null}
              {chosenLabels[0]
                ? m.labelNow(chosenLabels[0].name, chosenLabels.length - 1)
                : m.label}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {labels.map((label) => {
              const id = label.id.toLowerCase();
              return (
                <DropdownMenuCheckboxItem
                  key={label.id}
                  checked={chosen.includes(id)}
                  // The menu stays open, so several labels are chosen in one go.
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(on) => toggleLabel(id, on === true)}
                >
                  <LabelTag name={label.name} colour={label.colour} />
                </DropdownMenuCheckboxItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {milestones.length > 0 || search.milestone !== undefined ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" aria-pressed={search.milestone !== undefined}>
              {search.milestone !== undefined ? <CheckIcon aria-hidden="true" /> : null}
              {milestone ? m.milestoneNow(milestone.name) : m.milestone}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuRadioGroup
              value={search.milestone ?? ''}
              onValueChange={(value) =>
                void setSearch({ milestone: value === '' ? undefined : value })
              }
            >
              <DropdownMenuRadioItem value="">{m.allMilestones}</DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {milestones.map((one) => (
                <DropdownMenuRadioItem key={one.id} value={one.key}>
                  <span className="truncate">{one.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {epicList.length > 0 || search.epic !== undefined ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" aria-pressed={search.epic !== undefined}>
              {search.epic !== undefined ? <CheckIcon aria-hidden="true" /> : null}
              {search.epic === 'none'
                ? e.filterNow(e.noEpic)
                : epic
                  ? e.filterNow(epic.name)
                  : e.filter}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={search.epic ?? ''}
              onValueChange={(value) => void setSearch({ epic: value === '' ? undefined : value })}
            >
              <DropdownMenuRadioItem value="">{e.allEpics}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="none">{e.noEpic}</DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {epicList.map((one) => (
                <DropdownMenuRadioItem key={one.id} value={one.key}>
                  <span className="truncate">{one.name}</span>
                  {one.state !== 'open' ? (
                    <span className="ms-auto shrink-0 text-meta text-muted-foreground">
                      {e.states[one.state]}
                    </span>
                  ) : null}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {lanes && (epicList.length > 0 || search.by === 'epic') ? (
        <Button
          variant="outline"
          aria-pressed={search.by === 'epic'}
          onClick={() => void setSearch({ by: search.by === 'epic' ? undefined : 'epic' })}
        >
          {search.by === 'epic' ? (
            <CheckIcon aria-hidden="true" />
          ) : (
            <LayersIcon aria-hidden="true" />
          )}
          {e.group}
        </Button>
      ) : null}
      {anyDue || search.due !== undefined ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" aria-pressed={search.due !== undefined}>
              {search.due !== undefined ? <CheckIcon aria-hidden="true" /> : null}
              {search.due !== undefined ? m.dueNow(dueFilterNames[search.due]) : m.due}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuRadioGroup
              value={search.due ?? ''}
              onValueChange={(value) =>
                void setSearch({ due: value === '' ? undefined : (value as DueFilter) })
              }
            >
              <DropdownMenuRadioItem value="">{m.allDue}</DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {dueFilters.map((one) => (
                <DropdownMenuRadioItem key={one} value={one}>
                  {dueFilterNames[one]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}
