import { characterCount } from '@turnkeel/core';
import { messages } from '@/messages';

/**
 * A listing row's character count against its limit: "34 / 30",
 * and over the limit "4 over", drawn in the Failed colour. Characters are counted as the
 * server counts them when it reports a value over its limit (`characterCount`).
 */
export function rowCount(
  value: string,
  limit: number | null,
): { text: string; over: string | null; label: string } {
  const count = characterCount(value);
  if (limit === null) {
    const text = messages.launch.countOnly(count);
    return { text, over: null, label: text };
  }
  return {
    text: messages.launch.count(count, limit),
    over: count > limit ? messages.launch.over(count - limit) : null,
    label: messages.launch.countLabel(count, limit),
  };
}
