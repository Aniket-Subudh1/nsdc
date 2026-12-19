/**
 * Groups of learner SIDH sync statuses that dashboards count together.
 * Counts and list filters both read these, so a number always leads to the same learners.
 */
export const CANDIDATE_PENDING_SYNC_STATUSES = ["queued", "processing", "failed", "manual_review"] as const;

export const CANDIDATE_NEEDS_ATTENTION_STATUSES = ["failed", "manual_review"] as const;

export const CANDIDATE_SYNC_GROUP_FILTERS = ["ready_to_send", "needs_attention", "pending_sync"] as const;

export type CandidateSyncGroupFilter = (typeof CANDIDATE_SYNC_GROUP_FILTERS)[number];

export const CANDIDATE_SYNC_GROUP_LABELS: Record<CandidateSyncGroupFilter, string> = {
  needs_attention: "Needs attention (failed or needs review)",
  pending_sync: "Pending sync (queued, sending, failed or needs review)",
  ready_to_send: "Ready to send",
};

export const CANDIDATE_TRAINING_STATUS_FILTERS = ["ongoing", "completed", "dropout", "not_started"] as const;

export type CandidateTrainingStatusFilter = (typeof CANDIDATE_TRAINING_STATUS_FILTERS)[number];

export const CANDIDATE_TRAINING_STATUS_LABELS: Record<CandidateTrainingStatusFilter, string> = {
  completed: "Training completed",
  dropout: "Dropped out",
  not_started: "Not started yet",
  ongoing: "Currently training",
};

export function isCandidateSyncGroupFilter(value: string): value is CandidateSyncGroupFilter {
  return (CANDIDATE_SYNC_GROUP_FILTERS as readonly string[]).includes(value);
}

/** Mongo conditions for learners with no training status yet. */
export function buildNotStartedTrainingFilter() {
  return [{ trainingStatus: null }, { trainingStatus: { $exists: false } }, { trainingStatus: "" }];
}

/**
 * Adds the sync-status part of a learner list filter.
 * "ready_to_send" follows the rule the learner list uses for its "Ready to send" label.
 */
export function applyCandidateSyncStatusFilter(
  filter: Record<string, unknown>,
  andConditions: Array<Record<string, unknown>>,
  value: string,
) {
  if (value === "needs_attention") {
    filter["syncState.status"] = { $in: [...CANDIDATE_NEEDS_ATTENTION_STATUSES] };
    return;
  }

  if (value === "pending_sync") {
    filter["syncState.status"] = { $in: [...CANDIDATE_PENDING_SYNC_STATUSES] };
    return;
  }

  if (value === "ready_to_send") {
    filter["syncState.status"] = { $nin: [...CANDIDATE_PENDING_SYNC_STATUSES] };
    andConditions.push(
      { registrationMode: { $ne: "existing_sidh_link" } },
      { sidhCandidateId: { $in: [null, ""] } },
    );
    return;
  }

  filter["syncState.status"] = value;
}

/** Adds the training-status part of a learner list filter. */
export function applyCandidateTrainingStatusFilter(
  filter: Record<string, unknown>,
  andConditions: Array<Record<string, unknown>>,
  value: CandidateTrainingStatusFilter,
) {
  if (value === "not_started") {
    andConditions.push({ $or: buildNotStartedTrainingFilter() });
    return;
  }

  andConditions.push({ trainingStatus: value });
}
