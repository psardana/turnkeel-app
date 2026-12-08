import {
  startPaneIds,
  turnKinds,
  type StartPaneId,
  type TurnKind,
  type TurnLine,
} from '@turnkeel/protocol';

/**
 * Your turn's URL: `/w/<workspace>/turn?project=KEY&kind=card,gate&item=card:APP-12`.
 * The project by its key, the kinds the filter keeps, and the chosen line, written as its
 * kind and the item's key or id.
 */
export interface TurnSearch {
  project?: string;
  /** Kinds joined by commas, in the order Your turn lists them. */
  kind?: string;
  item?: string;
  /**
   * A step of Get started open in the reading pane, or one of the first lines that is
   * not a step (`launch`, `card`).
   */
  start?: StartPaneId;
}

/** Opens a line, or closes it with `undefined`: a step of Get started closes with it. */
export function withItem(previous: TurnSearch, item: string | undefined): TurnSearch {
  return { ...previous, item, start: undefined };
}

/** Reads the URL. A value that does not fit is left out, never an error. */
export function parseTurnSearch(search: Record<string, unknown>): TurnSearch {
  const result: TurnSearch = {};
  if (typeof search.project === 'string' && /^[A-Za-z]{2,6}$/.test(search.project)) {
    result.project = search.project.toUpperCase();
  }
  const kinds = kindsOf(typeof search.kind === 'string' ? search.kind : undefined);
  if (kinds !== null) result.kind = kinds.join(',');
  if (typeof search.item === 'string' && parseItem(search.item) !== null) result.item = search.item;
  else if (
    typeof search.start === 'string' &&
    (startPaneIds as readonly string[]).includes(search.start)
  ) {
    // A line and a step are never open together; a line wins.
    result.start = search.start as StartPaneId;
  }
  return result;
}

/** The kinds a `kind` value keeps, in the order Your turn lists them, or null for all. */
export function kindsOf(value: string | undefined): TurnKind[] | null {
  if (value === undefined) return null;
  const named = new Set(value.split(',').map((kind) => kind.trim()));
  const kinds = turnKinds.filter((kind) => named.has(kind));
  return kinds.length === 0 ? null : kinds;
}

/** A chosen line: its kind, and the key or id that names the item. */
export interface ItemRef {
  kind: TurnKind;
  /** A card's key (`APP-12`), upper case; an id for a kind without a key. */
  id: string;
}

export function parseItem(value: string): ItemRef | null {
  const at = value.indexOf(':');
  if (at === -1) return null;
  const kind = value.slice(0, at);
  const id = value.slice(at + 1);
  if (!(turnKinds as readonly string[]).includes(kind) || id === '') return null;
  if (kind === 'card') {
    return /^[A-Za-z]{2,6}-[1-9][0-9]*$/.test(id) ? { kind, id: id.toUpperCase() } : null;
  }
  return { kind: kind as TurnKind, id };
}

export const itemValue = (item: ItemRef) => `${item.kind}:${item.id}`;

/** The kinds whose key is unique only in its project. */
const keyedInProject = new Set<TurnKind>(['steps', 'asset', 'gate', 'listing', 'epic']);

/**
 * How a line is written in the URL: its kind and its item's key, or its
 * id. With no project chosen, a key that is unique only in its project carries the
 * project's key first (`steps:APP/<build key>`). A Steps line stands for a build and one
 * holder, and a build can have a line for each holder, so it names the holder too:
 * `steps:<build key>@<holder id>`.
 */
export function lineItemValue(line: TurnLine, projectKey: string | null): string {
  const key = line.ref.key ?? line.ref.id;
  const scoped =
    projectKey !== null && line.projectId !== null && keyedInProject.has(line.kind)
      ? `${projectKey}/${key}`
      : key;
  const holder = line.turn.holder;
  const by =
    line.kind === 'steps' && holder !== null && !Array.isArray(holder) && 'id' in holder
      ? `@${holder.id.toLowerCase()}`
      : '';
  return `${line.kind}:${scoped}${by}`;
}

/** The build a Steps item names, without the holder: `APP/tf-46@<id>` gives `APP/tf-46`. */
export function stepsBuildOf(id: string): string {
  const at = id.indexOf('@');
  return at === -1 ? id : id.slice(0, at);
}

/**
 * The one line an item of the URL opens, by its index in `lines`, or -1. A Steps item
 * that names no holder, as a link from elsewhere does, opens the first line of that
 * build; so only one line is ever the open one.
 */
export function indexOfItem(
  lines: readonly TurnLine[],
  item: string | null,
  valueOf: (line: TurnLine) => string,
): number {
  if (item === null) return -1;
  const exact = lines.findIndex((line) => valueOf(line) === item);
  if (exact !== -1 || !item.startsWith('steps:') || item.includes('@')) return exact;
  return lines.findIndex((line) => line.kind === 'steps' && stepsBuildOf(valueOf(line)) === item);
}
