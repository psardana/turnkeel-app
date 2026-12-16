import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  POST_CAMPAIGN_MAX,
  POST_CHANNEL_MAX,
  POST_FILES_MAX,
  POST_PLANNED_NOTE_MAX,
  POST_POLL_MAX,
  POST_POLL_MIN,
  POST_THREAD_MAX,
  POST_TITLE_MAX,
  type CreatePostRequest,
  type PostView,
  type UpdatePostRequest,
} from '@turnkeel/protocol';
import { XIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Field, FormError } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { newIdempotencyKey, peopleQuery } from '@/lib/cards';
import { namesOf } from '@/lib/holders';
import { formatDateTime } from '@/lib/dates';
import {
  assetsQuery,
  createPost,
  postOfConflict,
  refreshPosts,
  storePost,
  updatePost,
  uploadFile,
} from '@/lib/review';
import { languageName } from '@/lib/review-model';
import {
  clearDraftAt,
  draftOwner,
  loadDraftAt,
  storeDraftAt,
  type DraftOwner,
} from '@/lib/save-rule';
import { messages } from '@/messages';

const m = messages.review;

type Shape = 'one' | 'thread' | 'poll';

/** A post as the form holds it: every field as text the person types. */
interface Values {
  title: string;
  channel: string;
  shape: Shape;
  text: string;
  /** The parts after the first, or the options of a poll. */
  parts: string[];
  scheduledAt: string;
  plannedAt: string;
  plannedNote: string;
  manual: boolean;
  how: string;
  link: string;
  campaign: string;
  assetId: string;
  files: { id: string; name: string }[];
  submit: boolean;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A time as a `datetime-local` value, in the viewer's own time zone. */
export function localInputOf(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` value, read in the viewer's time zone, as the time the server keeps. */
export function isoOfLocalInput(value: string): string | null {
  if (value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function valuesOf(view: PostView | null): Values {
  if (view === null) {
    return {
      title: '',
      channel: '',
      shape: 'one',
      text: '',
      parts: [],
      scheduledAt: '',
      plannedAt: '',
      plannedNote: '',
      manual: false,
      how: '',
      link: '',
      campaign: '',
      assetId: '',
      files: [],
      submit: false,
    };
  }
  const { post } = view;
  return {
    title: post.title ?? '',
    channel: post.channel,
    shape: post.thread ? 'thread' : post.poll ? 'poll' : 'one',
    text: post.text,
    parts: post.thread ?? post.poll ?? [],
    scheduledAt: post.scheduledAt ? localInputOf(post.scheduledAt) : '',
    plannedAt: post.plannedAt ?? '',
    plannedNote: post.plannedNote ?? '',
    manual: post.manual,
    how: post.how ?? '',
    link: post.link ?? '',
    campaign: post.campaign ?? '',
    assetId: post.assetId ?? '',
    files: post.fileIds.map((id) => ({
      id,
      name: view.files.find((file) => file.id === id)?.name ?? id,
    })),
    submit: false,
  };
}

/** What the form's draft is kept for on the device: an edit of one post, or a new post of a project. */
export const postFormTarget = (project: string, view: PostView | null) =>
  view === null ? `post-new.${project.toLowerCase()}` : `post.${view.post.id.toLowerCase()}`;

/** The values kept on the device for the form, with the `rev` they were typed on, or null. */
function keptValues(
  owner: DraftOwner,
  target: string,
  view: PostView | null,
): { values: Values; rev: number } | null {
  const draft = loadDraftAt(owner, target);
  if (draft === null) return null;
  try {
    const values = JSON.parse(draft.text) as Values;
    if (typeof values !== 'object' || typeof values.text !== 'string') return null;
    if (draft.text === JSON.stringify(valuesOf(view))) return null;
    return { values: { ...valuesOf(view), ...values }, rev: draft.rev };
  } catch {
    return null;
  }
}

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

/** The fields of a post as the server takes them, from what the form holds. */
function fieldsOf(values: Values) {
  const parts = values.parts.map((part) => part.trim()).filter((part) => part !== '');
  return {
    title: orNull(values.title),
    channel: values.channel.trim(),
    text: values.text,
    thread: values.shape === 'thread' && parts.length > 0 ? parts : null,
    poll: values.shape === 'poll' ? parts : null,
    fileIds: values.files.map((file) => file.id),
    scheduledAt: isoOfLocalInput(values.scheduledAt),
    plannedAt: orNull(values.plannedAt),
    plannedNote: orNull(values.plannedNote),
    manual: values.manual,
    how: values.manual ? orNull(values.how) : null,
    link: orNull(values.link),
    campaign: orNull(values.campaign ?? ''),
  };
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The PATCH of an edit: only the fields that changed, with the `rev` it was based on.
 * Null when nothing changed.
 */
export function patchOf(view: PostView, values: Values, rev: number): UpdatePostRequest | null {
  const next = fieldsOf(values);
  const before = {
    title: view.post.title,
    channel: view.post.channel,
    text: view.post.text,
    thread: view.post.thread,
    poll: view.post.poll,
    fileIds: view.post.fileIds,
    scheduledAt: view.post.scheduledAt ? new Date(view.post.scheduledAt).toISOString() : null,
    plannedAt: view.post.plannedAt,
    plannedNote: view.post.plannedNote,
    manual: view.post.manual,
    how: view.post.how,
    link: view.post.link,
    campaign: view.post.campaign,
  };
  const patch: Record<string, unknown> = {};
  for (const field of Object.keys(next) as (keyof typeof next)[]) {
    if (!sameValue(before[field], next[field])) patch[field] = next[field];
  }
  if (Object.keys(patch).length === 0) return null;
  return { rev, ...patch };
}

/**
 * New post and Edit: a form dialog with the post's fields. Edit
 * sends the fields that changed with the `rev` it was based on; when someone else changed
 * the post meanwhile, both texts are shown and nothing is overwritten. On
 * an approved post it says first that saving a change to what is sent clears the
 * approval.
 */
export function PostFormDialog({
  open,
  onOpenChange,
  project,
  view,
  channels,
  campaigns = [],
  mayUpload,
  mayReadAssets,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: { key: string };
  /** The post to edit, or null for New post. */
  view: PostView | null;
  channels: readonly string[];
  /** The campaigns the project's posts have, for the suggestions of the field. */
  campaigns?: readonly string[];
  mayUpload: boolean;
  mayReadAssets: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <PostForm
          key={view?.post.id ?? 'new'}
          project={project}
          view={view}
          channels={channels}
          campaigns={campaigns}
          mayUpload={mayUpload}
          mayReadAssets={mayReadAssets}
          onDone={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}

function PostForm({
  project,
  view,
  channels,
  campaigns,
  mayUpload,
  mayReadAssets,
  onDone,
}: {
  project: { key: string };
  view: PostView | null;
  channels: readonly string[];
  campaigns: readonly string[];
  mayUpload: boolean;
  mayReadAssets: boolean;
  onDone: () => void;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  // What was typed is kept on the device, for this person and this tab, until it is saved
  // or discarded, and comes back when the form opens again (the save rule).
  const [owner] = useState(() => draftOwner(me.user.id));
  const target = postFormTarget(project.key, view);
  const [kept] = useState(() => keptValues(owner, target, view));
  const [values, setValues] = useState<Values>(() => kept?.values ?? valuesOf(view));
  const [rev, setRev] = useState(kept?.rev ?? view?.post.rev ?? 0);
  // A kept edit made on an earlier revision of the post shows both texts at once.
  const [theirs, setTheirs] = useState<PostView | null>(() =>
    kept !== null && view !== null && kept.rev !== view.post.rev ? view : null,
  );
  const [restored, setRestored] = useState(kept !== null);
  const base = JSON.stringify(valuesOf(view));
  useEffect(() => {
    const text = JSON.stringify(values);
    if (text === base) clearDraftAt(owner, target);
    else storeDraftAt(owner, target, { text, base, rev });
  }, [values, base, rev, owner, target]);
  const discard = () => {
    clearDraftAt(owner, target);
    setValues(valuesOf(view));
    setRev(view?.post.rev ?? 0);
    setTheirs(null);
    setRestored(false);
  };
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Partial<Record<'channel' | 'text' | 'parts', string>>>(
    {},
  );
  const [key] = useState(newIdempotencyKey);
  const listId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const assets = useQuery({ ...assetsQuery(workspace.slug, project.key), enabled: mayReadAssets });
  const people = useQuery(peopleQuery(workspace.slug, null));
  const names = namesOf(people.data);
  const set = <K extends keyof Values>(field: K, value: Values[K]) =>
    setValues((current) => ({ ...current, [field]: value }));
  const approved =
    view !== null &&
    (view.post.status === 'approved' ||
      (view.post.status === 'failed' && view.post.approvedBy !== null));
  const linked = assets.data?.items.find((item) => item.asset.id === values.assetId);
  const assetFiles = (linked?.variants ?? []).filter(
    (variant) =>
      variant.fileId !== null && !values.files.some((file) => file.id === variant.fileId),
  );

  const check = () => {
    const found: typeof problems = {};
    if (values.channel.trim() === '') found.channel = messages.validation.required;
    if (values.text.trim() === '') found.text = messages.validation.required;
    const parts = values.parts.filter((part) => part.trim() !== '');
    if (values.shape === 'poll' && parts.length < POST_POLL_MIN) {
      found.parts = messages.validation.required;
    }
    setProblems(found);
    return Object.keys(found).length === 0;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || uploading || !check()) return;
    setPending(true);
    setError(null);
    try {
      let saved: PostView;
      if (view === null) {
        const { submit: asks, ...rest } = values;
        const fields = fieldsOf(rest as Values);
        const body: CreatePostRequest = {
          ...fields,
          ...(values.assetId !== '' ? { assetId: values.assetId } : {}),
          ...(asks ? { status: 'needs_ok' as const } : {}),
        };
        saved = await createPost(workspace.slug, project.key, body, key);
        toast(m.created);
      } else {
        const patch = patchOf(view, values, rev);
        if (patch === null) {
          onDone();
          return;
        }
        saved = await updatePost(view.post.id, patch);
        storePost(queryClient, workspace.slug, saved);
        toast(m.saved);
      }
      clearDraftAt(owner, target);
      refreshPosts(queryClient, workspace.slug);
      onDone();
    } catch (failure) {
      const current = postOfConflict(failure);
      if (current !== null) {
        setTheirs(current);
        storePost(queryClient, workspace.slug, current);
      } else {
        setError(errorMessage(failure));
      }
    } finally {
      setPending(false);
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of [...files].slice(0, POST_FILES_MAX - values.files.length)) {
        const id = await uploadFile(workspace.slug, project.key, file, 'post_media');
        setValues((current) => ({
          ...current,
          files: [...current.files, { id, name: file.name }],
        }));
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const partLabel =
    values.shape === 'poll' ? m.optionLabel : (index: number) => m.partLabel(index + 1);
  return (
    <DialogContent className="sm:max-w-[min(40rem,calc(100%-2rem))] sm:max-h-[calc(100dvh-2rem)] sm:overflow-y-auto">
      <DialogHeader>
        <DialogTitle>
          {view === null ? m.newTitle : m.editTitle(view.post.title ?? view.post.channel)}
        </DialogTitle>
      </DialogHeader>
      <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
        {approved ? (
          <p className="text-meta text-state-changes" data-edit-clears>
            {m.editClears}
          </p>
        ) : null}
        {restored ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta" data-kept-draft>
            <p className="text-foreground-soft">{m.keptDraft}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:h-11"
              onClick={discard}
            >
              {m.discardDraft}
            </Button>
          </div>
        ) : null}
        {theirs ? (
          <section
            aria-label={m.conflict}
            className="grid gap-2 rounded-xl border border-border-strong px-4 py-3"
          >
            <p>{m.conflict}</p>
            <p className="text-meta text-muted-foreground">
              {m.theirs(
                theirs.post.updatedBy.kind === 'system'
                  ? messages.holder.system
                  : theirs.post.updatedBy.kind === 'agent'
                    ? (names.agent(theirs.post.updatedBy.id) ?? messages.holder.anAgent)
                    : (names.person(theirs.post.updatedBy.id) ?? messages.holder.someone),
                formatDateTime(theirs.post.updatedAt),
              )}
            </p>
            <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
              {theirs.post.text}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setRev(theirs.post.rev);
                  setTheirs(null);
                }}
              >
                {m.keepMine}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setValues(valuesOf(theirs));
                  setRev(theirs.post.rev);
                  setTheirs(null);
                }}
              >
                {m.useTheirs}
              </Button>
            </div>
          </section>
        ) : null}
        <Field label={m.fieldTitle} hint={m.fieldTitleHint} optional>
          {(control) => (
            <Input
              {...control}
              value={values.title}
              maxLength={POST_TITLE_MAX}
              onChange={(event) => set('title', event.target.value)}
            />
          )}
        </Field>
        <Field label={m.channel} hint={m.channelHint} error={problems.channel}>
          {(control) => (
            <>
              <Input
                {...control}
                list={listId}
                value={values.channel}
                maxLength={POST_CHANNEL_MAX}
                onChange={(event) => set('channel', event.target.value)}
              />
              <datalist id={listId}>
                {channels.map((channel) => (
                  <option key={channel} value={channel} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-body font-medium">{m.shape}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {(
              [
                ['one', m.shapeOne],
                ['thread', m.shapeThread],
                ['poll', m.shapePoll],
              ] as const
            ).map(([shape, label]) => (
              <label
                key={shape}
                data-touch
                className="flex min-h-8 items-center gap-2 max-sm:min-h-11"
              >
                <input
                  type="radio"
                  name="shape"
                  value={shape}
                  checked={values.shape === shape}
                  onChange={() =>
                    setValues((current) => ({
                      ...current,
                      shape,
                      parts:
                        shape === 'poll' && current.parts.length < POST_POLL_MIN
                          ? [
                              ...current.parts,
                              ...Array<string>(POST_POLL_MIN - current.parts.length).fill(''),
                            ]
                          : shape === 'one'
                            ? []
                            : current.parts,
                    }))
                  }
                  className="size-4 accent-primary"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <Field
          label={
            values.shape === 'poll'
              ? m.question
              : values.shape === 'thread'
                ? m.partLabel(1)
                : m.text
          }
          error={problems.text}
        >
          {(control) => (
            <Textarea
              {...control}
              value={values.text}
              rows={4}
              onChange={(event) => set('text', event.target.value)}
              className="field-sizing-content max-h-[calc(12*1.3125rem+1.25rem)] min-h-[calc(4*1.3125rem+1.25rem)]"
            />
          )}
        </Field>
        {values.shape !== 'one' ? (
          <div className="grid gap-3">
            {values.parts.map((part, index) => {
              const label = values.shape === 'poll' ? partLabel(index + 1) : m.partLabel(index + 2);
              const removeLabel =
                values.shape === 'poll' ? m.removeOption(index + 1) : m.removePart(index + 2);
              return (
                <div key={index} className="flex items-end gap-2">
                  <Field
                    label={label}
                    className="min-w-0 flex-1"
                    error={index === 0 ? problems.parts : undefined}
                  >
                    {(control) =>
                      values.shape === 'poll' ? (
                        <Input
                          {...control}
                          value={part}
                          maxLength={100}
                          onChange={(event) =>
                            set(
                              'parts',
                              values.parts.map((one, at) =>
                                at === index ? event.target.value : one,
                              ),
                            )
                          }
                        />
                      ) : (
                        <Textarea
                          {...control}
                          value={part}
                          rows={2}
                          onChange={(event) =>
                            set(
                              'parts',
                              values.parts.map((one, at) =>
                                at === index ? event.target.value : one,
                              ),
                            )
                          }
                          className="field-sizing-content min-h-[calc(2*1.3125rem+1.25rem)]"
                        />
                      )
                    }
                  </Field>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={removeLabel}
                    title={removeLabel}
                    className="max-sm:size-11"
                    onClick={() =>
                      set(
                        'parts',
                        values.parts.filter((_, at) => at !== index),
                      )
                    }
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </div>
              );
            })}
            {(
              values.shape === 'thread'
                ? values.parts.length < POST_THREAD_MAX
                : values.parts.length < POST_POLL_MAX
            ) ? (
              <Button
                type="button"
                variant="outline"
                className="w-fit max-sm:h-11"
                onClick={() => set('parts', [...values.parts, ''])}
              >
                {values.shape === 'poll' ? m.addOption : m.addPart}
              </Button>
            ) : null}
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={m.scheduledAt} hint={m.scheduledHint} optional>
            {(control) => (
              <Input
                {...control}
                type="datetime-local"
                value={values.scheduledAt}
                onChange={(event) => set('scheduledAt', event.target.value)}
              />
            )}
          </Field>
          <Field label={m.plannedAt} hint={m.plannedHint} optional>
            {(control) => (
              <Input
                {...control}
                type="date"
                value={values.plannedAt}
                onChange={(event) => set('plannedAt', event.target.value)}
              />
            )}
          </Field>
        </div>
        <Field label={m.plannedNote} hint={m.plannedNoteHint} optional>
          {(control) => (
            <Input
              {...control}
              value={values.plannedNote}
              maxLength={POST_PLANNED_NOTE_MAX}
              onChange={(event) => set('plannedNote', event.target.value)}
            />
          )}
        </Field>
        <label data-touch className="flex items-start gap-2.5">
          <Checkbox
            checked={values.manual}
            onCheckedChange={(checked) => set('manual', checked === true)}
            className="mt-0.5"
          />
          <span className="grid gap-0.5">
            <span className="font-medium">{m.manual}</span>
            <span className="text-meta text-muted-foreground">{m.manualHint}</span>
          </span>
        </label>
        {values.manual ? (
          <Field label={m.how} hint={m.howHint} optional>
            {(control) => (
              <Textarea
                {...control}
                value={values.how}
                rows={2}
                onChange={(event) => set('how', event.target.value)}
                className="field-sizing-content min-h-[calc(2*1.3125rem+1.25rem)]"
              />
            )}
          </Field>
        ) : null}
        <Field label={m.link} hint={m.linkHint} optional>
          {(control) => (
            <Input
              {...control}
              type="url"
              value={values.link}
              onChange={(event) => set('link', event.target.value)}
            />
          )}
        </Field>
        <Field label={m.campaign} hint={m.campaignHint} optional>
          {(control) => (
            <>
              <Input
                {...control}
                list={`${listId}-campaigns`}
                value={values.campaign ?? ''}
                maxLength={POST_CAMPAIGN_MAX}
                onChange={(event) => set('campaign', event.target.value)}
                data-post-campaign
              />
              <datalist id={`${listId}-campaigns`}>
                {campaigns.map((campaign) => (
                  <option key={campaign} value={campaign} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        {mayReadAssets && view === null ? (
          <Field label={m.asset} optional>
            {(control) => (
              <NativeSelect
                {...control}
                value={values.assetId}
                onChange={(event) => set('assetId', event.target.value)}
              >
                <NativeSelectOption value="">{m.noAsset}</NativeSelectOption>
                {(assets.data?.items ?? []).map((item) => (
                  <NativeSelectOption key={item.asset.id} value={item.asset.id}>
                    {item.asset.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </Field>
        ) : null}
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-body font-medium">{m.media}</legend>
          {values.files.length > 0 ? (
            <ul className="grid gap-1">
              {values.files.map((file) => (
                <li key={file.id} className="flex min-h-8 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={file.name}>
                    {file.name}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={m.removeFile(file.name)}
                    title={m.removeFile(file.name)}
                    className="max-sm:size-11"
                    onClick={() =>
                      set(
                        'files',
                        values.files.filter((one) => one.id !== file.id),
                      )
                    }
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {assetFiles.map((variant) => (
              <Button
                key={variant.id}
                type="button"
                variant="outline"
                className="max-sm:h-11"
                onClick={() =>
                  set('files', [
                    ...values.files,
                    {
                      id: variant.fileId ?? '',
                      name: `${linked?.asset.title ?? ''} (${variant.locale})`,
                    },
                  ])
                }
              >
                {m.useAssetFile(languageName(variant.locale))}
              </Button>
            ))}
            {mayUpload && values.files.length < POST_FILES_MAX ? (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(event) => void upload(event.target.files)}
                />
                <Button
                  type="button"
                  variant="outline"
                  pending={uploading}
                  className="max-sm:h-11"
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? m.uploading : m.addFile}
                </Button>
              </>
            ) : null}
          </div>
        </fieldset>
        {view === null ? (
          <label data-touch className="flex items-start gap-2.5">
            <Checkbox
              checked={values.submit}
              onCheckedChange={(checked) => set('submit', checked === true)}
              className="mt-0.5"
            />
            <span className="grid gap-0.5">
              <span className="font-medium">{m.submitNow}</span>
              <span className="text-meta text-muted-foreground">{m.submitNowHint}</span>
            </span>
          </label>
        ) : null}
        <FormError message={error} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onDone}>
            {messages.common.cancel}
          </Button>
          <Button type="submit" pending={pending || uploading}>
            {view === null ? m.create : m.save}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
