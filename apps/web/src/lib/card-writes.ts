/*
 * The writes to each card that have started on this page. A write shows at once and is
 * rolled back with a message if the server refuses it. A failed
 * write puts back what it showed only when it is still the newest write to that card:
 * a later one has shown something newer, which the earlier snapshot would undo.
 */

const started = new Map<string, number>();

/**
 * Notes that a write to the card starts, and returns whether it is still the newest
 * write to that card when asked later.
 */
export function beginCardWrite(slug: string, cardId: string): () => boolean {
  const key = `${slug}|${cardId.toLowerCase()}`;
  const mine = (started.get(key) ?? 0) + 1;
  started.set(key, mine);
  return () => started.get(key) === mine;
}
