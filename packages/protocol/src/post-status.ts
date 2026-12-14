/*
 * Where a post stands (the table of every allowed change), in a module of its
 * own, so that the turn lines and the Board's views name the statuses without importing
 * the post's schemas.
 */
export const postStatuses = [
  'draft',
  'needs_ok',
  'approved',
  'sending',
  'posted',
  'skipped',
  'failed',
] as const;

export type PostStatus = (typeof postStatuses)[number];
