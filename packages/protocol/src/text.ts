import { z } from 'zod';

/*
 * Text fields of builds, gates, assets, decisions and sessions.
 * They hold the same characters as a card's: a one-line text
 * refuses control characters, direction controls and line separators, and a longer text
 * refuses every control character but tabs and line breaks. Such a refusal is 422.
 */

const controlCharacters = /\p{Cc}/u;
/* eslint-disable-next-line no-control-regex -- the control characters are what it finds */
const controlButLineBreaks = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const directionAndSeparators = /[\u202A-\u202E\u2066-\u2069\u2028\u2029]/;

/** The `params` of an issue the server answers with 422 (`unprocessableIssue` in card.ts). */
const refused = (message: string) => ({ message, params: { unprocessable: true } });

/** One line of text, trimmed, 1 to `max` characters. */
export function oneLineText(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !controlCharacters.test(value),
      refused('Use one line without control characters.'),
    )
    .refine(
      (value) => !directionAndSeparators.test(value),
      refused('Use one line without direction controls or line separators.'),
    );
}

/** A longer text, Markdown or a note: tabs and line breaks are allowed. 0 to `max` characters. */
export function longText(max: number) {
  return z
    .string()
    .max(max)
    .refine(
      (value) => !controlButLineBreaks.test(value),
      refused('Use text without control characters other than line breaks and tabs.'),
    );
}

/** A longer text that must say something: trimmed and at least one character. */
export function filledText(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !controlButLineBreaks.test(value),
      refused('Use text without control characters other than line breaks and tabs.'),
    )
    .refine(
      (value) => !directionAndSeparators.test(value),
      refused('Use text without direction controls or line separators.'),
    );
}

/**
 * The key of a build, a feature, a step, a gate, an asset or an asset group: letters,
 * digits, hyphens, underscores and dots, 1 to 80 characters, starting with a letter or a
 * digit. Keys are compared without regard to case.
 */
export const itemKeySchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Use letters, digits, dots, hyphens and underscores.');

export type ItemKey = z.infer<typeof itemKeySchema>;

/**
 * The commit a sync was made from, as git names it: 4 to 64 hex digits, a short or a full
 * SHA-1 or SHA-256, kept in lower case. Any other text is refused with 422,
 * so no text of a sync's caller reaches a reader as the commit.
 */
export const commitSchema = z
  .string()
  .refine(
    (value) => /^[0-9a-fA-F]{4,64}$/.test(value),
    refused('Send the commit as git names it: 4 to 64 hex digits.'),
  )
  .transform((value) => value.toLowerCase());

/** An `http` or `https` address. */
export const httpUrlSchema = z.url({ protocol: /^https?$/ }).max(2000);

/** A SHA-256 written as 64 lower-case hex digits. */
export const sha256Schema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, 'Use the SHA-256 as 64 hex digits.')
  .transform((value) => value.toLowerCase());
