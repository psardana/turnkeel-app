import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssistantFeature } from '@turnkeel/protocol';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useSession } from '@/features/session/session';
import { askForDraft, assistantStateQuery, suggestionKey } from '@/lib/assistant';
import { keys } from '@/lib/queries';

/*
 * Draft in <language>: on a locale of a text asset, and on a post. A
 * control is drawn only when the assistant is available, the feature is built and the
 * viewer may use it on the item; the server decides again on every call.
 */

/** Whether the assistant is available here for a feature the viewer may use. */
export function useFeatureAvailable(ws: string, feature: AssistantFeature, allowed: boolean) {
  const state = useQuery({ ...assistantStateQuery(ws), enabled: allowed });
  return allowed && state.data?.available === true && (state.data.features ?? []).includes(feature);
}

/** The key of one locale's draft of an asset: one box per control. */
export function assetDraftKey(userId: string, ws: string, assetId: string, locale: string) {
  return suggestionKey(userId, ws, 'translate_asset', `${assetId}|${locale.toLowerCase()}`);
}

/** The key of a post's draft: one Draft in… control, one box. */
export function postDraftKey(userId: string, ws: string, postId: string) {
  return suggestionKey(userId, ws, 'translate_post', postId);
}

/** Asks for a draft, and reads the assistant's state again after a 409. */
export function useAskDraft(ws: string) {
  const queryClient = useQueryClient();
  return useCallback(
    (
      key: string,
      request:
        | { feature: 'translate_asset'; subject: { type: 'asset'; id: string }; locale: string }
        | { feature: 'translate_post'; subject: { type: 'post'; id: string }; locale: string },
    ) =>
      askForDraft(
        key,
        ws,
        request,
        () => void queryClient.invalidateQueries({ queryKey: keys.assistant(ws) }),
      ),
    [ws, queryClient],
  );
}

// The locale a post's draft was asked in, kept in the tab with the suggestion, so the box
// can name the language when it is drawn again.
const postLocales = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

export function setPostDraftLocale(key: string, locale: string): void {
  postLocales.set(key, locale);
  version += 1;
  for (const listener of listeners) listener();
}

export function usePostDraftLocale(key: string): string | null {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return postLocales.get(key) ?? null;
}

/**
 * Focus for a control that is drawn again after its box closed: the ref is
 * given to the control; `returnFocus` asks for the focus on its next draw.
 */
export function useReturningFocus() {
  const pending = useRef(false);
  const attach = useCallback((element: HTMLElement | null) => {
    if (element && pending.current) {
      pending.current = false;
      element.focus();
    }
  }, []);
  const returnFocus = useCallback(() => {
    pending.current = true;
  }, []);
  return { attach, returnFocus };
}

/** The signed-in person's id. */
export function useViewerId(): string {
  return useSession().me.user.id;
}
