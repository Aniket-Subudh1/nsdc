/** Farmer batches are typically 80. Any size from 1 to MAX_BATCH_SIZE is valid. */
export const DEFAULT_BATCH_SIZE = 80;

/** SIDH enrolls the full roster in one request. Never exceed this. */
export const MAX_BATCH_SIZE = 500;

export function resolveBatchSize(value?: number | null) {
  const size = value ?? DEFAULT_BATCH_SIZE;
  return Math.min(Math.max(1, size), MAX_BATCH_SIZE);
}
