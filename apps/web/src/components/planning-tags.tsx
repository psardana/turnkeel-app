import {
  CalendarIcon,
  FlagIcon,
  LayersIcon,
  ListChecksIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { LabelColour } from '@turnkeel/protocol';
import { dueText } from '@/lib/planning';
import { cn } from '@/lib/utils';

/*
 * The small marks of planning: the label tag, a due date and the
 * Overdue tag, a checklist's count, and the flag of a milestone or the launch date.
 */

const stripe: Record<LabelColour, string> = {
  blue: 'border-label-blue',
  violet: 'border-label-violet',
  pink: 'border-label-pink',
  green: 'border-label-green',
  plum: 'border-label-plum',
  slate: 'border-label-slate',
};

/**
 * A label tag: a neutral tag with a 3 px stripe of the label's colour on its
 * start edge, drawn as `border-inline-start` so it survives forced colours. The name is
 * the label; the colour is never the only sign.
 */
export function LabelTag({
  name,
  colour,
  className,
}: {
  name: string;
  colour: LabelColour;
  className?: string;
}) {
  return (
    <span
      data-slot="label-tag"
      className={cn(
        'inline-flex max-w-full min-w-0 items-center rounded-[3px] border-s-[3px] bg-muted py-px ps-[5px] pe-1.5 text-micro font-medium text-foreground-soft',
        stripe[colour],
        className,
      )}
    >
      <span className="truncate">{name}</span>
    </span>
  );
}

/**
 * A due date: "Due 18 Nov" in quiet text, or the Overdue state tag of Needs changes,
 * never in the Failed colour.
 */
export function DueMark({
  dueOn,
  overdue,
  className,
}: {
  dueOn: string;
  overdue: boolean;
  className?: string;
}) {
  if (overdue) {
    return (
      <span
        data-slot="overdue"
        className={cn('inline-flex items-center gap-1 text-state-changes', className)}
      >
        <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{dueText(dueOn, true)}</span>
      </span>
    );
  }
  return (
    <span
      data-slot="due"
      className={cn('inline-flex items-center gap-1 text-muted-foreground', className)}
    >
      <CalendarIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{dueText(dueOn, false)}</span>
    </span>
  );
}

/** "3 of 5" with the `ListChecks` icon, quiet: a list with every item ticked looks the same. */
export function ChecklistCount({
  done,
  total,
  className,
}: {
  done: number;
  total: number;
  className?: string;
}) {
  return (
    <span
      data-slot="checklist-count"
      className={cn('inline-flex items-center gap-1 text-muted-foreground', className)}
    >
      <ListChecksIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>
        {done} of {total}
      </span>
    </span>
  );
}

/** A milestone or the launch date holds no turn: the `Flag` icon and its name. */
export function MilestoneMark({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-muted-foreground', className)}>
      <FlagIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** A card's epic: the layers icon and its name. */
export function EpicMark({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-muted-foreground', className)}>
      <LayersIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}
