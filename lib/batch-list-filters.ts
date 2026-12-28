/**
 * Batch list rules shared by the Batches screen and the dashboard links that open it.
 * Dashboard counts are per learner-in-batch; these helpers let the batch list show and filter
 * the batches those learners sit in, so every dashboard number can be traced to its batches.
 */

export const BATCH_STATUS_LABELS: Record<string, string> = {
  draft: "Being prepared",
  ready: "Ready to start",
  active: "Currently running",
  completed: "Finished",
  cancelled: "Cancelled",
};

export const BATCH_ENROLLMENT_STATUSES = ["synced", "queued", "processing", "failed", "manual_review", "not_enrolled"] as const;

export type BatchEnrollmentStatus = (typeof BATCH_ENROLLMENT_STATUSES)[number];

export const BATCH_ENROLLMENT_STATUS_LABELS: Record<BatchEnrollmentStatus, string> = {
  synced: "Enrolled on portal",
  queued: "Waiting to enroll",
  processing: "Enrollment in progress",
  failed: "Enrollment failed",
  manual_review: "Needs review",
  not_enrolled: "Not enrolled yet",
};

export const BATCH_SYNC_FILTERS = ["attention", "pending", "synced"] as const;

export type BatchSyncFilter = "" | (typeof BATCH_SYNC_FILTERS)[number];

/** Dashboard "Assessments in next 30 days" window. */
export const UPCOMING_ASSESSMENT_WINDOW_DAYS = 30;

export type BatchListFilterable = {
  assessmentDate: string | null;
  batchCode: string;
  batchName: string | null;
  courseName?: string | null;
  enrollmentCounts?: Partial<Record<string, number>> | null;
  sidhBatchId: string | null;
  status?: string;
  syncState: {
    batchSync: { status: string };
    enrollmentSync: { status: string };
  };
};

export type BatchListFilters = {
  enrollmentStatus: "" | BatchEnrollmentStatus;
  search: string;
  status: string;
  sync: BatchSyncFilter;
  upcomingAssessment: boolean;
};

export const EMPTY_BATCH_LIST_FILTERS: BatchListFilters = {
  enrollmentStatus: "",
  search: "",
  status: "",
  sync: "",
  upcomingAssessment: false,
};

export function isBatchEnrollmentStatus(value: string): value is BatchEnrollmentStatus {
  return (BATCH_ENROLLMENT_STATUSES as readonly string[]).includes(value);
}

/** Synced flag set but no remote SIDH batch ID (e.g. numeric ID was dropped on create). */
export function hasIncompleteSidhLink(batch: Pick<BatchListFilterable, "sidhBatchId" | "syncState">) {
  return !batch.sidhBatchId && batch.syncState.batchSync.status === "synced";
}

export function getEffectiveSyncStatus(batch: Pick<BatchListFilterable, "sidhBatchId" | "syncState">) {
  if (hasIncompleteSidhLink(batch)) {
    return "manual_review";
  }
  return batch.syncState.batchSync.status;
}

export function isTrulySynced(batch: Pick<BatchListFilterable, "sidhBatchId" | "syncState">) {
  return Boolean(batch.sidhBatchId) && batch.syncState.batchSync.status === "synced";
}

export function getEnrollmentCount(batch: Pick<BatchListFilterable, "enrollmentCounts">, status: BatchEnrollmentStatus) {
  return batch.enrollmentCounts?.[status] ?? 0;
}

/** Learners whose enrollment on SIDH failed or was rejected and needs someone to look at it. */
export function countEnrollmentProblems(batch: Pick<BatchListFilterable, "enrollmentCounts">) {
  return getEnrollmentCount(batch, "failed") + getEnrollmentCount(batch, "manual_review");
}

function countLearnersNotEnrolledOnSidh(batch: Pick<BatchListFilterable, "enrollmentCounts">) {
  return BATCH_ENROLLMENT_STATUSES.filter((status) => status !== "synced").reduce(
    (sum, status) => sum + getEnrollmentCount(batch, status),
    0,
  );
}

/** True when the batch was created on SIDH but pushing its learners failed or needs review. */
export function hasEnrollmentProblem(batch: Pick<BatchListFilterable, "enrollmentCounts" | "syncState">) {
  if (countEnrollmentProblems(batch) > 0) {
    return true;
  }

  // The push can stop before any learner row is marked; still a problem while learners remain unenrolled.
  return (
    ["failed", "manual_review"].includes(batch.syncState.enrollmentSync.status) &&
    countLearnersNotEnrolledOnSidh(batch) > 0
  );
}

/** "Needs attention": the batch push or the learner enrollment push failed or needs review. */
export function batchNeedsAttention(batch: Pick<BatchListFilterable, "enrollmentCounts" | "sidhBatchId" | "syncState">) {
  return ["failed", "manual_review"].includes(getEffectiveSyncStatus(batch)) || hasEnrollmentProblem(batch);
}

export function isBatchSyncPending(batch: Pick<BatchListFilterable, "sidhBatchId" | "syncState">) {
  return ["queued", "processing", "not_queued", "not_synced"].includes(getEffectiveSyncStatus(batch));
}

/** Same rule as the dashboard: a ready or running batch assessed within the next 30 days. */
export function hasUpcomingAssessment(batch: Pick<BatchListFilterable, "assessmentDate" | "status">, now = new Date()) {
  if (!batch.assessmentDate || !["active", "ready"].includes(batch.status ?? "")) {
    return false;
  }

  const assessment = new Date(`${batch.assessmentDate.slice(0, 10)}T00:00:00.000Z`).getTime();
  if (Number.isNaN(assessment)) {
    return false;
  }

  const windowEnd = new Date(now);
  windowEnd.setDate(windowEnd.getDate() + UPCOMING_ASSESSMENT_WINDOW_DAYS);
  return assessment >= now.getTime() && assessment <= windowEnd.getTime();
}

export function matchesBatchSyncFilter(
  batch: Pick<BatchListFilterable, "enrollmentCounts" | "sidhBatchId" | "syncState">,
  sync: BatchSyncFilter,
) {
  if (sync === "synced") {
    return isTrulySynced(batch);
  }
  if (sync === "pending") {
    return isBatchSyncPending(batch);
  }
  if (sync === "attention") {
    return batchNeedsAttention(batch);
  }
  return true;
}

export function matchesBatchListFilters(batch: BatchListFilterable, filters: BatchListFilters, now = new Date()) {
  if (!matchesBatchSyncFilter(batch, filters.sync)) {
    return false;
  }

  if (filters.status && batch.status !== filters.status) {
    return false;
  }

  if (filters.enrollmentStatus && getEnrollmentCount(batch, filters.enrollmentStatus) === 0) {
    return false;
  }

  if (filters.upcomingAssessment && !hasUpcomingAssessment(batch, now)) {
    return false;
  }

  const query = filters.search.trim().toLowerCase();
  if (!query) {
    return true;
  }

  return [batch.batchName, batch.batchCode, batch.sidhBatchId, batch.courseName].some((value) =>
    (value ?? "").toLowerCase().includes(query),
  );
}

export function countActiveBatchListFilters(filters: BatchListFilters) {
  return [filters.sync, filters.status, filters.enrollmentStatus, filters.search.trim(), filters.upcomingAssessment].filter(
    Boolean,
  ).length;
}

/** Reads the filters a dashboard link asked for, ignoring anything it does not recognise. */
export function parseBatchListFilters(params: Pick<URLSearchParams, "get">): BatchListFilters {
  const sync = params.get("sync") ?? "";
  const status = params.get("status") ?? "";
  const enrollment = params.get("enrollment") ?? "";

  return {
    enrollmentStatus: isBatchEnrollmentStatus(enrollment) ? enrollment : "",
    search: params.get("search") ?? "",
    status: status in BATCH_STATUS_LABELS ? status : "",
    sync: (BATCH_SYNC_FILTERS as readonly string[]).includes(sync) ? (sync as BatchSyncFilter) : "",
    upcomingAssessment: params.get("assessment") === "upcoming",
  };
}

/**
 * Why no more learners can join a batch, or null while they can. The server refuses all of these, so
 * the screens say it before anyone picks learners. Short label for lists, full sentence for a notice.
 */
export function getClosedToLearnersReason(
  batch: Pick<BatchListFilterable, "enrollmentCounts" | "status"> & {
    batchSize: number;
    candidateCount: number;
    syncState: { batchSync: { remoteStatus?: string | null; status: string }; enrollmentSync: { mayBeOnSidh?: boolean; nextRunAt?: string | null; status: string } };
  },
) {
  if (batch.status === "cancelled" || batch.syncState.batchSync.remoteStatus === "cancelled") {
    return { label: "cancelled", text: "This batch is cancelled, so learners cannot be added to it." };
  }
  if (getEnrollmentCount(batch, "synced") > 0) {
    return {
      label: "enrolled on SIDH",
      text: "NSDC_SIDH has enrolled this batch. It takes one enrollment per batch, so no more learners can be added to it.",
    };
  }
  const enrollment = batch.syncState.enrollmentSync;
  if (enrollment.status === "processing" || (enrollment.status === "queued" && enrollment.nextRunAt)) {
    return { label: "being sent to SIDH", text: "The learners of this batch are being enrolled on NSDC_SIDH right now. The list cannot change until that ends." };
  }
  if (enrollment.mayBeOnSidh) {
    return {
      label: "waiting for SIDH's answer",
      text: "NSDC_SIDH gave no clear answer when this list was sent, so it may already hold these learners. Open the batch and push the enrollment again; that settles it.",
    };
  }
  if (batch.candidateCount >= batch.batchSize) {
    return { label: "full", text: `This batch is full: ${batch.candidateCount} of ${batch.batchSize} seats are taken.` };
  }
  return null;
}

/** Short enrollment summary for a batch row, or null when every learner is enrolled or there are none. */
export function describeEnrollmentProgress(batch: Pick<BatchListFilterable, "enrollmentCounts" | "syncState">) {
  const problems = countEnrollmentProblems(batch);
  if (problems > 0) {
    const review = getEnrollmentCount(batch, "manual_review");
    return {
      label: review > 0 ? `${problems} need review` : `${problems} failed`,
      tone: "rose" as const,
    };
  }

  if (hasEnrollmentProblem(batch)) {
    return { label: "Enrollment needs review", tone: "rose" as const };
  }

  const inProgress = getEnrollmentCount(batch, "queued") + getEnrollmentCount(batch, "processing");
  if (inProgress > 0) {
    return { label: `${inProgress} waiting to enroll`, tone: "sky" as const };
  }

  const notEnrolled = getEnrollmentCount(batch, "not_enrolled");
  if (notEnrolled > 0) {
    return { label: `${notEnrolled} not enrolled yet`, tone: "slate" as const };
  }

  return null;
}
