import { itemKeySchema, listingStores, type ListingStore } from '@turnkeel/protocol';

/** The four views of Launch. */
export const launchViews = ['overview', 'checklist', 'byhand', 'listings'] as const;

export type LaunchView = (typeof launchViews)[number];

/**
 * What Overview shows: the open gates unless named, those that wait on
 * the viewer, those that wait on others, the passed ones, or what needs the viewer now.
 */
export const overviewShows = ['open', 'mine', 'others', 'passed', 'now'] as const;

/**
 * Launch's URL:
 * `/w/<workspace>/ship/launch?project=KEY&view=checklist&gate=<gate key>`. The project by its
 * key, the view (Overview unless named), the chosen gate, the listing to show and the
 * store the Listings view keeps to; on Overview, `show` and `group`.
 */
export interface LaunchSearch {
  project?: string;
  view?: LaunchView;
  gate?: string;
  listing?: string;
  store?: ListingStore;
  /** Overview's filter; Open is left out of the URL. */
  show?: Exclude<OverviewShow, 'open'>;
  /** Overview's grouping; Area is left out of the URL. */
  group?: Exclude<OverviewGroup, 'area'>;
}

/** Reads the URL. A value that does not fit is left out, never an error. */
export function parseLaunchSearch(search: Record<string, unknown>): LaunchSearch {
  const result: LaunchSearch = {};
  if (typeof search.project === 'string' && /^[A-Za-z]{2,6}$/.test(search.project)) {
    result.project = search.project.toUpperCase();
  }
  if (
    typeof search.view === 'string' &&
    (launchViews as readonly string[]).includes(search.view) &&
    search.view !== 'overview'
  ) {
    result.view = search.view as LaunchView;
  }
  for (const name of ['gate', 'listing'] as const) {
    const value = search[name];
    if (typeof value === 'string' && itemKeySchema.safeParse(value).success) result[name] = value;
  }
  if (
    typeof search.store === 'string' &&
    (listingStores as readonly string[]).includes(search.store)
  ) {
    result.store = search.store as ListingStore;
  }
  if (
    typeof search.show === 'string' &&
    search.show !== 'open' &&
    (overviewShows as readonly string[]).includes(search.show)
  ) {
    result.show = search.show as Exclude<OverviewShow, 'open'>;
  }
  if (
    typeof search.group === 'string' &&
    search.group !== 'area' &&
    (overviewGroups as readonly string[]).includes(search.group)
  ) {
    result.group = search.group as Exclude<OverviewGroup, 'area'>;
  }
  return result;
}

/**
 * Store listings' URL:
 * `/w/<workspace>/ship/listings?project=KEY&listing=<key>&store=<store>`. Launch's search
 * without its view: the section is the view Listings.
 */
export function parseListingsSearch(
  search: Record<string, unknown>,
): Omit<LaunchSearch, 'view' | 'show' | 'group'> {
  const rest = parseLaunchSearch(search);
  delete rest.view;
  delete rest.show;
  delete rest.group;
  return rest;
}
