import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleXIcon, CopyIcon, DownloadIcon, FileIcon } from 'lucide-react';
import { useEffect, useId, useState, type Ref as ReactRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { markRow, refreshLaunch, storeListing } from '@/lib/launch';
import { rowCount } from '@/lib/listing-count';
import { launchAbilities } from '@/lib/permissions';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';

/*
 * One listing (Listings): its intro, its groups with their intros,
 * and its rows in file order. A row's value sits behind Copy, which puts the exact source
 * text on the clipboard. Nothing here uploads or submits anything.
 *
 * The intros and notes are Markdown. There is no Markdown pipeline yet, so they are shown
 * as text with their line breaks kept, as a card's body is; a table in an
 * intro stays readable in the mono face.
 */

/** Puts the text on the clipboard. False when the browser refuses. */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Markdown shown as its text, one block at a time: a table in the mono
 * face, so its columns line up, and any other block as text with its line breaks.
 */
function MarkdownText({ text, className }: { text: string; className?: string }) {
  const blocks = text.split(/\n\s*\n/).filter((block) => block.trim() !== '');
  return (
    <div className={cn('grid max-w-[64ch] gap-2 text-foreground-soft', className)}>
      {blocks.map((block, index) => {
        const table = /^\s*\|.*\|\s*$/m.test(block);
        return (
          <p
            key={index}
            className={cn(
              'whitespace-pre-wrap',
              table && 'max-w-full overflow-x-auto font-mono text-meta whitespace-pre',
            )}
          >
            {block}
          </p>
        );
      })}
    </div>
  );
}

export function ListingView({
  listing,
  level = 'h2',
  titleId,
  titleRef,
}: {
  listing: Listing;
  level?: 'h1' | 'h2';
  titleId?: string;
  titleRef?: ReactRef<HTMLHeadingElement> | undefined;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const can = launchAbilities(me, workspace.entry.workspace.id, listing.projectId);
  // Who ticked a row on whose word: the names of people and agents.
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: can.readPeople });
  const names = namesOf(people.data);
  const viewer: Ref = { kind: 'user', id: me.user.id };
  const Heading = level;
  const ownId = useId();
  const left = listing.rows.filter((row) => row.doneAt === null).length;
  return (
    <section
      aria-labelledby={titleId ?? ownId}
      className="grid min-w-0 gap-4"
      data-listing={listing.key}
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase">
            {messages.turn.kind('listing')}
          </span>
          <span className="font-mono text-meta text-muted-foreground">{listing.key}</span>
          <Badge>{messages.launch.store(listing.store)}</Badge>
        </div>
        <Heading
          id={titleId ?? ownId}
          ref={titleRef}
          tabIndex={-1}
          className="text-item font-semibold break-words focus-visible:outline-none"
        >
          {listing.title}
        </Heading>
        <p className="flex flex-wrap gap-x-3 text-meta text-muted-foreground">
          <span>{messages.launch.rowsLeft(left, listing.rows.length)}</span>
          <span className="inline-flex min-w-0 items-center gap-1 font-mono">
            <FileIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{listing.sourceFile}</span>
          </span>
        </p>
      </div>
      {listing.intro ? <MarkdownText text={listing.intro} /> : null}
      {listing.groups.map((group) => {
        const rows = listing.rows.filter((row) => row.group === group.title);
        return (
          <section key={group.title} className="grid min-w-0 gap-2">
            <h3 className="border-b pb-1 text-line font-semibold">{group.title}</h3>
            {group.intro ? <MarkdownText text={group.intro} className="text-meta" /> : null}
            <ol className="grid">
              {rows.map((row) => (
                <Row
                  key={row.key}
                  listing={listing}
                  row={row}
                  mayMark={can.markRows}
                  names={names}
                  viewer={viewer}
                />
              ))}
            </ol>
          </section>
        );
      })}
    </section>
  );
}

function Row({
  listing,
  row,
  mayMark,
  names,
  viewer,
}: {
  listing: Listing;
  row: ListingRow;
  mayMark: boolean;
  names: Names;
  viewer: Ref;
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const [shown, setShown] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const done = shown ?? row.doneAt !== null;
  const count = row.value === '' ? null : rowCount(row.value, row.limit);
  const tickId = useId();
  const tick = useMutation({
    mutationFn: (next: boolean) => markRow(listing.id, row.key, next),
    onMutate: (next) => setShown(next),
    onSuccess: (saved) => storeListing(queryClient, workspace.slug, saved),
    onError: (error) => toastFailure(`${messages.launch.tickFailed} ${errorMessage(error)}`),
    onSettled: () => {
      setShown(null);
      refreshLaunch(queryClient, workspace.slug);
    },
  });
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <li
      className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-b py-3"
      data-row={row.key}
    >
      <label data-touch className="pt-0.5" htmlFor={tickId}>
        <Checkbox
          id={tickId}
          checked={done}
          disabled={!mayMark}
          aria-label={messages.launch.tickLabel(row.label)}
          onCheckedChange={(value) => {
            if (!mayMark || tick.isPending) return;
            tick.mutate(value === true);
          }}
        />
      </label>
      <div className="grid min-w-0 gap-1.5">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{row.n}.</span>
          <span className={cn('font-medium break-words', done && 'text-foreground-soft')}>
            {row.label}
          </span>
          {row.locale ? <Badge className="font-mono">{row.locale}</Badge> : null}
        </p>
        {row.value !== '' ? (
          <div className="grid min-w-0 gap-1">
            <div className="flex min-w-0 items-start gap-2 rounded-md border bg-muted px-3 py-2">
              <span className="min-w-0 flex-1 text-body break-words whitespace-pre-wrap">
                {row.value}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 max-sm:h-11"
                aria-label={messages.launch.copyLabel(row.label)}
                onClick={() => {
                  void copy(row.value).then((ok) => {
                    if (ok) setCopied(true);
                    else toastFailure(messages.launch.copyFailed);
                  });
                }}
              >
                <CopyIcon aria-hidden="true" />
                {copied ? messages.launch.copied : messages.launch.copy}
              </Button>
            </div>
            {count ? (
              <p
                className={cn(
                  'flex items-center gap-1 text-small tabular-nums',
                  count.over ? 'text-state-failed' : 'text-muted-foreground',
                )}
                aria-label={count.label}
              >
                {count.over ? <CircleXIcon aria-hidden="true" className="size-3.5" /> : null}
                <span aria-hidden="true">{count.text}</span>
                {count.over ? <span aria-hidden="true">· {count.over}</span> : null}
              </p>
            ) : null}
          </div>
        ) : null}
        {row.where || row.do || row.when ? (
          <dl className="grid gap-0.5 text-meta">
            {(
              [
                [messages.launch.where, row.where],
                [messages.launch.rowDo, row.do],
                [messages.launch.rowWhen, row.when],
              ] as const
            ).map(([term, value]) =>
              value ? (
                <div key={term} className="flex gap-1.5">
                  <dt className="text-muted-foreground">{term}:</dt>
                  <dd className="min-w-0 break-words">{value}</dd>
                </div>
              ) : null,
            )}
          </dl>
        ) : null}
        {row.link ? (
          <a
            href={row.link}
            target="_blank"
            rel="noreferrer noopener"
            className="link w-fit text-meta break-all"
          >
            {row.link}
          </a>
        ) : null}
        {row.note ? <MarkdownText text={row.note} className="text-meta" /> : null}
        {done && shown === null && row.doneAgentId !== null && row.doneBy !== null ? (
          <OnWordNote
            line={(agent) =>
              messages.launch.rowOnWord(agent, personName(row.doneBy!.id, viewer, names))
            }
            agentId={row.doneAgentId}
            quote={row.doneQuote}
            names={names}
          />
        ) : null}
        {row.files.length > 0 ? (
          <ul className="flex flex-wrap gap-3">
            {row.files.map((file) =>
              file.fileId ? (
                <li key={file.path} className="grid max-w-full gap-1">
                  {file.mime?.startsWith('image/') ? (
                    <img
                      src={`/api/v1/files/${file.fileId}`}
                      alt={file.path}
                      width={file.width ?? undefined}
                      height={file.height ?? undefined}
                      className="h-auto max-h-80 w-auto max-w-full rounded-md border object-contain"
                    />
                  ) : null}
                  <a
                    href={`/api/v1/files/${file.fileId}`}
                    download={file.name ?? undefined}
                    className="link inline-flex w-fit items-center gap-1 text-meta"
                  >
                    <DownloadIcon aria-hidden="true" className="size-3.5" />
                    {messages.launch.download}{' '}
                    <span className="font-mono break-all">{file.path}</span>
                  </a>
                </li>
              ) : (
                <li key={file.path} className="text-meta text-muted-foreground">
                  {messages.launch.notUploaded(file.path)}
                </li>
              ),
            )}
          </ul>
        ) : null}
      </div>
    </li>
  );
}
