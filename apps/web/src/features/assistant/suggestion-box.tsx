import { Link } from '@tanstack/react-router';
import type { LegendEntry } from '@turnkeel/protocol';
import { CircleXIcon, LoaderCircleIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  discardSuggestion,
  holdsWebAddress,
  stopDraft,
  textOf,
  updateSuggestion,
  suggestionClock,
  useSuggestion,
  type Suggestion,
} from '@/lib/assistant';
import type { Names } from '@/lib/holders';
import { ApiError } from '@/lib/api';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

/**
 * What the assistant returned for one press. The text is
 * drawn as plain text: no Markdown, no link and no picture. It is kept in the tab
 * under its key until it is accepted or discarded.
 */
export function SuggestionBox({
  suggestionKey,
  names,
  accept,
  onAskAgain,
  manage,
  ws,
  returnFocus,
  lang,
  source,
  warning,
  titled = false,
}: {
  suggestionKey: string;
  /** The names the viewer may read, for the key to the letters. */
  names: Names;
  /** The feature's Accept: its label and its write, which names the call. */
  accept: { label: string; run: (text: string, callId: string) => Promise<void> } | null;
  /** Ask again and Try again; null where the feature no longer fits the subject. */
  onAskAgain: (() => void) | null;
  /** The viewer may open the settings page, which the "not set up" sentence then links to. */
  manage: boolean;
  ws: string;
  /** Gives focus back to the control that asked, which is drawn again. */
  returnFocus: () => void;
  /** The language the suggestion is written in, as the `lang` of its text (Draft in <language>). */
  lang?: string | undefined;
  /**
   * Beside the source: the text the draft was made from, under the name of
   * its language, drawn on the left of the draft from 560 px of the box and above it below.
   * `draftLabel` heads the draft then.
   */
  source?:
    { label: string; text: string; lang?: string | undefined; draftLabel: string } | undefined;
  /** A line above the buttons in the Needs changes colour, such as what Accept clears. */
  warning?: string | undefined;
  /** Draft a card: the first line is the title, drawn at 600, and the rest the body. */
  titled?: boolean;
}) {
  const suggestion = useSuggestion(suggestionKey);
  const labelId = useId();
  const labelRef = useRef<HTMLHeadingElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const [editFocus, setEditFocus] = useState(0);
  const phase = suggestion?.phase ?? null;
  const announcement = useAnnouncement(suggestion);

  // A control or Ask again was pressed: the label takes focus.
  const focusRequested = suggestion?.focusRequested === true;
  useEffect(() => {
    if (!focusRequested) return;
    labelRef.current?.focus();
    updateSuggestion(suggestionKey, { focusRequested: false });
  }, [focusRequested, suggestionKey]);
  // Edit puts focus in the text area.
  useEffect(() => {
    if (editFocus > 0) editRef.current?.focus();
  }, [editFocus]);

  if (!suggestion || phase === null) return null;
  const { start, failure } = suggestion;
  const text = textOf(suggestion);
  const busy = phase === 'asking' || phase === 'writing';

  /** Closes the box, and gives focus back to the control that asked. */
  const close = () => {
    discardSuggestion(suggestionKey);
    returnFocus();
  };
  const stop = () => {
    // Stop with no text closes the box; with text, the box stays with what arrived.
    if (suggestion.text === '') returnFocus();
    stopDraft(suggestionKey);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(messages.assistant.copied);
    } catch {
      toastFailure(messages.assistant.copyFailed);
    }
  };

  const doAccept = async () => {
    if (!accept || !start || suggestion.accepting) return;
    updateSuggestion(suggestionKey, { accepting: true, acceptError: null });
    try {
      await accept.run(text, start.callId);
      discardSuggestion(suggestionKey);
    } catch (error) {
      updateSuggestion(suggestionKey, {
        accepting: false,
        // A 400 is a request that did not fit: the copy rules' sentence, never the
        // words of a schema. Any other refusal carries a sentence written for people.
        acceptError:
          error instanceof ApiError
            ? error.status === 400
              ? messages.assistant.acceptNotSaved
              : error.message
            : messages.errors.unexpected,
      });
    }
  };

  const legend = (entry: LegendEntry) => {
    const name =
      entry.ref.kind === 'user'
        ? names.person(entry.ref.id)
        : entry.ref.kind === 'agent'
          ? names.agent(entry.ref.id)
          : names.party(entry.ref.id);
    return messages.assistant.legend(entry.as, name ?? messages.assistant.someone);
  };

  return (
    <section
      aria-labelledby={labelId}
      data-suggestion
      className="grid gap-3 rounded-lg border border-border-strong bg-background p-4"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 id={labelId} ref={labelRef} tabIndex={-1} className="section-label">
          {messages.assistant.suggestion}
        </h3>
        <span className="text-meta text-muted-foreground">
          {messages.assistant.fromTheAssistant}
        </span>
        {start ? (
          <span className="font-mono text-[12px] text-muted-foreground">{start.model}</span>
        ) : null}
      </div>

      {/* The one live line of the box: it speaks when the call ends, and not while the
          text arrives, which would be noise. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {phase === 'failed' && failure ? (
        <p className="flex items-start gap-1.5 text-state-failed">
          <CircleXIcon className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {failure.kind === 'notSetUp' && manage ? (
              <Link to="/w/$ws/settings/assistant" params={{ ws }} className="link">
                {failure.message}
              </Link>
            ) : (
              failure.message
            )}
          </span>
        </p>
      ) : (
        <BesideSource source={source}>
          {suggestion.editing ? (
            <Textarea
              ref={editRef}
              aria-label={messages.assistant.suggestion}
              lang={lang}
              className="max-h-[18rem] min-h-[4.5rem] max-w-[64ch] text-reading"
              value={text}
              onChange={(event) => updateSuggestion(suggestionKey, { edited: event.target.value })}
            />
          ) : (
            <div aria-busy={busy}>
              {phase === 'asking' ? (
                <p className="flex items-center gap-2 text-muted-foreground">
                  <LoaderCircleIcon
                    className="size-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  {messages.assistant.asking}
                </p>
              ) : (
                // Plain text, line breaks kept: no Markdown, no link, no picture.
                <p
                  lang={lang}
                  className="max-w-[64ch] text-reading break-words whitespace-pre-wrap"
                  data-suggestion-text
                >
                  {titled ? <TitledText text={text} /> : text}
                </p>
              )}
            </div>
          )}
        </BesideSource>
      )}

      {phase !== 'failed' && phase !== 'asking' && start ? (
        <div className="grid gap-1 text-meta text-muted-foreground">
          <p>
            {messages.assistant.checkIt}{' '}
            {start.hostKind === 'this_machine' ? (
              messages.assistant.madeHere
            ) : (
              <>
                {messages.assistant.sentToHost}
                <span className="font-mono">{start.host}</span>.
              </>
            )}
            {start.inputCut ? ` ${messages.assistant.inputCut}` : ''}
          </p>
          {start.legend.length > 0 ? <p>{start.legend.map(legend).join(' ')}</p> : null}
        </div>
      ) : null}

      {phase !== 'failed' && holdsWebAddress(text) ? (
        <p className="flex items-start gap-1.5 text-state-changes">
          <TriangleAlertIcon className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          {messages.assistant.webAddress}
        </p>
      ) : null}

      {phase === 'ready' && suggestion.incomplete ? (
        <p className="flex items-start gap-1.5 text-state-changes">
          <TriangleAlertIcon className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          {incompleteLine(suggestion.incomplete)}
        </p>
      ) : null}

      {warning && phase !== 'failed' && accept ? (
        <p className="flex items-start gap-1.5 text-state-changes" data-accept-warning>
          <TriangleAlertIcon className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          {warning}
        </p>
      ) : null}

      {suggestion.acceptError ? (
        <p role="alert" className="flex items-start gap-1.5 text-state-failed">
          <CircleXIcon className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
          {suggestion.acceptError}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2 max-sm:[&>button]:h-11">
        {busy ? (
          <Button variant="outline" size="sm" onClick={stop}>
            {messages.assistant.stop}
          </Button>
        ) : phase === 'failed' ? (
          <>
            {onAskAgain && failure && failure.kind !== 'overCap' && failure.kind !== 'notSetUp' ? (
              <Button variant="outline" size="sm" onClick={onAskAgain}>
                {messages.assistant.tryAgain}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={close}>
              {messages.assistant.discard}
            </Button>
          </>
        ) : (
          <>
            {accept ? (
              <Button
                variant="outline"
                size="sm"
                disabled={text.trim() === ''}
                aria-busy={suggestion.accepting}
                onClick={() => void doAccept()}
              >
                {suggestion.accepting ? (
                  <LoaderCircleIcon
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {accept.label}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                updateSuggestion(suggestionKey, {
                  editing: !suggestion.editing,
                  edited: suggestion.edited ?? suggestion.text,
                });
                if (!suggestion.editing) setEditFocus((count) => count + 1);
              }}
            >
              {suggestion.editing ? messages.assistant.doneEditing : messages.assistant.edit}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void copy()}>
              {messages.assistant.copy}
            </Button>
            {onAskAgain ? (
              <Button variant="outline" size="sm" onClick={onAskAgain}>
                {messages.assistant.askAgain}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={close}>
              {messages.assistant.discard}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The source and the draft side by side: equal columns
 * 20 px apart when the box is 560 px or wider, the source above the draft below that.
 * Without a source the draft alone.
 */
function BesideSource({
  source,
  children,
}: {
  source:
    { label: string; text: string; lang?: string | undefined; draftLabel: string } | undefined;
  children: ReactNode;
}) {
  if (!source) return <>{children}</>;
  return (
    <div className="@container">
      <div className="grid gap-4 @min-[560px]:grid-cols-2 @min-[560px]:gap-5">
        <div className="grid content-start gap-1">
          <h4 className="section-label">{source.label}</h4>
          <p
            lang={source.lang}
            className="max-w-[64ch] text-reading break-words whitespace-pre-wrap text-foreground-soft"
          >
            {source.text}
          </p>
        </div>
        <div className="grid content-start gap-1">
          <h4 className="section-label">{source.draftLabel}</h4>
          {children}
        </div>
      </div>
    </div>
  );
}

function incompleteLine(incomplete: NonNullable<Suggestion['incomplete']>): string {
  switch (incomplete) {
    case 'stopped':
      return messages.assistant.stopped;
    case 'cut':
      return messages.assistant.cut;
    case 'fit':
      return messages.assistant.cutToFit;
    case 'timed_out':
      return messages.assistant.timedOutPartial;
  }
}

/**
 * What the box's status line says: "Suggestion ready", the line of the Incomplete state
 * or the fixed sentence of a failure, once the call ends while the box is drawn. A box
 * drawn again for a call that ended earlier says nothing.
 */
function useAnnouncement(suggestion: Suggestion | null): string {
  const [drawnAt] = useState(suggestionClock);
  if (!suggestion || suggestion.endedAt === null || suggestion.endedAt <= drawnAt) return '';
  if (suggestion.phase === 'failed') return suggestion.failure?.message ?? '';
  return suggestion.incomplete === null
    ? messages.assistant.ready
    : incompleteLine(suggestion.incomplete);
}
