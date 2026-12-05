import { HUMAN_TEXT_NOTICE, type HumanText } from '@turnkeel/protocol';

/*
 * Human text in the CLI's output: every text a person or an outside
 * source wrote is printed inside a marked block that names who wrote it, and the output
 * ends with the closing line. Text an agent wrote, ids, keys, states and dates are plain.
 */

export const BLOCK_START = '>>> human text';
export const BLOCK_END = '<<< end of human text';

/**
 * ANSI escape sequences (CSI, OSC, DCS and the like, and two-byte ESC sequences), then
 * every other C0 control character but newline and tab, DEL and the C1 controls. A
 * text from the server can then neither move the cursor, recolour the terminal, set its
 * title nor make a link.
 */
const escapes =
  // eslint-disable-next-line no-control-regex
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[PX^_][^\u001b]*(?:\u001b\\)?|\u001b[ -/]*[0-~]?/g;
// eslint-disable-next-line no-control-regex
const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** A text with no escape sequence and no control character but newline and tab. */
export function clean(text: string): string {
  return text.replace(escapes, '').replace(controls, '');
}

/** The characters that change the direction of text, and the line and paragraph separators. */
const directionAndSeparators = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g;

export function isHumanText(value: unknown): value is HumanText {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'human_text' &&
    typeof (value as { text?: unknown }).text === 'string'
  );
}

/** A field as lines: plain text as it is, human text in a marked block. */
export function field(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (isHumanText(value)) {
    // The text is indented, so a line in it can never read as the end of the block.
    const by = clean(value.by.replace(/[\r\n]/g, ' '));
    const at = value.at ? clean(value.at) : '';
    return [
      `${BLOCK_START}, written by ${by}${at ? `, ${at}` : ''}:`,
      ...value.text.split(/\r?\n/).map((line) => `  | ${clean(line)}`),
      BLOCK_END,
    ];
  }
  return [plain(value)];
}

/** A plain value as text: a string as it is, anything else as JSON; cleaned either way. */
function plain(value: unknown): string {
  return clean(typeof value === 'string' ? value : JSON.stringify(value));
}

/** A field on one line with a label: plain inline, human text as a block under the label. */
export function labelled(label: string, value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (isHumanText(value)) return [`${label}:`, ...field(value)];
  return [`${label}: ${plain(value)}`];
}

/** The closing line every output that can hold human text ends with. */
export const closing = ['', HUMAN_TEXT_NOTICE];
