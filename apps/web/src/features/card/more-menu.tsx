import type { PlanningSwitches } from '@turnkeel/protocol';
import type { Ref } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { PlanningAbilities } from '@/lib/planning';
import { messages } from '@/messages';

/** An entry of the open card's More menu. */
export type MoreItem = 'checklist' | 'repeat' | 'time';

/**
 * What More holds for this viewer and card: Add checklist while the
 * card has no items, for a viewer who may edit it; Repeat… while recurring cards are on, on
 * a card no rule made, for whoever has `recurrence.write`; Add time while time tracking is
 * on, for whoever has `time.write`. More is drawn only when it holds one.
 */
export function moreItems(input: {
  switches: PlanningSwitches;
  can: Pick<PlanningAbilities, 'planCards' | 'writeRules' | 'writeTime'>;
  /** The card's items, and whether "Add checklist" already drew the section. */
  checklistItems: number;
  checklistOpen: boolean;
  /** The card was made by a rule. */
  fromRule: boolean;
}): MoreItem[] {
  const items: MoreItem[] = [];
  if (input.can.planCards && input.checklistItems === 0 && !input.checklistOpen)
    items.push('checklist');
  if (input.switches.recurring && !input.fromRule && input.can.writeRules) items.push('repeat');
  if (input.switches.timeTracking && input.can.writeTime) items.push('time');
  return items;
}

const words: Record<MoreItem, string> = {
  checklist: messages.planning.addChecklist,
  repeat: messages.planning.repeat,
  time: messages.planning.addTime,
};

/** The entries of More, for its own menu or the overflow menu under 560 px. */
export function MoreEntries({
  items,
  onChoose,
}: {
  items: readonly MoreItem[];
  onChoose: (item: MoreItem) => void;
}) {
  return (
    <>
      {items.map((item) => (
        <DropdownMenuItem key={item} onSelect={() => onChoose(item)}>
          {words[item]}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** More, a quiet button in the item bar that opens its menu. */
export function MoreMenu({
  items,
  onChoose,
  onCloseAutoFocus,
  ref,
}: {
  items: readonly MoreItem[];
  onChoose: (item: MoreItem) => void;
  onCloseAutoFocus?: (event: Event) => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  if (items.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={ref} variant="outline">
          {messages.planning.more}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
        <MoreEntries items={items} onChoose={onChoose} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
