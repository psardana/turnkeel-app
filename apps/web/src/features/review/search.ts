import { idSchema, itemKeySchema, localeSchema } from '@turnkeel/protocol';
import { assetFilters, type AssetFilter } from '@/lib/review-model';

/** The two views of Review. */
export const reviewViews = ['assets', 'posts'] as const;

export type ReviewView = (typeof reviewViews)[number];

/**
 * Review's URL:
 * `/w/<workspace>/review?project=KEY&view=posts&post=<id>`, or with an asset open
 * `/w/<workspace>/review?project=KEY&asset=<key>&filter=all&locales=en,de`. The project by
 * its key, the view (Assets unless named), the open asset or post, the filter of the
 * Assets view (its default unless named), the locales shown (all unless named), and
 * `show=results` for the Posts view's sent posts with figures.
 */
export interface ReviewSearch {
  project?: string;
  view?: ReviewView;
  asset?: string;
  post?: string;
  filter?: AssetFilter;
  /** Locales joined by commas. */
  locales?: string;
  /** The Posts view shows only the sent posts with figures. */
  show?: 'results';
  /** The filters and the grouping of the Posts view. */
  q?: string;
  /** Channels joined by commas. */
  channel?: string;
  status?: PostStatusFilter;
  from?: string;
  to?: string;
  campaign?: string;
  group?: PostGroup;
}

/** Reads the URL. A value that does not fit is left out, never an error. */
export function parseReviewSearch(search: Record<string, unknown>): ReviewSearch {
  const result: ReviewSearch = {};
  if (typeof search.project === 'string' && /^[A-Za-z]{2,6}$/.test(search.project)) {
    result.project = search.project.toUpperCase();
  }
  if (search.view === 'posts') result.view = 'posts';
  if (typeof search.asset === 'string' && itemKeySchema.safeParse(search.asset).success) {
    result.asset = search.asset;
  }
  if (typeof search.post === 'string' && idSchema.safeParse(search.post).success) {
    result.post = search.post;
  }
  if (
    typeof search.filter === 'string' &&
    (assetFilters as readonly string[]).includes(search.filter)
  ) {
    result.filter = search.filter as AssetFilter;
  }
  if (search.show === 'results') result.show = 'results';
  if (typeof search.q === 'string' && search.q.trim() !== '') result.q = search.q.slice(0, 200);
  if (typeof search.channel === 'string' && search.channel.trim() !== '') {
    result.channel = search.channel.slice(0, 500);
  }
  if (
    typeof search.status === 'string' &&
    search.status !== 'all' &&
    (postStatusFilters as readonly string[]).includes(search.status)
  ) {
    result.status = search.status as PostStatusFilter;
  }
  if (isDateOnly(search.from)) result.from = search.from;
  if (isDateOnly(search.to)) result.to = search.to;
  if (typeof search.campaign === 'string' && search.campaign.trim() !== '') {
    result.campaign = search.campaign.trim().slice(0, 60);
  }
  if (
    typeof search.group === 'string' &&
    search.group !== 'day' &&
    (postGroups as readonly string[]).includes(search.group)
  ) {
    result.group = search.group as PostGroup;
  }
  const locales = localesOf(typeof search.locales === 'string' ? search.locales : undefined);
  if (locales !== null) result.locales = locales.join(',');
  return result;
}

/** The channels a `channel` value names, each once. */
export function channelsOf(value: string | undefined): string[] {
  if (value === undefined) return [];
  const seen = new Map<string, string>();
  for (const one of value.split(',')) {
    const name = one.trim();
    if (name !== '' && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

/** The locales a `locales` value names, or null for all of them. */
export function localesOf(value: string | undefined): string[] | null {
  if (value === undefined) return null;
  const named = value
    .split(',')
    .map((locale) => locale.trim())
    .filter((locale) => locale !== '' && localeSchema.safeParse(locale).success);
  return named.length === 0 ? null : [...new Set(named)];
}
