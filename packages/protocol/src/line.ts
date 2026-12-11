import { z } from 'zod';

/*
 * One line of text, and the texts a request may not hold. Shared by cards and
 * the objects of planning (3.11), whose names and items refuse what a card's title refuses.
 */

export const controlCharacters = /\p{Cc}/u;
/* eslint-disable-next-line no-control-regex -- the control characters are what it finds */
export const controlButLineBreaks = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
/**
 * The characters that change the direction of the text after them (U+202A to U+202E,
 * U+2066 to U+2069) and the line and paragraph separators (U+2028, U+2029). In a name or
 * a line they can make text read as something else than what it holds, or break a line
 * where none is shown.
 */
export const directionAndSeparators = /[\u202A-\u202E\u2066-\u2069\u2028\u2029]/;
/**
 * The characters that are not drawn: every format character (Unicode category Cf, the
 * zero-width space, U+FEFF and the soft hyphen among them) and the whole tag block,
 * U+E0000 to U+E007F. A status line refuses them, as an answer of the assistant loses them,
 * so a line cannot hide a part of itself. The zero-width non-joiner and joiner
 * (U+200C, U+200D) are the exception: people need them to write Persian, Hindi and other
 * scripts and emoji such as 👩‍💻, so a status line a person types keeps them. An
 * assistant's answer still loses them.
 */
export const invisibleCharacters = /(?![\u200C\u200D])[\p{Cf}\u{E0000}-\u{E007F}]/u;

/**
 * A text that is well formed JSON but holds characters it may not: the server answers
 * 422, not 400, because the request has the right shape and cannot be applied
 * (`unprocessableIssue`).
 */
export const refusedText = (message: string) => ({ message, params: { unprocessable: true } });

/** True for an issue of a refused text, which the server answers with 422. */
export function unprocessableIssue(issue: { code: string; params?: unknown }): boolean {
  return (
    issue.code === 'custom' &&
    typeof issue.params === 'object' &&
    issue.params !== null &&
    (issue.params as { unprocessable?: unknown }).unprocessable === true
  );
}

/** One line of text without control characters, direction controls or separators, trimmed. */
export const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !controlCharacters.test(value),
      refusedText('Use one line without control characters.'),
    )
    .refine(
      (value) => !directionAndSeparators.test(value),
      refusedText('Use one line without direction controls or line separators.'),
    );
