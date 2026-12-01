import type { CardTile, Ref, Turn } from '@turnkeel/protocol';
import { CheckIcon, EllipsisIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { HolderMark } from '@/components/holder-mark';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { moveMenu, type DropPlan, type Holders, type MoveEntry, type Place } from '@/lib/drop';
import { usePhone } from '@/lib/media';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';

function entryLabel(entry: MoveEntry): ReactNode {
  switch (entry.kind) {
    case 'column':
      return messages.board.column(entry.column);
    case 'your_turn':
      return <HolderMark holder={{ kind: 'you' }} />;
    case 'person':
      return <HolderMark holder={{ kind: 'person', name: entry.name }} />;
    case 'agent':
      return <HolderMark holder={{ kind: 'agent', name: entry.name }} />;
    case 'waiting':
      return messages.moveTo.waiting;
    case 'unassigned':
      return <HolderMark holder={{ kind: 'unassigned' }} />;
    case 'up':
      return messages.moveTo.up;
    case 'down':
      return messages.moveTo.down;
  }
}

const entryKey = (entry: MoveEntry) =>
  entry.kind === 'column'
    ? `column:${entry.column}`
    : entry.kind === 'person'
      ? `person:${entry.userId}`
      : entry.kind === 'agent'
        ? `agent:${entry.agentId}`
        : entry.kind;

/**
 * "Move to…": every place a drag can reach, in three
 * groups, as a menu, or a sheet from the bottom on a phone. It is how a card moves on a
 * phone and with a screen reader. An entry that would be refused is not offered, and a
 * line at the top says why. The current column and holder carry a tick.
 */
export function MoveToMenu({
  card,
  turn,
  place,
  viewer,
  holders,
  blockerKey,
  onChoose,
  trigger,
  className,
}: {
  card: CardTile;
  turn: Turn;
  place: Place;
  viewer: Ref;
  holders: Holders;
  /** The key of the first open blocker, when the page knows it. */
  blockerKey: string | null;
  onChoose: (entry: MoveEntry, plan: DropPlan) => void;
  /** A button of the page's own, in place of the icon button. */
  trigger?: ReactNode;
  className?: string;
}) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const menu = moveMenu(card, turn, place, viewer, holders);
  const sections: { label: string; entries: MoveEntry[] }[] = [
    { label: messages.moveTo.columns, entries: menu.columns },
    { label: messages.moveTo.turn, entries: menu.turn },
    { label: messages.moveTo.order, entries: menu.order },
  ].filter((section) => section.entries.length > 0);
  const notice =
    menu.blockedBy === undefined
      ? null
      : blockerKey
        ? messages.moveTo.blockedBy(blockerKey)
        : messages.moveTo.blocked;
  const choose = (entry: MoveEntry) => {
    setOpen(false);
    onChoose(entry, entry.plan);
  };

  const button = trigger ?? (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={messages.moveTo.label(card.key)}
      title={messages.moveTo.label(card.key)}
      className={className}
    >
      <EllipsisIcon aria-hidden="true" />
    </Button>
  );

  if (phone) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{button}</SheetTrigger>
        <SheetContent side="bottom" title={messages.moveTo.label(card.key)}>
          {notice ? (
            <p className="border-b px-4 py-3 text-meta text-muted-foreground">{notice}</p>
          ) : null}
          {sections.map((section) => (
            <section key={section.label} aria-label={section.label} className="border-b py-1">
              <h3 className="section-label px-4 pt-2 pb-1">{section.label}</h3>
              <ul>
                {section.entries.map((entry) => (
                  <li key={entryKey(entry)}>
                    <button
                      type="button"
                      className="flex min-h-12 w-full items-center gap-3 px-4 text-left focus-visible:outline-offset-[-2px]"
                      aria-current={entry.current ? 'true' : undefined}
                      onClick={() => choose(entry)}
                    >
                      <span className="min-w-0 flex-1">{entryLabel(entry)}</span>
                      {entry.current ? (
                        <CheckIcon className="size-4 shrink-0" aria-hidden="true" />
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {notice ? <p className="px-1.5 py-1 text-meta text-muted-foreground">{notice}</p> : null}
        {sections.map((section, index) => (
          <DropdownMenuGroup key={section.label}>
            {index > 0 || notice ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>{section.label}</DropdownMenuLabel>
            {section.entries.map((entry) => (
              <DropdownMenuItem
                key={entryKey(entry)}
                onSelect={() => choose(entry)}
                className={cn(entry.current && 'font-medium')}
                aria-current={entry.current ? 'true' : undefined}
              >
                <span className="min-w-0 flex-1">{entryLabel(entry)}</span>
                {entry.current ? <CheckIcon className="ml-auto" aria-hidden="true" /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
