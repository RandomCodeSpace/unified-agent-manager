// Where a Task's review aids (lib/review.ts) are kept in localStorage.

export const REVIEW_PREFIX = 'uam.review.';
export const reviewKey = (taskId: string): string => `${REVIEW_PREFIX}${taskId}`;

/** Review keys whose Task no longer exists. */
export function staleReviewKeys(keys: readonly string[], liveIds: Iterable<string>): string[] {
  const live = new Set(liveIds);
  return keys.filter((k) => k.startsWith(REVIEW_PREFIX) && !live.has(k.slice(REVIEW_PREFIX.length)));
}
