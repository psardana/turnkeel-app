import { draftSourceOf } from '@turnkeel/core';
import type { FrameInput } from './frame.js';

/*
 * What the two Draft in <language> features send (their rows): for an asset,
 * its title and note, the text of the source variant and the tags of the two locales;
 * for a post, its text and the tag of the locale asked for. Nothing else: no name, no
 * file, no other locale and no other item. The page sends the asset as it stands
 * with the one variant added or changed when it accepts.
 */

/** The text of Draft in <language> on a text asset. */
export function translateAssetInput(input: {
  key: string;
  title: string;
  note: string | null;
  sourceLocale: string;
  targetLocale: string;
  sourceText: string;
}): FrameInput {
  return {
    head: [
      `[asset ${input.key}]`,
      `Title: ${input.title}`,
      input.note === null || input.note.trim() === '' ? 'Note: (none)' : `Note:\n${input.note}`,
      `Source language: ${input.sourceLocale}`,
      `Write it in: ${input.targetLocale}`,
      '',
      'Source text:',
      input.sourceText,
    ].join('\n'),
    entries: [],
  };
}

/** The text of Draft in… on a post. */
export function translatePostInput(input: { targetLocale: string; text: string }): FrameInput {
  return {
    head: ['[post]', `Write it in: ${input.targetLocale}`, '', 'Text:', input.text].join('\n'),
    entries: [],
  };
}

/**
 * The source of Draft in <language> on an asset: `core.draftSourceOf`, the
 * same function the page asks, so the two cannot pick differently.
 */
export const sourceVariantOf = draftSourceOf;
