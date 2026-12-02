import { useQueryClient } from '@tanstack/react-query';
import { STATUS_TEXT_MAX } from '@turnkeel/protocol';
import { CircleXIcon, TriangleAlertIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { addStatusLine, newIdempotencyKey } from '@/lib/cards';
import { keys } from '@/lib/queries';
import {
  classifyFailure,
  clearStatusDraft,
  draftOwner,
  loadStatusDraft,
  retryDelay,
  storeStatusDraft,
  type DraftOwner,
} from '@/lib/save-rule';
import { messages } from '@/messages';

type BoxState =
  | { kind: 'idle' }
  /** A line that was on its way when an earlier page went: shown, and sent only on a press. */
  | { kind: 'pending' }
  | { kind: 'sending' }
  | { kind: 'retrying' }
  /** Signed out (401): the line waits on the device and is tried again. */
  | { kind: 'paused' }
  | { kind: 'refused'; message: string };

/**
 * "Add a status line". The draft is kept on the
 * device, for the person signed in and this tab, until the line is added. Add line
 * sends it with one `Idempotency-Key`, which is kept with the draft, so a retry, after a
 * lost answer or a reload, never adds the line twice. While it cannot reach the server
 * it keeps trying, and says so. A line left on its way by an earlier page is shown with
 * Add line and Discard, and is not sent until the person presses one.
 *
 * Each card gets a box of its own: a draft, a key and a retry of one card never reach
 * another.
 */
export function StatusBox({ cardId, textId }: { cardId: string; textId?: string }) {
  const { me } = useSession();
  return (
    <CardStatusBox
      key={`${me.user.id}|${cardId}`}
      cardId={cardId}
      userId={me.user.id}
      textId={textId}
    />
  );
}

function CardStatusBox({
  cardId,
  userId,
  textId,
}: {
  cardId: string;
  userId: string;
  /** The text area's id, which another control can give focus to. */
  textId: string | undefined;
}) {
  const { slug } = useWorkspace();
  const queryClient = useQueryClient();
  const [owner] = useState<DraftOwner>(() => draftOwner(userId));
  const [draft, setDraft] = useState(
    () => loadStatusDraft(owner, cardId) ?? { text: '', key: null },
  );
  const [state, setState] = useState<BoxState>(() => {
    const kept = loadStatusDraft(owner, cardId);
    return kept?.key && kept.text.trim() !== '' ? { kind: 'pending' } : { kind: 'idle' };
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempts = useRef(0);
  const sending = useRef(false);
  // Once the box is gone it starts nothing and tells nobody.
  const gone = useRef(false);
  const sendRef = useRef<(text: string, key: string) => Promise<void>>(() => Promise.resolve());

  const send = useCallback(
    async (text: string, key: string) => {
      if (sending.current || gone.current) return;
      sending.current = true;
      if (timer.current !== null) clearTimeout(timer.current);
      setState((previous) =>
        previous.kind === 'retrying' || previous.kind === 'paused' ? previous : { kind: 'sending' },
      );
      try {
        const answer = await addStatusLine(cardId, text, key);
        attempts.current = 0;
        // The draft is forgotten only when it is still the line this key added.
        clearStatusDraft(owner, cardId, key);
        queryClient.setQueryData(keys.card(slug, cardId), answer);
        void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
        void queryClient.invalidateQueries({ queryKey: keys.turn(slug) });
        if (gone.current) return;
        setDraft({ text: '', key: null });
        setState({ kind: 'idle' });
      } catch (error) {
        if (gone.current) return;
        const failure = classifyFailure(error);
        if (failure === 'refused') {
          setState({ kind: 'refused', message: errorMessage(error) });
          // The text stays in the box; the next press is a new request.
          const kept = { text, key: null };
          storeStatusDraft(owner, cardId, kept);
          setDraft(kept);
        } else {
          attempts.current += 1;
          setState({ kind: failure === 'paused' ? 'paused' : 'retrying' });
          timer.current = setTimeout(
            () => void sendRef.current(text, key),
            retryDelay(attempts.current),
          );
        }
      } finally {
        sending.current = false;
      }
    },
    [cardId, owner, queryClient, slug],
  );

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const add = () => {
    const text = draft.text.trim();
    if (text === '' || sending.current) return;
    // A line left on its way keeps its key, so it is added once whatever happened to it.
    const key = draft.key ?? newIdempotencyKey();
    const next = { text: draft.text, key };
    storeStatusDraft(owner, cardId, next);
    setDraft(next);
    void send(text, key);
  };

  const discard = () => {
    clearStatusDraft(owner, cardId);
    setDraft({ text: '', key: null });
    setState({ kind: 'idle' });
  };

  const busy = state.kind === 'sending' || state.kind === 'retrying' || state.kind === 'paused';
  return (
    <div className="grid gap-2">
      <Textarea
        id={textId}
        aria-label={messages.card.addStatus}
        rows={2}
        className="min-h-0"
        value={draft.text}
        maxLength={STATUS_TEXT_MAX}
        readOnly={busy}
        onChange={(event) => {
          // A changed text is a new request, with a key of its own.
          const next = { text: event.target.value, key: null };
          storeStatusDraft(owner, cardId, next);
          setDraft(next);
          if (state.kind === 'refused' || state.kind === 'pending') setState({ kind: 'idle' });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            add();
          }
        }}
      />
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="outline" onClick={add} pending={busy}>
          {messages.card.addLine}
        </Button>
        {state.kind === 'pending' ? (
          <Button variant="outline" onClick={discard}>
            {messages.card.discardLine}
          </Button>
        ) : null}
        <p role="status" aria-live="polite" className="min-h-5 flex-1 text-meta">
          {state.kind === 'pending' ? (
            <span className="inline-flex items-start gap-1.5 text-state-changes">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {messages.card.pendingLine}
            </span>
          ) : state.kind === 'retrying' || state.kind === 'paused' ? (
            <span className="inline-flex items-start gap-1.5 text-state-changes">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {state.kind === 'paused' ? messages.card.signInToSave : messages.card.notSaved}
            </span>
          ) : state.kind === 'refused' ? (
            <span className="inline-flex items-start gap-1.5 text-state-failed">
              <CircleXIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {messages.card.refusedSave(state.message)}
            </span>
          ) : null}
        </p>
      </div>
    </div>
  );
}
