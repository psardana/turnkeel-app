import { Link } from '@tanstack/react-router';
import type {
  BoardCard,
  BoardView,
  PlanCard,
  PlanGate,
  PlanViewQuery,
  Ref,
} from '@turnkeel/protocol';
import {
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  CircleXIcon,
  MinusIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { Collapsible, ToggleGroup } from 'radix-ui';
import type { ReactNode } from 'react';
import type { Holder } from '@/components/holder-mark';
import { holderOfAny, holderOfTurn, type Names } from '@/lib/holders';
import type { PlanningAbilities } from '@/lib/planning';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { boardViewRoutes, type BoardSearch } from '../search';

/*
 * What the Calendar, the Timeline and the Gantt share: the page's context,
 * the holder of a card or a gate as a mark, links to the open card, to Launch and to
 * Testing, the kind label, the state tags, and a group of one choice.
 */

const m = messages.boardViews;

export interface ViewContext {
  slug: string;
  /** The project's key. */
  project: string;
  view: BoardView;
  search: BoardSearch;
  setSearch: (change: Partial<BoardSearch>, replace?: boolean) => Promise<void>;
  /** The filters the server reads, from the URL. */
  query: PlanViewQuery;
  viewer: Ref;
  names: Names;
  /** The key of a card by its id, where the page knows it. */
  keyOf: (id: string) => string | null;
  /** A card of the Board as the unfiltered Board has it, for what a view's answer leaves out. */
  boardCard: (id: string) => BoardCard | undefined;
  can: PlanningAbilities;
  /** The workspace's date. */
  today: string;
  /** Under 1024 px, or beside the open card: the Calendar is a list and the Timeline has no strip. */
  narrow: boolean;
  /** Under 640 px: the Gantt is its Table. */
  phone: boolean;
  /** The key of the open card. */
  openKey: string | null;
}

/** The mark of whoever holds a card's turn. */
export function holderOfCard(card: PlanCard, context: ViewContext): Holder {
  const known = context.boardCard(card.id)?.card;
  if (card.turn.reason === 'until' && !known?.waitingFor?.until) return { kind: 'unassigned' };
  return holderOfTurn(
    {
      waitingFor: known?.waitingFor ?? null,
      doneAt: card.doneAt,
      owner: known?.owner ?? null,
    },
    card.turn,
    context.viewer,
    context.names,
    context.keyOf,
  );
}

/** The mark of whoever holds a gate's turn; none once it is passed or not applicable. */
export function holderOfGate(gate: PlanGate, context: ViewContext): Holder | null {
  if (gate.state === 'passed' || gate.state === 'na') return null;
  return holderOfAny(gate.turn.holder, context.viewer, context.names);
}

/** The kind label: one word, upper case by CSS, quiet. */
export function KindLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'shrink-0 text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A state tag: an icon and a word, no fill and no outline. */
export function StateTag({
  state,
  children,
  className,
}: {
  state: 'passed' | 'open' | 'changes' | 'failed' | 'aside';
  children: ReactNode;
  className?: string;
}) {
  const icon = {
    passed: <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />,
    open: <CircleIcon aria-hidden="true" className="size-3.5 shrink-0" />,
    changes: <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />,
    failed: <CircleXIcon aria-hidden="true" className="size-3.5 shrink-0" />,
    aside: <MinusIcon aria-hidden="true" className="size-3.5 shrink-0" />,
  }[state];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 font-medium whitespace-nowrap',
        state === 'passed' && 'text-state-passed',
        state === 'open' && 'font-semibold text-state-open',
        state === 'changes' && 'text-state-changes',
        state === 'failed' && 'text-state-failed',
        state === 'aside' && 'text-muted-foreground',
        className,
      )}
    >
      {icon}
      <span>{children}</span>
    </span>
  );
}

/** A gate's state as its state tag. */
export function GateState({ state }: { state: PlanGate['state'] }) {
  const tag = { open: 'open', passed: 'passed', failed: 'failed', na: 'aside' } as const;
  return <StateTag state={tag[state]}>{m.gateStates[state]}</StateTag>;
}

/** A link that opens a card in the open card of the view it is on. */
export function CardLink({
  context,
  cardKey,
  className,
  children,
  title,
}: {
  context: ViewContext;
  cardKey: string;
  className?: string;
  children: ReactNode;
  title?: string;
}) {
  return (
    <Link
      to={boardViewRoutes[context.view]}
      params={{ ws: context.slug }}
      search={{ ...context.search, card: cardKey }}
      data-open-card
      title={title}
      className={className}
    >
      {children}
    </Link>
  );
}

/** A gate opens in Launch. */
export function GateLink({
  context,
  gateKey,
  className,
  children,
  title,
}: {
  context: ViewContext;
  gateKey: string;
  className?: string;
  children: ReactNode;
  title?: string;
}) {
  return (
    <Link
      to="/w/$ws/ship/launch"
      params={{ ws: context.slug }}
      search={{ project: context.project, view: 'checklist', gate: gateKey }}
      title={title}
      className={className}
    >
      {children}
    </Link>
  );
}

/** A build opens in Testing. */
export function BuildLink({
  context,
  buildKey,
  className,
  children,
}: {
  context: ViewContext;
  buildKey: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to="/w/$ws/ship/testing"
      params={{ ws: context.slug }}
      search={{ project: context.project, build: buildKey }}
      className={className}
    >
      {children}
    </Link>
  );
}

/**
 * A `toggle-group` of one choice: Month or List, Week or Month, Chart or
 * Table. Each item is a radio; the chosen one takes the pressed look of 7.5.
 */
export function Choice<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        if (next !== '') onChange(next as Value);
      }}
      className="inline-flex shrink-0"
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className="-ml-px flex h-8 items-center gap-1.5 border border-border-strong bg-background px-2.5 text-body font-medium transition-colors first:ml-0 first:rounded-l-lg last:rounded-r-lg hover:bg-muted data-[state=on]:z-10 data-[state=on]:border-primary data-[state=on]:bg-selected data-[state=on]:font-semibold data-[state=on]:text-primary max-sm:h-11"
        >
          {option.value === value ? <CheckIcon aria-hidden="true" className="size-4" /> : null}
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

/** A part that starts closed and opens in place (`collapsible`), with its count. */
export function Closed({
  label,
  children,
  id,
}: {
  label: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <Collapsible.Root id={id} className="group/closed">
      <Collapsible.Trigger className="flex min-h-11 w-full items-center gap-2 rounded-lg bg-muted px-3 text-left font-medium">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 transition-transform group-data-[state=open]/closed:rotate-90"
        />
        {label}
      </Collapsible.Trigger>
      <Collapsible.Content className="pt-3">{children}</Collapsible.Content>
    </Collapsible.Root>
  );
}
