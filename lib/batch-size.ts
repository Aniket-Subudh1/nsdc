/** Farmer batches are typically 80. Any size from 1 to MAX_BATCH_SIZE is valid. */
export const DEFAULT_BATCH_SIZE = 80;

/** SIDH enrolls the full roster in one request. Tested here up to this size (scripts/load-test-1000.ts). */
export const MAX_BATCH_SIZE = 1000;

/** The most learners SIDH itself has accepted in one batch so far. Raise it once a larger batch was enrolled there. */
export const LARGEST_SIZE_ACCEPTED_BY_SIDH = 80;

export function resolveBatchSize(value?: number | null) {
  const size = value ?? DEFAULT_BATCH_SIZE;
  return Math.min(Math.max(1, size), MAX_BATCH_SIZE);
}
