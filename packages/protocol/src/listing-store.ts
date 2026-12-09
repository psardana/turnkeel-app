/** Where a listing is filled in. Its own module, so `turn.ts` can name it without a cycle. */
export const listingStores = ['appstore', 'play', 'chrome', 'firefox', 'social', 'other'] as const;

export type ListingStore = (typeof listingStores)[number];
