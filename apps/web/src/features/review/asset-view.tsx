import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssetNote, AssetVariant, AssetView as AssetViewData, Ref } from '@turnkeel/protocol';
import { CheckIcon, EllipsisIcon, TriangleAlertIcon, TypeIcon, VideoIcon } from 'lucide-react';
import { useCallback, useId, useRef, useState, type ReactNode, type Ref as ReactRef } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { HolderMark } from '@/components/holder-mark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SuggestionBox } from '@/features/assistant/suggestion-box';
import { StateTag } from '@/features/board/views/common';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { useSuggestion } from '@/lib/assistant';
import { peopleQuery } from '@/lib/cards';
import { formatDateTime, formatDay } from '@/lib/dates';
import { holderOfRef, namesOf, type Names } from '@/lib/holders';
import { reviewAbilities } from '@/lib/permissions';
import { keys } from '@/lib/queries';
import {
  archiveAsset,
  clearDecision,
  decideAsset,
  fileUrl,
  proposeAsset,
  refreshReview,
  storeAsset,
  versionsOf,
} from '@/lib/review';
import {
  draftSourceOf,
  isViewer,
  languageName,
  localeDiffs,
  pressedDecision,
  proposeWithText,
  proposedAt,
  standingOf,
  type LocaleDiff,
} from '@/lib/review-model';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { AssetNoteBox } from './asset-note';
import { assetDraftKey, useAskDraft, useFeatureAvailable, useReturningFocus } from './translate';

const m = messages.review;

/** The project an asset is shown for: its key and its locales. */
export interface ReviewProject {
  id: string;
  key: string;
  locales: readonly string[];
}

/** Who decided, in a sentence: "you" for the viewer, else their name. */
function whoOf(ref: Ref, viewer: Ref, names: Names): string {
  if (isViewer(ref, viewer)) return messages.common.you;
  if (ref.kind === 'agent') return names.agent(ref.id) ?? messages.holder.anAgent;
  return names.person(ref.id) ?? messages.holder.someone;
}

/**
 * Who decided, or wrote a note: the person, or "builder on Rita's word" when an agent did
 * it on their word with assets:decide, never the person alone.
 */
function whoOnWord(ref: Ref, agentId: string | null, viewer: Ref, names: Names): string {
  const person = whoOf(ref, viewer, names);
  if (agentId === null) return person;
  return m.onWord(names.agent(agentId) ?? messages.holder.anAgent, person);
}

/**
 * Where an asset stands, as its state tag: Needs your OK (or Open
 * for a viewer who may not decide), Approved, Needs changes, "Changed since … approved"
 * and "Redone since …'s note".
 */
export function AssetStateTag({
  view,
  viewer,
  names,
  canDecide,
  className,
}: {
  view: Pick<AssetViewData, 'decision' | 'changedSinceDecision'>;
  viewer: Ref;
  names: Names;
  canDecide: boolean;
  className?: string;
}) {
  const standing = standingOf(view);
  switch (standing.kind) {
    case 'open':
      return (
        <StateTag state="open" className={className}>
          {canDecide ? m.needsYourOk : m.open}
        </StateTag>
      );
    case 'approved':
      return (
        <StateTag state="passed" className={className}>
          {m.approved}
        </StateTag>
      );
    case 'changes':
      return (
        <StateTag state="changes" className={className}>
          {m.needsChanges}
        </StateTag>
      );
    case 'changed':
      return (
        <StateTag state="changes" className={className}>
          {isViewer(standing.decision.by, viewer)
            ? m.changedSinceYou
            : m.changedSince(whoOf(standing.decision.by, viewer, names))}
        </StateTag>
      );
    case 'redone':
      return (
        <StateTag state="changes" className={className}>
          {isViewer(standing.decision.by, viewer)
            ? m.redoneSinceYou
            : m.redoneSince(whoOf(standing.decision.by, viewer, names))}
        </StateTag>
      );
  }
}

/** The locales an asset shows: the project's, then any other its variants have, as chosen. */
export function figureLocales(
  view: Pick<AssetViewData, 'variants'>,
  projectLocales: readonly string[],
  shown: readonly string[] | null,
): string[] {
  const all = [...projectLocales, ...view.variants.map((variant) => variant.locale)].filter(
    (locale, index, list) =>
      list.findIndex((other) => other.toLowerCase() === locale.toLowerCase()) === index,
  );
  if (shown === null) return all;
  const wanted = new Set(shown.map((locale) => locale.toLowerCase()));
  return all.filter((locale) => wanted.has(locale.toLowerCase()));
}

const variantOf = (view: Pick<AssetViewData, 'variants'>, locale: string) =>
  view.variants.find((variant) => variant.locale.toLowerCase() === locale.toLowerCase());

/**
 * One asset (the Review view, the pane): its item bar with Archive,
 * the title with its flags, where it stands and who proposed it, one figure per locale
 * side by side with Compare languages, the proposer's note, the viewer's note, other
 * notes, and Approve and Needs changes. The same view is Review's pane and page and the
 * pane of an Asset line in Your turn.
 */
export function AssetView({
  view,
  project,
  shownLocales = null,
  level = 'h2',
  titleId,
  titleRef,
  onArchived,
}: {
  view: AssetViewData;
  project: ReviewProject;
  /** The locales the locale switch keeps, or null for all. */
  shownLocales?: readonly string[] | null;
  level?: 'h1' | 'h2';
  titleId?: string;
  titleRef?: ReactRef<HTMLHeadingElement> | undefined;
  onArchived?: () => void;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const can = reviewAbilities(me, workspace.entry.workspace.id, view.asset.projectId);
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: can.readPeople });
  const names = namesOf(people.data);
  const viewer: Ref = { kind: 'user', id: me.user.id };
  const ownTitleId = useId();
  const Heading = level;
  const archived = view.asset.archivedAt !== null;
  const { asset } = view;

  // A decision shows at once and is put back with the server's sentence when refused.
  const [shown, setShown] = useState<AssetViewData | null>(null);
  const current = shown ?? view;
  const standing = standingOf(current);
  const pressed = pressedDecision(standing);
  // A press while the one before is on its way is not lost: the writes go one after the
  // other, in the order of the presses, and the page shows the last press at once.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inFlight = useRef(0);
  const decide = useMutation({
    mutationFn: (next: 'approved' | 'changes' | null) => {
      // The decision names the versions the person saw, taken at the press.
      const seen = versionsOf(view);
      const run = queue.current.then(() =>
        next === null ? clearDecision(asset.id) : decideAsset(asset.id, next, seen),
      );
      queue.current = run.catch(() => undefined);
      return run;
    },
    onMutate: (next) => {
      inFlight.current += 1;
      setShown({
        ...view,
        decision:
          next === null
            ? null
            : {
                status: next,
                by: viewer,
                at: new Date().toISOString(),
                versions: {},
                hashes: {},
                agentId: null,
                quote: null,
              },
        changedSinceDecision: false,
        status: next === null ? 'waiting' : next,
      });
    },
    onSuccess: (saved) => storeAsset(queryClient, workspace.slug, saved),
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: () => {
      inFlight.current -= 1;
      if (inFlight.current > 0) return;
      setShown(null);
      refreshReview(queryClient, workspace.slug);
    },
  });

  const [archiveOpen, setArchiveOpen] = useState(false);
  const archive = useMutation({
    mutationFn: () => archiveAsset(asset.id),
    onSuccess: (saved) => {
      storeAsset(queryClient, workspace.slug, saved);
      setArchiveOpen(false);
      toast(m.archived(asset.title));
      onArchived?.();
    },
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: () => refreshReview(queryClient, workspace.slug),
  });

  const onNoteSaved = useCallback(
    (note: AssetNote) => {
      queryClient.setQueriesData<{ items: AssetViewData[] }>(
        { queryKey: keys.review(workspace.slug) },
        (data) => {
          if (!data || !Array.isArray(data.items) || !('groups' in data)) return data;
          return {
            ...data,
            items: data.items.map((one) =>
              one.asset.id !== note.assetId
                ? one
                : {
                    ...one,
                    notes: [...one.notes.filter((other) => other.userId !== note.userId), note],
                  },
            ),
          };
        },
      );
    },
    [queryClient, workspace.slug],
  );

  const locales = figureLocales(view, project.locales, shownLocales);
  const myNote =
    view.notes.find((note) => note.userId.toLowerCase() === me.user.id.toLowerCase()) ?? null;
  const others = view.notes.filter(
    (note) => note.userId.toLowerCase() !== me.user.id.toLowerCase() && note.text.trim() !== '',
  );
  const decision = current.decision;

  return (
    <article className="grid max-w-[56rem] min-w-0 gap-5" data-asset={asset.key}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {messages.turn.kind('asset')}
        </span>
        <span className="font-mono text-meta text-muted-foreground">{asset.key}</span>
        <Badge>{view.group.title}</Badge>
        <span className="flex-1" />
        {can.archive && !archived ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.moreFor(asset.title)}
                title={m.moreFor(asset.title)}
                className="max-sm:size-11"
              >
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setArchiveOpen(true)}>{m.archive}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="grid gap-2">
        <Heading
          id={titleId ?? ownTitleId}
          ref={titleRef}
          tabIndex={-1}
          className="text-item font-semibold break-words focus-visible:outline-none"
        >
          {asset.title}
        </Heading>
        {asset.flags.length > 0 ? (
          <p className="flex flex-wrap gap-1.5">
            {asset.flags.map((flag) => (
              <Badge key={flag}>{flag}</Badge>
            ))}
          </p>
        ) : null}
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
          <AssetStateTag
            view={current}
            viewer={viewer}
            names={names}
            canDecide={can.decide}
            className="text-meta"
          />
          {decision ? (
            <span data-decided>
              {(decision.status === 'approved' ? m.approvedBy : m.changesBy)(
                whoOnWord(decision.by, decision.agentId, viewer, names),
                formatDay(decision.at),
              )}
            </span>
          ) : null}
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {m.proposedBy}
            <HolderMark
              holder={holderOfRef(asset.proposedBy, viewer, names)}
              className="text-foreground-soft"
            />
            <time dateTime={proposedAt(view)} title={formatDateTime(proposedAt(view))}>
              {formatDay(proposedAt(view))}
            </time>
          </span>
        </p>
        {decision ? (
          <QuoteOnWord quote={decision.quote} agentId={decision.agentId} names={names} />
        ) : null}
        {archived ? <p className="text-meta text-muted-foreground">{m.archivedNote}</p> : null}
      </div>

      <section aria-labelledby={`${ownTitleId}-figures`} className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${ownTitleId}-figures`} className="section-label">
            {m.figures}
          </h3>
          {locales.length > 0 ? (
            <CompareDialog
              view={view}
              project={project}
              locales={locales}
              viewer={viewer}
              names={names}
            />
          ) : null}
        </div>
        <FigureRow
          view={view}
          locales={locales}
          project={project}
          mayDraft={can.translateAsset && !archived}
        />
      </section>

      <section className="grid gap-1 border-y py-3">
        <h3 className="flex flex-wrap items-center gap-1.5 text-meta font-medium text-foreground-soft">
          {m.proposerNote}
          <HolderMark holder={holderOfRef(asset.proposedBy, viewer, names)} />
          <time dateTime={proposedAt(view)} className="font-normal text-muted-foreground">
            {formatDay(proposedAt(view))}
          </time>
        </h3>
        {asset.note ? (
          <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">{asset.note}</p>
        ) : (
          <p className="text-muted-foreground">{m.noNote}</p>
        )}
      </section>

      {can.note || myNote ? (
        <AssetNoteBox
          key={asset.id}
          assetId={asset.id}
          title={asset.title}
          userId={me.user.id}
          note={myNote}
          editable={can.note && !archived}
          onSaved={onNoteSaved}
        />
      ) : null}

      {others.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="section-label">{m.notesFromOthers}</h3>
          <ul className="border-t">
            {others.map((note) => (
              <li key={note.id} className="grid gap-0.5 border-b py-2">
                <span className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
                  {note.agentId === null ? (
                    <HolderMark
                      holder={holderOfRef({ kind: 'user', id: note.userId }, viewer, names)}
                    />
                  ) : (
                    <span data-note-on-word>
                      {whoOnWord({ kind: 'user', id: note.userId }, note.agentId, viewer, names)}
                    </span>
                  )}
                  <time dateTime={note.at} title={formatDateTime(note.at)}>
                    {formatDay(note.at)}
                  </time>
                </span>
                <span className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
                  {note.text}
                </span>
                <QuoteOnWord quote={note.quote} agentId={note.agentId} names={names} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {can.decide && !archived ? (
        <div
          role="group"
          aria-label={m.decisionLabel}
          className="flex flex-wrap gap-2 max-sm:grid max-sm:grid-cols-2"
        >
          <Button
            size="lg"
            variant={pressed === null ? 'default' : 'outline'}
            aria-pressed={pressed === 'approved'}
            className="max-sm:h-11"
            onClick={() => {
              decide.mutate(pressed === 'approved' ? null : 'approved');
            }}
          >
            {pressed === 'approved' ? <CheckIcon aria-hidden="true" /> : null}
            {m.approve}
          </Button>
          <Button
            size="lg"
            variant="outline"
            aria-pressed={pressed === 'changes'}
            data-tone={pressed === 'changes' ? 'changes' : undefined}
            className="max-sm:h-11 data-[tone=changes]:border-state-changes data-[tone=changes]:text-state-changes"
            onClick={() => {
              decide.mutate(pressed === 'changes' ? null : 'changes');
            }}
          >
            {pressed === 'changes' ? <TriangleAlertIcon aria-hidden="true" /> : null}
            {m.needsChanges}
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={m.archiveTitle(asset.title)}
        confirmLabel={m.archiveConfirm}
        pending={archive.isPending}
        onConfirm={() => archive.mutate()}
      >
        {m.archiveBody}
      </ConfirmDialog>
    </article>
  );
}

// --- Figures ----------------------------------------------------------------------------

/** What a variant is: its picture, its video with its poster, or its text, shown whole. */
function VariantBody({
  variant,
  kind,
  title,
  large = false,
}: {
  variant: AssetVariant;
  kind: AssetViewData['asset']['kind'];
  title: string;
  large?: boolean;
}) {
  const language = languageName(variant.locale);
  if (kind === 'text' || (variant.text !== null && variant.fileId === null)) {
    return (
      <p
        lang={variant.locale}
        className="max-w-[64ch] p-3 text-reading break-words whitespace-pre-wrap"
      >
        {variant.text}
      </p>
    );
  }
  if (variant.fileId === null) return null;
  if (kind === 'video') {
    return (
      <video
        controls
        preload="metadata"
        src={fileUrl(variant.fileId)}
        poster={variant.posterFileId ? fileUrl(variant.posterFileId) : undefined}
        aria-label={m.pictureOf(title, language)}
        className={cn(
          'mx-auto block h-auto w-full object-contain',
          large ? 'max-h-[70dvh]' : 'max-h-[28rem]',
        )}
      />
    );
  }
  return (
    <img
      src={fileUrl(variant.fileId)}
      alt={m.pictureOf(title, language)}
      width={variant.width ?? undefined}
      height={variant.height ?? undefined}
      loading="lazy"
      className={cn(
        'mx-auto block h-auto max-w-full object-contain',
        large ? 'max-h-[70dvh]' : 'max-h-[28rem]',
      )}
    />
  );
}

/** The figures side by side in equal columns; past what fits, the row scrolls sideways and snaps. */
function Row({
  children,
  count,
  large = false,
}: {
  children: ReactNode;
  count: number;
  large?: boolean;
}) {
  return (
    <div
      className={cn(
        'grid snap-x snap-mandatory auto-cols-[minmax(150px,1fr)] grid-flow-col gap-5 overflow-x-auto pb-1 sm:auto-cols-[minmax(200px,1fr)]',
        large && 'p-1 sm:auto-cols-[minmax(280px,1fr)]',
        count === 1 && 'auto-cols-[minmax(0,1fr)] sm:auto-cols-[minmax(0,1fr)]',
      )}
    >
      {children}
    </div>
  );
}

function FigureRow({
  view,
  locales,
  project,
  mayDraft,
}: {
  view: AssetViewData;
  locales: readonly string[];
  project: ReviewProject;
  mayDraft: boolean;
}) {
  const workspace = useWorkspace();
  const available = useFeatureAvailable(workspace.slug, 'translate_asset', mayDraft);
  return (
    <Row count={locales.length}>
      {locales.map((locale) => (
        <Figure
          key={locale.toLowerCase()}
          view={view}
          locale={locale}
          project={project}
          draftable={available && draftSourceOf(view, locale, project.locales) !== null}
        />
      ))}
    </Row>
  );
}

/**
 * One locale's figure: the caption with the language's name, its draft mark
 * and Draft in <language>, then the picture, video or text on a surface backdrop. A
 * missing locale is a dashed box of the same size that says so; on a text asset Draft in
 * <language> is its one button. The suggestion box opens in the figure.
 */
function Figure({
  view,
  locale,
  project,
  draftable,
}: {
  view: AssetViewData;
  locale: string;
  project: ReviewProject;
  draftable: boolean;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const variant = variantOf(view, locale);
  const language = languageName(locale);
  const key = assetDraftKey(me.user.id, workspace.slug, view.asset.id, locale);
  const suggestion = useSuggestion(key);
  const ask = useAskDraft(workspace.slug);
  const { attach: attachControl, returnFocus } = useReturningFocus();
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: draftable });
  const askDraft = () =>
    ask(key, {
      feature: 'translate_asset',
      subject: { type: 'asset', id: view.asset.id },
      locale,
    });
  const control =
    draftable && suggestion === null ? (
      <Button
        ref={attachControl}
        variant="outline"
        size="sm"
        className="max-sm:h-11"
        onClick={askDraft}
      >
        {m.draftIn(language)}
      </Button>
    ) : null;
  const box =
    suggestion !== null ? (
      <SuggestionBox
        suggestionKey={key}
        names={namesOf(people.data)}
        ws={workspace.slug}
        manage={workspace.abilities.manageAssistant}
        returnFocus={returnFocus}
        onAskAgain={askDraft}
        lang={locale}
        accept={{
          label: m.saveAs(language),
          run: async (text, callId) => {
            const saved = await proposeAsset(
              workspace.slug,
              project.key,
              view.asset.key,
              proposeWithText(view, locale, text, callId),
            );
            storeAsset(queryClient, workspace.slug, saved);
            refreshReview(queryClient, workspace.slug);
          },
        }}
      />
    ) : null;

  return (
    <figure className="flex min-w-0 snap-start flex-col gap-1.5" data-locale={locale}>
      <figcaption className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-meta font-semibold">{language}</span>
        {variant?.draft ? <Badge>{m.drafted}</Badge> : null}
        {variant ? <span className="flex-1" /> : null}
        {variant ? control : null}
      </figcaption>
      {variant ? (
        <>
          <div className="min-w-0 flex-1 overflow-hidden rounded-md bg-muted">
            <VariantBody variant={variant} kind={view.asset.kind} title={view.asset.title} />
          </div>
          {box}
        </>
      ) : box !== null ? (
        box
      ) : (
        <MissingBox language={language}>{control}</MissingBox>
      )}
    </figure>
  );
}

function MissingBox({ language, children }: { language: string; children?: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={m.missingLabel(language)}
      className="grid min-h-40 flex-1 place-content-center justify-items-center gap-3 rounded-md border border-dashed border-muted-foreground p-4 text-center text-muted-foreground"
    >
      <p>{m.missing(language)}</p>
      {children}
    </div>
  );
}

// --- The compare ------------------------------------------------------------------------

/**
 * Compare languages: every locale at the same, larger
 * scale side by side, with Show differences when the asset has a decision. Show
 * differences outlines each figure whose content is not the one decided on, and says
 * under the language's name how it stands. It closes with Escape or Close, and focus
 * returns to the button that opened it.
 */
function CompareDialog({
  view,
  project,
  locales,
  viewer,
  names,
}: {
  view: AssetViewData;
  project: ReviewProject;
  locales: readonly string[];
  viewer: Ref;
  names: Names;
}) {
  const [differences, setDifferences] = useState(false);
  const switchId = useId();
  const decision = view.decision;
  const diffs = decision ? localeDiffs(view, project.locales) : [];
  const diffOf = (locale: string) =>
    diffs.find((diff) => diff.locale.toLowerCase() === locale.toLowerCase());
  // A locale the decision had and the asset no longer has is shown too, so its removal is seen.
  const removed = differences
    ? diffs.filter(
        (diff) =>
          diff.kind === 'removed' &&
          !locales.some((locale) => locale.toLowerCase() === diff.locale.toLowerCase()),
      )
    : [];
  const all = [...locales, ...removed.map((diff) => diff.locale)];
  const who = decision ? whoOf(decision.by, viewer, names) : '';
  const approved = decision?.status === 'approved';
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="max-sm:h-11">
          {m.compare}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[min(80rem,calc(100%-2rem))] sm:max-h-[calc(100dvh-2rem)] sm:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{m.compareTitle(view.asset.title)}</DialogTitle>
          <DialogDescription>{m.compareIntro}</DialogDescription>
        </DialogHeader>
        {decision ? (
          <div className="grid gap-1">
            <div className="flex items-center gap-2">
              <button
                id={switchId}
                type="button"
                role="switch"
                aria-checked={differences}
                onClick={() => setDifferences((on) => !on)}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-background px-2.5 font-medium transition-colors hover:bg-muted max-sm:h-11',
                  differences && 'border-primary bg-selected font-semibold text-primary',
                )}
              >
                {differences ? <CheckIcon aria-hidden="true" className="size-4" /> : null}
                {m.showDifferences}
              </button>
            </div>
            {differences ? (
              <p className="text-meta text-muted-foreground">{m.differencesNote(who)}</p>
            ) : null}
          </div>
        ) : null}
        <Row count={all.length} large>
          {all.map((locale) => {
            const variant = variantOf(view, locale);
            const language = languageName(locale);
            const diff = differences ? diffOf(locale) : undefined;
            const outlined = diff?.kind === 'changed' || diff?.kind === 'added';
            return (
              <figure
                key={locale.toLowerCase()}
                data-locale={locale}
                data-diff={diff?.kind}
                className={cn(
                  'grid min-w-0 snap-start content-start gap-1.5 rounded-lg p-1',
                  outlined && 'outline-2 outline-offset-2 outline-state-changes outline-dashed',
                )}
              >
                <figcaption className="grid gap-0.5">
                  <span className="text-meta font-semibold">{language}</span>
                  {diff ? <DiffCaption diff={diff} who={who} approved={approved} /> : null}
                </figcaption>
                {variant ? (
                  <div className="min-w-0 overflow-hidden rounded-md bg-muted">
                    <VariantBody
                      variant={variant}
                      kind={view.asset.kind}
                      title={view.asset.title}
                      large
                    />
                  </div>
                ) : (
                  <MissingBox language={language} />
                )}
              </figure>
            );
          })}
        </Row>
      </DialogContent>
    </Dialog>
  );
}

function DiffCaption({
  diff,
  who,
  approved,
}: {
  diff: LocaleDiff;
  who: string;
  approved: boolean;
}) {
  if (diff.kind === 'same') {
    return (
      <span className="inline-flex items-center gap-1 text-meta text-muted-foreground" data-caption>
        <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {m.diffSame(who, approved)}
      </span>
    );
  }
  const text =
    diff.kind === 'changed'
      ? m.diffChanged(formatDay(diff.at), who, approved)
      : diff.kind === 'added'
        ? m.diffAdded(who, approved)
        : m.diffRemoved(who, approved);
  return (
    <span className="inline-flex items-center gap-1 text-meta text-state-changes" data-caption>
      <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
      {text}
    </span>
  );
}

// --- The list's thumbnail ---------------------------------------------------------------

/**
 * The thumbnail of an asset's line: 40 by 40 px with a hairline, the first
 * locale's picture or video poster shown whole on the surface fill; a text asset shows
 * the `Type` icon in quiet text.
 */
export function AssetThumbnail({
  view,
  locales,
}: {
  view: AssetViewData;
  locales: readonly string[];
}) {
  const first =
    locales.map((locale) => variantOf(view, locale)).find((variant) => variant !== undefined) ??
    view.variants[0];
  const box = 'grid size-10 shrink-0 place-items-center overflow-hidden rounded-sm border bg-muted';
  if (view.asset.kind === 'text' || !first) {
    return (
      <span className={box} aria-hidden="true">
        <TypeIcon className="size-4 text-muted-foreground" />
      </span>
    );
  }
  const image = view.asset.kind === 'video' ? first.posterFileId : first.fileId;
  if (!image) {
    return (
      <span className={box} aria-hidden="true">
        <VideoIcon className="size-4 text-muted-foreground" />
      </span>
    );
  }
  return (
    <span className={box} aria-hidden="true">
      <img src={fileUrl(image)} alt="" loading="lazy" className="size-full object-contain" />
    </span>
  );
}
