import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { postTurn } from '@turnkeel/core';
import type { PostView, Ref } from '@turnkeel/protocol';
import { Fragment, useId, useState, type Ref as ReactRef } from 'react';
import { toast } from 'sonner';
import { HolderMark } from '@/components/holder-mark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SuggestionBox } from '@/features/assistant/suggestion-box';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { discardSuggestion, useSuggestion } from '@/lib/assistant';
import { peopleQuery } from '@/lib/cards';
import { useNow } from '@/lib/clock';
import { formatDateTime } from '@/lib/dates';
import { holderOfAny, namesOf } from '@/lib/holders';
import { reviewAbilities } from '@/lib/permissions';
import {
  fileUrl,
  movePost,
  postOfConflict,
  refreshPosts,
  sendPostNow,
  storePost,
  updatePost,
  type PostMoveEndpoint,
} from '@/lib/review';
import {
  languageName,
  postActions,
  postCopyText,
  sentByWebhook,
  type PostAction,
} from '@/lib/review-model';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { PostFormDialog } from './post-form';
import { PostDateLine, PostStateTag } from './post-tags';
import {
  postDraftKey,
  setPostDraftLocale,
  useAskDraft,
  useFeatureAvailable,
  usePostDraftLocale,
  useReturningFocus,
} from './translate';

const m = messages.review;

export { PostDateLine, PostStateTag };

/**
 * One post of the queue (the Posts view): its title, channel tag,
 * state tag and draft mark, the date line, whose turn it is, the text (a thread as its
 * parts, a poll as its options), the media, and the buttons its state and the viewer's
 * role allow. The same block is the pane of a Post line in Your turn.
 */
export function PostBlock({
  view,
  publisher,
  channels = [],
  projectKey,
  locales,
  level = 'h2',
  titleId,
  titleRef,
  itemBar = false,
}: {
  view: PostView;
  publisher: boolean;
  channels?: readonly string[];
  projectKey: string;
  locales: readonly string[];
  level?: 'h1' | 'h2' | 'h3';
  titleId?: string;
  titleRef?: ReactRef<HTMLHeadingElement> | undefined;
  /** In a pane, the item bar's kind label heads the block. */
  itemBar?: boolean;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const { post } = view;
  const can = reviewAbilities(me, workspace.entry.workspace.id, post.projectId);
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: can.readPeople });
  const names = namesOf(people.data);
  const viewer: Ref = { kind: 'user', id: me.user.id };
  const ownTitleId = useId();
  const Heading = level;
  const title = post.title ?? post.channel;
  const translateAvailable = useFeatureAvailable(
    workspace.slug,
    'translate_post',
    can.translatePost,
  );
  const actions = postActions(post, publisher, {
    write: can.writePosts,
    skip: can.skipPosts,
    approve: can.approvePosts,
    send: can.sendPosts,
    translate: translateAvailable,
  });
  const [editing, setEditing] = useState(false);
  // The text of an Accept the server refused because the post changed meanwhile.
  const [textConflict, setTextConflict] = useState<{
    mine: string;
    callId: string;
    theirs: string;
    rev: number;
  } | null>(null);
  const keepMine = useMutation({
    mutationFn: (conflict: { mine: string; callId: string; rev: number }) =>
      updatePost(post.id, { rev: conflict.rev, text: conflict.mine, draft: conflict.callId }),
    onSuccess: (saved) => {
      storePost(queryClient, workspace.slug, saved);
      setTextConflict(null);
      discardSuggestion(postDraftKey(me.user.id, workspace.slug, post.id));
    },
    onError: (error) => {
      const current = postOfConflict(error);
      if (current) storePost(queryClient, workspace.slug, current);
      toastFailure(errorMessage(error));
    },
    onSettled: () => refreshPosts(queryClient, workspace.slug),
  });

  const sendNow = useMutation({
    mutationFn: () => sendPostNow(post.id),
    onSuccess: (saved) => {
      storePost(queryClient, workspace.slug, saved);
      toast(m.sentNow);
    },
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: () => refreshPosts(queryClient, workspace.slug),
  });

  const move = useMutation({
    mutationFn: (endpoint: PostMoveEndpoint) =>
      movePost(post.id, endpoint, endpoint === 'approve' ? { rev: post.rev } : {}),
    onSuccess: (saved, endpoint) => {
      storePost(queryClient, workspace.slug, saved);
      toast(m.moved(endpoint));
    },
    onError: (error) => {
      // The post was edited since the person read it: the page shows it as it is now.
      const current = postOfConflict(error);
      if (current) storePost(queryClient, workspace.slug, current);
      toastFailure(errorMessage(error));
    },
    onSettled: () => refreshPosts(queryClient, workspace.slug),
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(postCopyText(post));
      toast(m.copied);
    } catch {
      toastFailure(m.copyFailed);
    }
  };

  const now = useNow();
  const byWebhook = sentByWebhook(post, publisher);
  const sendLine =
    post.status === 'needs_ok' && byWebhook
      ? post.scheduledAt
        ? m.willSendAt(formatDateTime(post.scheduledAt))
        : m.willSendSoon
      : post.status === 'approved' && byWebhook
        ? post.scheduledAt === null
          ? m.noDateWaits
          : Date.parse(post.scheduledAt) > now
            ? m.sendsAt(formatDateTime(post.scheduledAt))
            : m.sendsSoon
        : post.status === 'approved'
          ? m.postByHand
          : null;

  const draftKey = postDraftKey(me.user.id, workspace.slug, post.id);
  const suggestion = useSuggestion(draftKey);
  const draftLocale = usePostDraftLocale(draftKey);
  const ask = useAskDraft(workspace.slug);
  const { attach: attachControl, returnFocus } = useReturningFocus();
  const askDraft = (locale: string) => {
    setPostDraftLocale(draftKey, locale);
    ask(draftKey, { feature: 'translate_post', subject: { type: 'post', id: post.id }, locale });
  };

  const button = (action: PostAction) => {
    const label = action === 'draft' ? m.draftInMenu : m.action(action);
    const common = {
      variant: 'outline' as const,
      className: 'max-sm:h-11',
      'aria-label': m.actionLabel(label, title),
    };
    switch (action) {
      case 'submit':
      case 'approve':
      case 'retry':
      case 'unapprove':
      case 'posted':
      case 'restore':
      case 'skip': {
        const endpoint: PostMoveEndpoint = action === 'retry' ? 'approve' : action;
        const primary = action === 'approve' || action === 'retry';
        return (
          <Button
            {...common}
            variant={primary ? 'default' : 'outline'}
            pending={move.isPending && move.variables === endpoint}
            onClick={() => {
              if (!move.isPending) move.mutate(endpoint);
            }}
          >
            {label}
          </Button>
        );
      }
      case 'send_now':
        return (
          <Button
            {...common}
            variant="default"
            pending={sendNow.isPending}
            onClick={() => {
              if (!sendNow.isPending) sendNow.mutate();
            }}
            data-send-now
          >
            {label}
          </Button>
        );
      case 'edit':
        return (
          <Button {...common} onClick={() => setEditing(true)}>
            {label}
          </Button>
        );
      case 'copy':
        return (
          <Button {...common} onClick={() => void copy()}>
            {label}
          </Button>
        );
      case 'draft':
        return suggestion === null && locales.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={attachControl}
                variant="outline"
                className="max-sm:h-11"
                aria-label={m.draftInLabel(title)}
              >
                {label}
                <ChevronDownIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {locales.map((locale) => (
                <DropdownMenuItem key={locale} onSelect={() => askDraft(locale)}>
                  {languageName(locale)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null;
    }
  };

  const approvedNow =
    post.status === 'approved' || (post.status === 'failed' && post.approvedBy !== null);
  return (
    <article className="grid max-w-[56rem] min-w-0 gap-2" data-post={post.id}>
      {itemBar ? (
        <span className="text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {messages.turn.kind('post')}
        </span>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Heading
          id={titleId ?? ownTitleId}
          ref={titleRef}
          tabIndex={-1}
          className={cn(
            'min-w-0 font-semibold break-words focus-visible:outline-none',
            level === 'h3' ? 'text-line' : 'text-item',
          )}
        >
          {title}
        </Heading>
        <Badge>{post.channel}</Badge>
        <PostStateTag status={post.status} canApprove={can.approvePosts} className="text-meta" />
        {post.textDraft ? <Badge>{m.drafted}</Badge> : null}
      </div>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
        <PostDateLine post={post} />
        {post.campaign !== null ? (
          <span className="break-words" data-campaign>
            {m.campaign}: {post.campaign}
          </span>
        ) : null}
        {turn.holder !== null ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {m.turn}
            <HolderMark
              holder={holderOfAny(turn.holder, viewer, names)}
              className="text-foreground-soft"
            />
          </span>
        ) : null}
        {post.source?.kind === 'import' ? (
          // The importer stamps a post with the system too; it was never sent from here.
          <span>{m.importedFromHub}</span>
        ) : post.status === 'posted' && post.result !== null && post.updatedBy.kind === 'system' ? (
          <span>{m.sentByWebhook}</span>
        ) : null}
        {post.result?.url ? (
          <a href={post.result.url} target="_blank" rel="noreferrer noopener" className="link">
            {m.openResult}
          </a>
        ) : null}
      </p>
      {post.status === 'failed' && post.error ? (
        <p className="flex items-start gap-1.5 text-meta text-state-failed">
          <CircleXIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="grid gap-0.5">
            <span>{post.error}</span>
            {post.receiverSaid ? (
              <span className="break-words whitespace-pre-wrap" data-receiver-said>
                {m.receiverSaid(post.receiverSaid)}
              </span>
            ) : null}
          </span>
        </p>
      ) : null}

      {textConflict ? (
        <section
          aria-label={m.textConflict}
          className="grid gap-3 rounded-xl border border-border-strong px-4 py-3"
          data-text-conflict
        >
          <p>{m.textConflict}</p>
          <div className="@container">
            <div className="grid gap-4 @min-[560px]:grid-cols-2 @min-[560px]:gap-5">
              <div className="grid content-start gap-1">
                <h4 className="section-label">{m.theirText}</h4>
                <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
                  {textConflict.theirs}
                </p>
              </div>
              <div className="grid content-start gap-1">
                <h4 className="section-label">{m.yourText}</h4>
                <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
                  {textConflict.mine}
                </p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="max-sm:h-11"
              pending={keepMine.isPending}
              onClick={() => keepMine.mutate(textConflict)}
            >
              {m.keepMine}
            </Button>
            <Button variant="outline" className="max-sm:h-11" onClick={() => setTextConflict(null)}>
              {m.useTheirs}
            </Button>
          </div>
        </section>
      ) : null}

      <PostText post={post} />

      {post.link ? (
        <p className="text-meta text-muted-foreground">
          {m.linkInPost}{' '}
          <a
            href={/^https?:\/\//i.test(post.link) ? post.link : undefined}
            target="_blank"
            rel="noreferrer noopener"
            className="link break-all"
          >
            {post.link}
          </a>
        </p>
      ) : null}

      {post.status !== 'skipped' ? <TrackedLinkLine view={view} /> : null}

      <PostedLinkLine view={view} workspace={workspace.slug} canSet={can.sendPosts} />

      <PostResultsBlock view={view} names={names} demo={workspace.entry.workspace.demo} />

      {view.files.length > 0 ? (
        <ul aria-label={m.media} className="flex flex-wrap gap-2">
          {view.files.map((file) => (
            <li
              key={file.id}
              className="flex size-24 items-center justify-center overflow-hidden rounded-md border bg-muted"
            >
              {file.mime.startsWith('video/') ? (
                <video
                  src={fileUrl(file.id)}
                  controls
                  preload="metadata"
                  aria-label={file.name}
                  className="max-h-full max-w-full object-contain"
                />
              ) : file.mime.startsWith('image/') ? (
                <img
                  src={fileUrl(file.id)}
                  alt={file.name}
                  loading="lazy"
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <a href={fileUrl(file.id)} className="link p-1 text-meta break-all">
                  {file.name}
                </a>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {view.asset ? (
        <p className="text-meta text-muted-foreground">
          {m.goesWith}{' '}
          <a
            className="link"
            href={`/w/${workspace.slug}/marketing/assets?${new URLSearchParams({ project: projectKey, asset: view.asset.key, filter: 'all' }).toString()}`}
          >
            {view.asset.title}
          </a>
        </p>
      ) : null}

      {post.manual && post.how ? (
        <div className="grid gap-0.5">
          <p className="text-meta font-medium text-foreground-soft">{m.how}</p>
          <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">{post.how}</p>
        </div>
      ) : null}

      {suggestion !== null ? (
        <SuggestionBox
          suggestionKey={draftKey}
          names={names}
          ws={workspace.slug}
          manage={workspace.abilities.manageAssistant}
          returnFocus={returnFocus}
          onAskAgain={() => draftLocale !== null && askDraft(draftLocale)}
          lang={draftLocale ?? undefined}
          source={{
            label: m.text,
            text: post.text,
            draftLabel: draftLocale ? languageName(draftLocale) : m.text,
          }}
          warning={approvedNow ? m.replaceClears : undefined}
          accept={
            can.writePosts && post.status !== 'sending' && post.status !== 'posted'
              ? {
                  label: m.replaceText,
                  run: async (text, callId) => {
                    try {
                      const saved = await updatePost(post.id, {
                        rev: post.rev,
                        text,
                        draft: callId,
                      });
                      storePost(queryClient, workspace.slug, saved);
                      refreshPosts(queryClient, workspace.slug);
                    } catch (error) {
                      // Someone changed the post meanwhile: its field shows both texts,
                      // and the suggestion stays.
                      const current = postOfConflict(error);
                      if (current) {
                        storePost(queryClient, workspace.slug, current);
                        setTextConflict({
                          mine: text,
                          callId,
                          theirs: current.post.text,
                          rev: current.post.rev,
                        });
                      }
                      throw error;
                    }
                  },
                }
              : null
          }
        />
      ) : null}

      {approvedNow && post.approvedBy !== null && post.approvedAgentId !== null ? (
        // An approval an agent gave on a person's word names both.
        <div className="grid gap-0.5 text-meta" data-approved-on-word>
          <p className="text-muted-foreground">
            {m.approvedOnWord(
              m.onWord(
                names.agent(post.approvedAgentId) ?? messages.holder.anAgent,
                post.approvedBy.id.toLowerCase() === me.user.id.toLowerCase()
                  ? messages.common.you
                  : (names.person(post.approvedBy.id) ?? messages.holder.someone),
              ),
            )}
          </p>
          {post.approvedQuote !== null ? (
            <figure className="grid gap-0.5">
              <figcaption className="text-muted-foreground">
                {m.quotedBy(names.agent(post.approvedAgentId) ?? messages.holder.anAgent)}
              </figcaption>
              <blockquote className="max-w-[64ch] border-l-2 ps-2 break-words whitespace-pre-wrap">
                {post.approvedQuote}
              </blockquote>
            </figure>
          ) : null}
        </div>
      ) : null}

      {sendLine ? (
        <p className="text-meta text-muted-foreground" data-send-line>
          {sendLine}
        </p>
      ) : null}

      {actions.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {actions.map((action) => (
            <Fragment key={action}>{button(action)}</Fragment>
          ))}
        </div>
      ) : null}

      <PostFormDialog
        open={editing}
        onOpenChange={setEditing}
        project={{ key: projectKey }}
        view={view}
        channels={channels}
        mayUpload={can.upload}
        mayReadAssets={can.readAssets}
      />
    </article>
  );
}

/** The post's text: one text, a thread as its parts, or a poll as its question and options. */
function PostText({ post }: { post: PostView['post'] }) {
  if (post.thread) {
    const total = post.thread.length + 1;
    return (
      <ol className="grid gap-2">
        {[post.text, ...post.thread].map((part, index) => (
          <li key={index} className="grid gap-0.5">
            <span className="text-meta text-muted-foreground">{m.part(index + 1, total)}</span>
            <span className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
              {part}
            </span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <div className="grid gap-2">
      <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">{post.text}</p>
      {post.poll ? (
        <div className="grid gap-1">
          <p className="text-meta text-muted-foreground">{m.pollOptions}</p>
          <ul className="grid max-w-sm gap-1.5">
            {post.poll.map((option, index) => (
              <li key={index} className="rounded-md bg-muted px-3 py-1.5">
                {option}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
