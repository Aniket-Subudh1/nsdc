import { createHash } from "node:crypto";

import type JSZipInstance from "jszip";

import { resolveBatchSize } from "@/lib/batch-size";
import { toCandidateProgram } from "@/lib/candidate-field-options";
import { buildCertificateFileName, uniqueCertificateFileName } from "@/lib/certificate-file-name";
import { MAX_CERTIFICATES_PER_ZIP, MISSING_CERTIFICATES_FILE, type CertificateFailure } from "@/lib/certificate-zip";
import { forEachPooled } from "@/lib/for-each-pooled";
import { formatUserDate } from "@/lib/format-datetime";
import { bustDashboardCaches } from "@/lib/server/cache/invalidation";
import { getEnv, getSidhBatchContext } from "@/lib/server/env";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { connectToDatabase } from "@/lib/server/mongodb";
import { calculateNextRunAt } from "@/lib/server/queue/backoff";
import { createInMemoryCircuitBreaker, type CircuitBreaker } from "@/lib/server/queue/circuit-breaker";
import { runConcurrentPool } from "@/lib/server/queue/concurrency";
import { getQueueDriver } from "@/lib/server/queue";
import { createInMemoryRateLimiter, type RateLimiter } from "@/lib/server/queue/rate-limiter";
import { getSidhRuntime } from "@/lib/server/queue/sidh-runtime";
import { readWorkbookSheetsFromArrayBuffer } from "@/lib/spreadsheet/node";
import { excelRowNumber } from "@/lib/spreadsheet/shared";
import { excelSerialToDate } from "@/lib/spreadsheet/shared";
import { parseUserDateInput } from "@/lib/server/sidh-payload";
import { AttendanceRecordModel } from "@/lib/server/models/attendance-record";
import { AttendanceUploadModel } from "@/lib/server/models/attendance-upload";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchDailySessionModel } from "@/lib/server/models/batch-daily-session";
import { BatchEnrollmentJobModel } from "@/lib/server/models/batch-enrollment-job";
import { BatchEnrollmentRowModel } from "@/lib/server/models/batch-enrollment-row";
import { BatchModel } from "@/lib/server/models/batch";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";
import { SidhApiTransactionModel } from "@/lib/server/models/sidh-api-transaction";
import { CandidateTrainingStatusHistoryModel } from "@/lib/server/models/candidate-training-status-history";
import { CourseModel } from "@/lib/server/models/course";
import { ProgramModel } from "@/lib/server/models/program";
import { SchemeModel } from "@/lib/server/models/scheme";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import {
  canAccessCenters,
  canManageAttendance,
  canManageBatchSync,
  canManageBatches,
  getPermissionsForRoles,
} from "@/lib/server/rbac";
import { getAttemptOutcome, getErrorOutcome, listUnsettledCreates, listUnsettledEnrollments, type PushOutcome } from "@/lib/server/push-attempts";
import { isTrainingPartnerId, resolveSidhBatchId } from "@/lib/server/sidh-payload";
import {
  assertValidBatchFee,
  BATCH_FEE_MIN_ERROR,
  buildSidhBatchPayload,
  isValidBatchFee,
  resolveSidhBatchFieldSelection,
} from "@/lib/sidh-batch-payload";
import { writeAuditLog } from "@/lib/server/services/audit";
import { createSidhConnector, extractRemoteBatchId, isEnrollmentConfirmed, readLoggedOutcome, SidhConnectorError } from "@/lib/server/services/sidh-connector";
import {
  describeSharedSidhIdForLearner,
  describeSharedSidhIdOnAssignment,
  describeSharedSidhIdsInBatch,
  findSharedSidhIds,
  normalizeSidhCandidateId,
  type SidhIdHolder,
} from "@/lib/sync-problem-guide";
import { type AuthSession } from "@/lib/server/services/session";
import {
  type AddCandidatesToBatchInput,
  type AttendanceCommitInput,
  type BatchListQuery,
  type BatchSyncRequestInput,
  type CreateBatchInput,
  type EnrollmentSyncRequestInput,
  type UpdateBatchInput,
  attendanceImportRowSchema,
} from "@/lib/server/validation";

type PagedList<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
};

type ServiceBatch = {
  assessmentDate?: Date | null;
  assessmentEligibilityThreshold: number;
  allowAssessmentBeforeBatchEnd?: boolean;
  allowCandidateOverlap?: boolean;
  batchCode: string;
  batchId: string;
  batchName?: string | null;
  batchSize?: number;
  candidateCount?: number;
  centerId: string;
  courseId: string;
  createdAt?: Date;
  endDate: Date;
  endTime?: string;
  fee?: number;
  sidhAssessmentMode?: string | null;
  sidhBatchId?: string | null;
  sidhBatchType?: string | null;
  sidhCategoryType?: string | null;
  sidhCreatedSource?: string | null;
  sidhFeePaidBy?: string | null;
  sidhTpId?: string | null;
  schemeId: string;
  startDate: Date;
  startTime?: string;
  status: string;
  syncEnabled: boolean;
  trainingHoursPerDay?: number;
  updatedAt?: Date;
  updatedByUserId?: string | null;
};

type ServiceCandidate = {
  candidateId: string;
  centerId: string;
  dateOfBirth: Date | string;
  fullName: string;
  mobileNumber: string;
  programId: string;
  registrationMode: string;
  sidhCandidateId?: string | null;
  syncState?: { status?: string | null } | null;
  trainingStatus?: string | null;
};

type ServiceCourse = {
  approvalStatus: string;
  assessmentMode?: string | null;
  associatedQpOrJobRole: string;
  courseId: string;
  courseName: string;
  minimumAge: number;
  nsqfLevel: number;
  programIds?: string[];
  qpCode: string;
  schemeIds?: string[];
  sidhCourseId: string;
  status: string;
  trainingHours: number;
  trainingPerDayHours?: number | null;
  validityEndDate: Date;
  validityStartDate: Date;
};

type ServiceScheme = {
  assessmentMode?: string | null;
  batchCategoryType?: string | null;
  batchType?: string | null;
  beneficiaryType?: string | null;
  createdSource?: string | null;
  fundingType?: string | null;
  name: string;
  schemeId: string;
  sidhSchemeId?: string | null;
  sidhSchemeReferenceId?: string | null;
  sidhSchemeType?: string | null;
  status: string;
  syncEnabled: boolean;
  validFrom?: Date | null;
  validTo?: Date | null;
};

type ServiceProgram = {
  assessmentMode?: string | null;
  batchCategoryType?: string | null;
  batchType?: string | null;
  createdSource?: string | null;
  feePaidBy?: string | null;
  name: string;
  programId: string;
  skillingCategoryId?: number | null;
  skillingCategoryName?: string | null;
  skillingCategoryScheme?: string | null;
};

type ServiceCenter = {
  centerCode?: string;
  centerId: string;
  centerName: string;
  programIds?: string[];
  sidhTcId?: string | null;
  status: string;
  verifiedForSidh?: boolean;
};

type ServiceBatchCandidate = {
  batchCandidateId: string;
  batchId: string;
  candidateId: string;
  createdAt?: Date;
  enrolledAt?: Date | null;
  enrollmentStatus: string;
  lastEnrollmentFailureCode?: string | null;
  lastEnrollmentFailureMessage?: string | null;
  lastEnrollmentSyncAt?: Date | null;
  remoteStatus?: string | null;
  sidhEnrollmentId?: string | null;
  updatedAt?: Date;
};

type SyncAttempt = {
  attemptId: string;
  failureCode?: string | null;
  failureMessage?: string | null;
  finishedAt?: Date | null;
  operation: "batch_sync" | "enrollment_sync";
  outcome?: PushOutcome | null;
  remoteId?: string | null;
  requestFingerprint?: string | null;
  responseCode?: number | null;
  retryable?: boolean;
  startedAt?: Date;
  status: "processing" | "succeeded" | "failed" | "manual_review";
};

type QueuedSyncState = {
  attempts?: SyncAttempt[];
  lastAttemptAt?: Date | null;
  lastFailureCode?: string | null;
  lastFailureMessage?: string | null;
  lastJobId?: string | null;
  lastSuccessAt?: Date | null;
  lockId?: string | null;
  lockedAt?: Date | null;
  maxAttempts?: number;
  nextRunAt?: Date | null;
  remoteStatus?: string | null;
  requestFingerprint?: string | null;
  retryCount?: number;
  status?: string | null;
};

type ServiceBatchSyncState = {
  batchId: string;
  batchSync?: QueuedSyncState;
  batchSyncStateId: string;
  enrollmentSync?: QueuedSyncState;
  sidhBatchId?: string | null;
  save?: () => Promise<void>;
  updatedByUserId?: string | null;
};

type AttendanceUploadRow = {
  attendanceDate?: Date | null;
  attendanceStatus?: "present" | "absent" | null;
  candidateId?: string | null;
  errors: Array<{ field?: string | null; message: string }>;
  normalized?: Record<string, unknown>;
  rowId: string;
  rowNumber: number;
  status: "valid" | "invalid" | "duplicate";
  trainingStatus?: "ongoing" | "completed" | "dropout" | null;
};

type ServiceAttendanceUpload = {
  attendanceUploadId: string;
  batchId: string;
  committedAt?: Date | null;
  committedRows: number;
  createdAt?: Date;
  fileName: string;
  invalidRows: number;
  rows: AttendanceUploadRow[];
  status: string;
  totalRows: number;
  updatedAt?: Date;
  validRows: number;
};

type ProcessBatchSyncJobsResult = {
  jobs: Array<{
    batchId: string;
    message: string;
    remoteBatchId: string | null;
    status: string;
    syncStateId: string;
  }>;
  manualReviewCount: number;
  processedCount: number;
  retryScheduledCount: number;
  succeededCount: number;
};

type ProcessEnrollmentSyncJobsResult = {
  jobs: Array<{
    batchId: string;
    cancelledCount: number;
    failedCount: number;
    message: string;
    queuedCount: number;
    status: string;
    succeededCount: number;
    syncStateId: string;
  }>;
  cancelledCount: number;
  manualReviewCount: number;
  processedCount: number;
  retryScheduledCount: number;
  succeededCount: number;
};

type ProcessDependencies = {
  circuitBreaker?: CircuitBreaker;
  concurrency?: number;
  connector?: ReturnType<typeof createSidhConnector>;
  now?: () => Date;
  rateLimiter?: RateLimiter;
};

export const BATCH_SYNC_QUEUE = "batch-sync";
export const ENROLLMENT_SYNC_QUEUE = "enrollment-sync";

const DEFAULT_MAX_ATTEMPTS = 6;
const DEFAULT_BATCH_LIMIT = 5;
const DEFAULT_CONCURRENCY = 5;
/** Safe env-independent fallbacks used only when a caller does not inject a shared runtime. */
const FALLBACK_RATE_LIMITER_PER_SEC = 10;
const FALLBACK_CIRCUIT_BREAKER_OPTIONS = { cooldownMs: 30_000, failureThreshold: 0.5, minSamples: 10 };

const UNASSIGNED_CENTER_ID = "unassigned";

/** Registration-only center IDs used before a learner is attached to a real TC. */
export function isSyntheticCandidateCenterId(centerId: string) {
  return centerId === "candidate_registration" || centerId.startsWith("candidate_center_");
}

function isInternalProgramId(programId: string) {
  return /^prg_[a-z0-9]+$/i.test(programId.trim());
}

function ensureCanReadBatches(actor: AuthSession) {
  if (!getPermissionsForRoles(actor.user.roles).includes("batches:read")) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to batches");
  }
}

function ensureCanWriteBatches(actor: AuthSession) {
  if (!canManageBatches(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to manage batches");
  }
}

function ensureCanWriteAttendance(actor: AuthSession) {
  if (!canManageAttendance(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to manage attendance");
  }
}

function ensureCanProcessBatchSync(actor: AuthSession) {
  if (!canManageBatchSync(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to process batch sync jobs");
  }
}

function normalizeString(value?: string | null) {
  return value?.trim() ?? "";
}

function createSearchRegex(search?: string) {
  if (!search?.trim()) {
    return undefined;
  }

  const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "i");
}

function toIsoDate(value?: Date | string | null) {
  if (!value) {
    return null;
  }

  const dateValue = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dateValue.getTime()) ? null : dateValue.toISOString();
}

function parseDate(value: string) {
  const parsed = new Date(`${value}T00:00:00.000Z`);

  if (Number.isNaN(parsed.getTime())) {
    throw new ApiError(400, "INVALID_DATE", "Invalid date provided");
  }

  return parsed;
}

function resolveScopedCenterFilter(actor: AuthSession, centerId?: string) {
  const isPlatformAdmin = actor.user.roles.includes("platform_admin");

  if (centerId) {
    if (!isPlatformAdmin && !canAccessCenters(actor.user.roles, actor.user.centerIds, [centerId])) {
      throw new ApiError(403, "FORBIDDEN", "You do not have access to the requested center scope");
    }

    return centerId;
  }

  if (isPlatformAdmin) {
    return undefined;
  }

  return actor.user.centerIds;
}

function calculateAge(dateOfBirth: Date | string, onDate: Date) {
  const dob = dateOfBirth instanceof Date ? dateOfBirth : new Date(dateOfBirth);

  if (Number.isNaN(dob.getTime())) {
    return 0;
  }

  let age = onDate.getUTCFullYear() - dob.getUTCFullYear();
  const monthDiff = onDate.getUTCMonth() - dob.getUTCMonth();

  if (monthDiff < 0 || (monthDiff === 0 && onDate.getUTCDate() < dob.getUTCDate())) {
    age -= 1;
  }

  return age;
}

function computeFingerprint(payload: unknown) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/** A plain copy of a stored sync state, safe to spread and change. */
function plainSyncState(state?: QueuedSyncState | null): QueuedSyncState {
  const stored = state as (QueuedSyncState & { toObject?: () => QueuedSyncState }) | null | undefined;
  return typeof stored?.toObject === "function" ? stored.toObject() : { ...(state ?? {}) };
}

function getSyncStateValue(state?: QueuedSyncState | null) {
  return state ?? { retryCount: 0, status: "not_synced" };
}

function serializeSyncState(key: "batchSync" | "enrollmentSync", state?: QueuedSyncState | null) {
  const value = getSyncStateValue(state);
  const unsettled = key === "batchSync" ? listUnsettledCreates(value.attempts) : listUnsettledEnrollments(value.attempts);

  return {
    attempts: (value.attempts ?? []).map((attempt) => ({
      attemptId: attempt.attemptId,
      failureCode: attempt.failureCode ?? null,
      failureMessage: attempt.failureMessage ?? null,
      finishedAt: toIsoDate(attempt.finishedAt),
      operation: attempt.operation,
      outcome: getAttemptOutcome(attempt),
      remoteId: attempt.remoteId ?? null,
      requestFingerprint: attempt.requestFingerprint ?? null,
      responseCode: attempt.responseCode ?? null,
      retryable: attempt.retryable ?? false,
      startedAt: toIsoDate(attempt.startedAt),
      status: attempt.status,
    })),
    lastAttemptAt: toIsoDate(value.lastAttemptAt),
    lastFailureCode: value.lastFailureCode ?? null,
    lastFailureMessage: value.lastFailureMessage ?? null,
    lastJobId: value.lastJobId ?? null,
    lastSuccessAt: toIsoDate(value.lastSuccessAt),
    mayBeOnSidh: value.status !== "synced" && unsettled.length > 0,
    remoteStatus: value.remoteStatus ?? null,
    nextRunAt: toIsoDate(value.nextRunAt),
    requestFingerprint: value.requestFingerprint ?? null,
    retryCount: value.retryCount ?? 0,
    status: value.status ?? "not_synced",
  };
}

function serializeBatchCandidate(batchCandidate: ServiceBatchCandidate, candidate?: ServiceCandidate | null) {
  return {
    batchCandidateId: batchCandidate.batchCandidateId,
    candidateId: batchCandidate.candidateId,
    candidateName: candidate?.fullName ?? null,
    candidateMobileNumber: candidate?.mobileNumber ?? null,
    trainingStatus: candidate?.trainingStatus ?? null,
    sidhCandidateId: candidate?.sidhCandidateId ?? null,
    registrationMode: candidate?.registrationMode ?? null,
    enrollmentStatus: batchCandidate.enrollmentStatus,
    sidhEnrollmentId: batchCandidate.sidhEnrollmentId ?? null,
    remoteStatus: batchCandidate.remoteStatus ?? null,
    lastEnrollmentSyncAt: toIsoDate(batchCandidate.lastEnrollmentSyncAt),
    lastEnrollmentFailureCode: batchCandidate.lastEnrollmentFailureCode ?? null,
    lastEnrollmentFailureMessage: batchCandidate.lastEnrollmentFailureMessage ?? null,
    enrolledAt: toIsoDate(batchCandidate.enrolledAt),
    createdAt: toIsoDate(batchCandidate.createdAt),
    updatedAt: toIsoDate(batchCandidate.updatedAt),
  };
}

type BatchCourseSummary = Pick<ServiceCourse, "courseId" | "courseName" | "sidhCourseId" | "validityEndDate">;

const BATCH_COURSE_SUMMARY_FIELDS = { courseId: 1, courseName: 1, sidhCourseId: 1, validityEndDate: 1 } as const;

/**
 * Course names for batch responses. Deliberately unfiltered by status/validity: a batch must keep
 * showing its course after the course mapping expires (portal-options only lists courses valid today).
 */
async function loadBatchCourseSummaries(courseIds: string[]) {
  const uniqueIds = [...new Set(courseIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    return new Map<string, BatchCourseSummary>();
  }

  const courses = (await CourseModel.find({ courseId: { $in: uniqueIds } }).select(BATCH_COURSE_SUMMARY_FIELDS)) as BatchCourseSummary[];
  return new Map(courses.map((course) => [course.courseId, course]));
}

// Enrollment statuses counted per batch. Cancelled enrollments are left out, as on the dashboard.
const BATCH_ENROLLMENT_COUNT_STATUSES = ["synced", "queued", "processing", "failed", "manual_review", "not_enrolled"] as const;

type BatchEnrollmentCounts = Record<(typeof BATCH_ENROLLMENT_COUNT_STATUSES)[number], number>;

function emptyBatchEnrollmentCounts(): BatchEnrollmentCounts {
  return { failed: 0, manual_review: 0, not_enrolled: 0, processing: 0, queued: 0, synced: 0 };
}

function isCountedEnrollmentStatus(value: unknown): value is keyof BatchEnrollmentCounts {
  return typeof value === "string" && (BATCH_ENROLLMENT_COUNT_STATUSES as readonly string[]).includes(value);
}

function countRosterEnrollmentStatuses(roster: Array<{ enrollmentStatus: string }>) {
  const counts = emptyBatchEnrollmentCounts();
  for (const member of roster) {
    if (isCountedEnrollmentStatus(member.enrollmentStatus)) {
      counts[member.enrollmentStatus] += 1;
    }
  }
  return counts;
}

/** Learners per enrollment status for each batch, so batch lists can show and filter enrollment problems. */
async function loadBatchEnrollmentCounts(batchIds: string[]) {
  const countsByBatch = new Map<string, BatchEnrollmentCounts>();
  if (batchIds.length === 0) {
    return countsByBatch;
  }

  const rows = (await BatchCandidateModel.aggregate<{ _id: { batchId?: string; status?: string } | null; count: number }>([
    { $match: { batchId: { $in: batchIds }, enrollmentStatus: { $ne: "cancelled" } } },
    { $group: { _id: { batchId: "$batchId", status: "$enrollmentStatus" }, count: { $sum: 1 } } },
  ])) as Array<{ _id: { batchId?: string; status?: string } | null; count: number }> | undefined;

  for (const row of rows ?? []) {
    const batchId = row._id?.batchId;
    const status = row._id?.status;
    if (!batchId || !isCountedEnrollmentStatus(status)) {
      continue;
    }

    const counts = countsByBatch.get(batchId) ?? emptyBatchEnrollmentCounts();
    counts[status] += row.count;
    countsByBatch.set(batchId, counts);
  }

  return countsByBatch;
}

function serializeBatch(
  batch: ServiceBatch,
  syncState?: ServiceBatchSyncState | null,
  candidates?: Array<ReturnType<typeof serializeBatchCandidate>>,
  course?: BatchCourseSummary | null,
  enrollmentCounts?: BatchEnrollmentCounts | null,
) {
  return {
    id: batch.batchId,
    batchId: batch.batchId,
    batchCode: batch.batchCode,
    batchName: batch.batchName ?? null,
    batchSize: resolveBatchSize(batch.batchSize),
    courseId: batch.courseId,
    courseName: course?.courseName ?? null,
    sidhCourseId: course?.sidhCourseId ?? null,
    courseValidityEndDate: toIsoDate(course?.validityEndDate)?.slice(0, 10) ?? null,
    schemeId: batch.schemeId,
    centerId: batch.centerId,
    startDate: toIsoDate(batch.startDate)?.slice(0, 10) ?? null,
    endDate: toIsoDate(batch.endDate)?.slice(0, 10) ?? null,
    assessmentDate: toIsoDate(batch.assessmentDate)?.slice(0, 10) ?? null,
    startTime: batch.startTime ?? "09:00",
    endTime: batch.endTime ?? "17:00",
    trainingHoursPerDay: batch.trainingHoursPerDay ?? 8,
    fee: batch.fee ?? 0,
    sidhAssessmentMode: batch.sidhAssessmentMode ?? null,
    sidhBatchType: batch.sidhBatchType ?? null,
    sidhCategoryType: batch.sidhCategoryType ?? null,
    sidhCreatedSource: batch.sidhCreatedSource ?? null,
    sidhFeePaidBy: batch.sidhFeePaidBy ?? null,
    sidhTpId: batch.sidhTpId ?? null,
    status: batch.status,
    syncEnabled: batch.syncEnabled,
    allowAssessmentBeforeBatchEnd: batch.allowAssessmentBeforeBatchEnd ?? false,
    allowCandidateOverlap: batch.allowCandidateOverlap ?? false,
    assessmentEligibilityThreshold: batch.assessmentEligibilityThreshold,
    candidateCount: batch.candidateCount ?? candidates?.length ?? 0,
    enrollmentCounts: enrollmentCounts ?? (candidates ? countRosterEnrollmentStatuses(candidates) : emptyBatchEnrollmentCounts()),
    sidhBatchId: batch.sidhBatchId ?? syncState?.sidhBatchId ?? null,
    syncState: syncState
      ? {
          batchSync: serializeSyncState("batchSync", syncState.batchSync),
          enrollmentSync: serializeSyncState("enrollmentSync", syncState.enrollmentSync),
        }
      : {
          batchSync: serializeSyncState("batchSync", null),
          enrollmentSync: serializeSyncState("enrollmentSync", null),
        },
    candidates: candidates ?? undefined,
    createdAt: toIsoDate(batch.createdAt),
    updatedAt: toIsoDate(batch.updatedAt),
  };
}

function serializeAttendanceUpload(upload: ServiceAttendanceUpload) {
  return {
    id: upload.attendanceUploadId,
    attendanceUploadId: upload.attendanceUploadId,
    batchId: upload.batchId,
    fileName: upload.fileName,
    status: upload.status,
    totalRows: upload.totalRows,
    validRows: upload.validRows,
    invalidRows: upload.invalidRows,
    committedRows: upload.committedRows,
    committedAt: toIsoDate(upload.committedAt),
    createdAt: toIsoDate(upload.createdAt),
    updatedAt: toIsoDate(upload.updatedAt),
    rows: upload.rows.map((row) => ({
      rowId: row.rowId,
      rowNumber: row.rowNumber,
      candidateId: row.candidateId ?? null,
      attendanceDate: toIsoDate(row.attendanceDate)?.slice(0, 10) ?? null,
      attendanceStatus: row.attendanceStatus ?? null,
      trainingStatus: row.trainingStatus ?? null,
      status: row.status,
      errors: row.errors,
      normalized: row.normalized ?? {},
    })),
  };
}

async function ensureBatchSyncState(batchId: string, actorUserId?: string) {
  let syncState = (await BatchSyncStateModel.findOne({ batchId })) as ServiceBatchSyncState | null;

  if (!syncState) {
    try {
      syncState = (await BatchSyncStateModel.create({
        batchId,
        batchSyncStateId: createPrefixedId("bsst"),
        createdByUserId: actorUserId ?? null,
        updatedByUserId: actorUserId ?? null,
      })) as unknown as ServiceBatchSyncState;
    } catch (error) {
      // Two requests at once: the other one has just created it.
      syncState = (await BatchSyncStateModel.findOne({ batchId })) as ServiceBatchSyncState | null;
      if (!syncState) {
        throw error;
      }
    }
  }

  return syncState;
}

async function getBatchOrThrow(batchId: string) {
  const batch = (await BatchModel.findOne({ batchId: normalizeString(batchId) })) as ServiceBatch | null;

  if (!batch) {
    throw new ApiError(404, "BATCH_NOT_FOUND", "Batch not found");
  }

  return batch;
}

async function ensureTrainingCenter(centerId: string) {
  const center = (await TrainingCenterModel.findOne({ centerId }).select({
    centerCode: 1,
    centerId: 1,
    centerName: 1,
    programIds: 1,
    sidhTcId: 1,
    status: 1,
    verifiedForSidh: 1,
  })) as ServiceCenter | null;

  if (!center) {
    throw new ApiError(404, "CENTER_NOT_FOUND", "Training center not found");
  }

  if (center.status !== "active") {
    throw new ApiError(400, "CENTER_INACTIVE", "Selected training center is not active");
  }

  return center;
}

async function ensureCourse(courseId: string) {
  const course = (await CourseModel.findOne({ courseId }).select({
    approvalStatus: 1,
    assessmentMode: 1,
    associatedQpOrJobRole: 1,
    courseId: 1,
    courseName: 1,
    minimumAge: 1,
    nsqfLevel: 1,
    programIds: 1,
    qpCode: 1,
    schemeIds: 1,
    sidhCourseId: 1,
    status: 1,
    trainingHours: 1,
    trainingPerDayHours: 1,
    validityEndDate: 1,
    validityStartDate: 1,
  })) as ServiceCourse | null;

  if (!course) {
    throw new ApiError(404, "COURSE_NOT_FOUND", "Course not found");
  }

  return course;
}

async function ensureScheme(schemeId: string) {
  const scheme = (await SchemeModel.findOne({ schemeId }).select({
    assessmentMode: 1,
    batchCategoryType: 1,
    batchType: 1,
    beneficiaryType: 1,
    createdSource: 1,
    fundingType: 1,
    name: 1,
    schemeId: 1,
    sidhSchemeId: 1,
    sidhSchemeReferenceId: 1,
    sidhSchemeType: 1,
    status: 1,
    syncEnabled: 1,
    validFrom: 1,
    validTo: 1,
  })) as ServiceScheme | null;

  if (!scheme) {
    throw new ApiError(404, "SCHEME_NOT_FOUND", "Scheme not found");
  }

  if (scheme.status !== "active") {
    throw new ApiError(400, "SCHEME_INACTIVE", "Selected scheme is not active");
  }

  return scheme;
}

async function validateBatchMasterData(input: {
  centerId: string;
  courseId: string;
  endDate: Date;
  schemeId: string;
  startDate: Date;
  syncEnabled: boolean;
}) {
  const [center, course, scheme] = await Promise.all([
    ensureTrainingCenter(input.centerId),
    ensureCourse(input.courseId),
    ensureScheme(input.schemeId),
  ]);
  const program = course.programIds?.[0]
    ? ((await ProgramModel.findOne({ programId: course.programIds[0] })) as ServiceProgram | null)
    : null;

  if (course.status !== "active" || course.approvalStatus !== "approved") {
    throw new ApiError(400, "COURSE_NOT_SYNC_ELIGIBLE", "Selected course mapping is not approved and active");
  }

  if (course.validityStartDate.getTime() > input.startDate.getTime() || course.validityEndDate.getTime() < input.endDate.getTime()) {
    throw new ApiError(400, "COURSE_VALIDITY_INVALID", "Selected course mapping is not valid for the requested batch dates");
  }

  if ((course.schemeIds ?? []).length > 0 && !(course.schemeIds ?? []).includes(input.schemeId)) {
    throw new ApiError(400, "COURSE_SCHEME_MISMATCH", "Selected course is not mapped to the chosen scheme");
  }

  if ((course.programIds ?? []).length > 0 && (center.programIds ?? []).length > 0) {
    const hasAllowedProgram = (course.programIds ?? []).some((programId) => (center.programIds ?? []).includes(programId));

    if (!hasAllowedProgram) {
      throw new ApiError(400, "CENTER_PROGRAM_MISMATCH", "Selected training center is not aligned to the course program mapping");
    }
  }

  if (scheme.validFrom && scheme.validFrom.getTime() > input.startDate.getTime()) {
    throw new ApiError(400, "SCHEME_VALIDITY_INVALID", "Selected scheme is not yet valid for the requested batch dates");
  }

  if (scheme.validTo && scheme.validTo.getTime() < input.endDate.getTime()) {
    throw new ApiError(400, "SCHEME_VALIDITY_INVALID", "Selected scheme expires before the batch end date");
  }

  if (input.syncEnabled) {
    if (!center.sidhTcId?.trim()) {
      throw new ApiError(400, "CENTER_SIDH_TC_ID_MISSING", "Selected training center is missing SIDH TC metadata");
    }

    if (isTrainingPartnerId(center.sidhTcId)) {
      throw new ApiError(
        400,
        "CENTER_SIDH_TC_ID_INVALID",
        "Training center SIDH TC ID must be the SIDH training center ID, not the training partner ID",
      );
    }

    if (!center.verifiedForSidh) {
      throw new ApiError(400, "CENTER_NOT_VERIFIED", "Verify the training center before using it for SIDH sync");
    }

    if (!course.sidhCourseId) {
      throw new ApiError(400, "COURSE_SIDH_MAPPING_MISSING", "Selected course is missing SIDH mapping metadata");
    }

    if (!scheme.syncEnabled || !scheme.sidhSchemeId || !scheme.sidhSchemeReferenceId) {
      throw new ApiError(400, "SCHEME_SYNC_METADATA_INCOMPLETE", "Selected scheme is missing required SIDH sync metadata");
    }
  }

  return { center, course, program, scheme };
}

function ensureCenterAssignedForSync(centerId: string, syncEnabled: boolean) {
  if (syncEnabled && centerId === UNASSIGNED_CENTER_ID) {
    throw new ApiError(400, "CENTER_REQUIRED_FOR_SYNC", "Select a training center before enabling SIDH sync");
  }
}

/** Learners of a batch. Cancelled ones have left it, so only the batch's own page asks for them too. */
async function loadBatchRoster(batchId: string, options: { withCancelled?: boolean } = {}) {
  const batchCandidates = (await BatchCandidateModel.find({
    batchId,
    ...(options.withCancelled ? {} : { enrollmentStatus: { $ne: "cancelled" } }),
  }).sort({ createdAt: 1 })) as ServiceBatchCandidate[];
  const candidateIds = batchCandidates.map((item) => item.candidateId);
  const candidates = candidateIds.length
    ? ((await CandidateModel.find({ candidateId: { $in: candidateIds } }).select({
        candidateId: 1,
        centerId: 1,
        dateOfBirth: 1,
        fullName: 1,
        mobileNumber: 1,
        programId: 1,
        registrationMode: 1,
        sidhCandidateId: 1,
        syncState: 1,
        trainingStatus: 1,
      })) as ServiceCandidate[])
    : [];

  const candidateMap = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));
  return {
    batchCandidates,
    candidates,
    serialized: batchCandidates.map((item) => serializeBatchCandidate(item, candidateMap.get(item.candidateId))),
  };
}

/** Saves how many learners the batch has. Counts again after writing, in case someone else changed the list meanwhile. */
async function refreshBatchCandidateCount(batchId: string, actorUserId: string) {
  let candidateCount = -1;
  let current = await BatchCandidateModel.countDocuments({ batchId });
  while (current !== candidateCount) {
    candidateCount = current;
    await BatchModel.updateOne({ batchId }, { $set: { candidateCount, updatedByUserId: actorUserId } });
    current = await BatchCandidateModel.countDocuments({ batchId });
  }
}

/** Refuses changes to a batch's learners when SIDH would not follow them. Returns nothing when the change is fine. */
export async function assertRosterCanChange(batch: Pick<ServiceBatch, "batchId" | "status">, change: "add" | "remove") {
  const syncState = await ensureBatchSyncState(batch.batchId);
  const enrollment = syncState.enrollmentSync;

  // Queued with a time set means the full list is about to be sent, or sent again.
  const waitingToSend = enrollment?.status === "queued" && Boolean(enrollment.nextRunAt);
  if (isPushRunning(enrollment) || waitingToSend) {
    throw new ApiError(
      409,
      "ENROLLMENT_PUSH_IN_PROGRESS",
      "This batch's learners are being enrolled on NSDC_SIDH right now. Wait for it to finish, then change the list.",
    );
  }
  // If SIDH took the list and it changes here, the two can never be matched again.
  if (listUnsettledEnrollments(enrollment?.attempts).length > 0) {
    throw new ApiError(
      409,
      "ENROLLMENT_UNCONFIRMED",
      "NSDC_SIDH gave no clear answer when this list was sent, so it may already hold these learners. Push the enrollment again first; that settles it. Then change the list.",
    );
  }

  if (change === "add") {
    if (batch.status === "cancelled" || syncState.batchSync?.remoteStatus === "cancelled") {
      throw new ApiError(409, "REMOTE_BATCH_CANCELLED", "This batch is cancelled, so learners cannot be added to it");
    }
    const enrolled = await BatchCandidateModel.findOne({
      batchId: batch.batchId,
      enrolledAt: { $ne: null },
      enrollmentStatus: { $ne: "cancelled" },
    }).select({ batchCandidateId: 1 });
    if (enrolled) {
      throw new ApiError(409, "SIDH_BATCH_ALREADY_ENROLLED", BATCH_ALREADY_ENROLLED_MESSAGE);
    }
  }
}

/** After learners leave a batch, messages about the old list no longer apply. */
async function resetEnrollmentStateAfterRemoval(batch: ServiceBatch) {
  const [syncState, roster] = await Promise.all([ensureBatchSyncState(batch.batchId), loadActiveEnrollmentRoster(batch.batchId)]);
  const remaining = roster ?? [];
  const everyoneEnrolled = remaining.length > 0 && remaining.every((membership) => isEnrolledOnSidh(membership));

  if (!everyoneEnrolled && remaining.some((membership) => isEnrolledOnSidh(membership))) {
    return;
  }

  if (!everyoneEnrolled) {
    await updateMemberships(remaining, {
      enrollmentStatus: "not_enrolled",
      lastEnrollmentFailureCode: null,
      lastEnrollmentFailureMessage: null,
    });
  }
  await writePushState(syncState, "enrollmentSync", {
    ...plainSyncState(syncState.enrollmentSync),
    lastFailureCode: null,
    lastFailureMessage: null,
    lockId: null,
    lockedAt: null,
    nextRunAt: null,
    status: everyoneEnrolled ? "synced" : "not_synced",
  });
}

type BatchAssignmentContext = Pick<ServiceBatch, "batchId" | "batchSize" | "centerId" | "courseId" | "endDate" | "startDate">;

type BatchAssignmentCourse = Awaited<ReturnType<typeof ensureCourse>>;

type BatchAssignmentEvaluationContext = {
  conflictingBatches: Map<string, ConflictingBatch>;
  existingBatchCandidateIds: Set<string>;
  /** NSDC_SIDH IDs already taken in the batch; SIDH counts one ID once, so a second holder is refused. */
  sidhIdHolders?: Map<string, SidhIdHolder>;
};

/** Who holds each NSDC_SIDH ID among the batch's current learners. */
export async function loadBatchSidhIdHolders(batchId: string) {
  const members = (await BatchCandidateModel.find({ batchId, enrollmentStatus: { $ne: "cancelled" } }).select({
    candidateId: 1,
  })) as Array<{ candidateId: string }>;
  const holders = new Map<string, SidhIdHolder>();
  if (members.length === 0) {
    return holders;
  }

  const learners = (await CandidateModel.find({ candidateId: { $in: members.map((member) => member.candidateId) } }).select({
    candidateId: 1,
    fullName: 1,
    mobileNumber: 1,
    sidhCandidateId: 1,
  })) as SidhIdHolder[];
  for (const learner of learners ?? []) {
    rememberSidhIdHolder(holders, learner);
  }
  return holders;
}

/** Records a learner as holding their NSDC_SIDH ID in the batch being built. */
export function rememberSidhIdHolder(holders: Map<string, SidhIdHolder> | undefined, learner: SidhIdHolder) {
  const id = normalizeSidhCandidateId(learner.sidhCandidateId);
  if (holders && id && !holders.has(id)) {
    holders.set(id, learner);
  }
}

export type BatchAssignmentEvaluation = {
  errors: Array<{ field?: string | null; message: string }>;
  status: "duplicate" | "invalid" | "valid";
};

export type ConflictingBatch = { batchCode: string; batchName?: string | null; endDate: Date; startDate: Date };

/**
 * Learners who cannot join this batch because of another one: it has not ended yet, or it is on the
 * same days. Batches are often entered after the training, so past days count as well.
 */
export async function loadConflictingBatches(batch: BatchAssignmentContext, options: { onlySameDays?: boolean } = {}) {
  const currentUtcDay = new Date();
  currentUtcDay.setUTCHours(0, 0, 0, 0);
  const sameDays = { endDate: { $gte: batch.startDate }, startDate: { $lte: batch.endDate } };

  const otherBatches = (await BatchModel.find({
    $or: options.onlySameDays ? [sameDays] : [{ endDate: { $gte: currentUtcDay } }, sameDays],
    batchId: { $ne: batch.batchId },
    status: { $ne: "cancelled" },
  }).select({ batchCode: 1, batchId: 1, batchName: 1, endDate: 1, startDate: 1 })) as Array<ConflictingBatch & { batchId: string }>;

  const conflicts = new Map<string, ConflictingBatch>();
  if (otherBatches.length === 0) {
    return conflicts;
  }

  const byId = new Map(otherBatches.map((item) => [item.batchId, item]));
  const memberships = (await BatchCandidateModel.find({
    batchId: { $in: [...byId.keys()] },
    enrollmentStatus: { $ne: "cancelled" },
  }).select({ batchId: 1, candidateId: 1 })) as Array<{ batchId: string; candidateId: string }>;
  for (const membership of memberships) {
    conflicts.set(membership.candidateId, byId.get(membership.batchId)!);
  }
  return conflicts;
}

export async function listConflictingCandidateIdsForBatch(batch: BatchAssignmentContext) {
  return [...(await loadConflictingBatches(batch)).keys()];
}

function describeConflict({ batchCode, batchName, endDate, startDate }: ConflictingBatch) {
  const name = batchName?.trim() || batchCode;
  return `Learner is already in batch "${name}" (${formatUserDate(startDate)} to ${formatUserDate(endDate)}). A learner can be in only one batch at a time.`;
}

export function evaluateCandidateBatchAssignment(
  batch: BatchAssignmentContext,
  course: Pick<BatchAssignmentCourse, "minimumAge" | "programIds">,
  candidate: ServiceCandidate,
  context: BatchAssignmentEvaluationContext,
): BatchAssignmentEvaluation {
  if (context.existingBatchCandidateIds.has(candidate.candidateId)) {
    return {
      status: "duplicate",
      errors: [{ message: "Learner is already in this batch" }],
    };
  }

  const errors: Array<{ field?: string | null; message: string }> = [];

  if (!candidate.sidhCandidateId) {
    errors.push({
      field: "sidhCandidateId",
      message: "Learner must have a verified SIDH candidate ID before batch assignment",
    });
  }

  const candidateSyncStatus = candidate.syncState?.status ?? (candidate.registrationMode === "existing_sidh_link" ? "linked" : null);
  if (candidateSyncStatus && !["linked", "synced"].includes(candidateSyncStatus)) {
    errors.push({
      field: "syncState.status",
      message: "Learner must be verified on SIDH before batch assignment",
    });
  }

  if (
    batch.centerId !== UNASSIGNED_CENTER_ID &&
    candidate.centerId !== batch.centerId &&
    !isSyntheticCandidateCenterId(candidate.centerId)
  ) {
    errors.push({
      field: "centerId",
      message: "Learner is assigned to a different training center",
    });
  }

  const age = calculateAge(candidate.dateOfBirth, batch.startDate);
  if (age < course.minimumAge) {
    errors.push({
      field: "dateOfBirth",
      message: "Learner does not satisfy the course minimum age",
    });
  }

  // Candidate.programId often stores SIDH registration labels (e.g. "NSQF School"),
  // while course.programIds are internal program masters (prg_*). Only compare when both use internal IDs.
  if (
    (course.programIds ?? []).length > 0 &&
    isInternalProgramId(candidate.programId) &&
    !(course.programIds ?? []).includes(candidate.programId)
  ) {
    errors.push({
      field: "programId",
      message: "Learner is not aligned to the batch course program mapping",
    });
  }

  const conflict = context.conflictingBatches.get(candidate.candidateId);
  if (conflict) {
    errors.push({ field: "candidateId", message: describeConflict(conflict) });
  }

  const sidhIdHolder = context.sidhIdHolders?.get(normalizeSidhCandidateId(candidate.sidhCandidateId));
  if (sidhIdHolder && sidhIdHolder.candidateId !== candidate.candidateId) {
    errors.push({
      field: "sidhCandidateId",
      message: describeSharedSidhIdOnAssignment(candidate, sidhIdHolder),
    });
  }

  if (errors.length > 0) {
    return { status: "invalid", errors };
  }

  return { status: "valid", errors: [] };
}

const batchFullError = (batchCapacity: number, learnerCount: number) =>
  new ApiError(400, "BATCH_SIZE_EXCEEDED", `This batch has ${batchCapacity} seats and ${learnerCount} are taken, so not all of these learners fit`);

/** Enough to act on; a message naming 1,000 learners is of no use to anyone. */
const firstTen = (problems: Array<{ field?: string; message: string }>) => [
  ...problems.slice(0, 10).map(({ field, message }) => ({ field, message })),
  ...(problems.length > 10 ? [{ message: `and ${problems.length - 10} more` }] : []),
];

/**
 * Refuses a change to a batch that its learners do not fit: fewer seats than learners, or a course,
 * center or dates that rule some of them out. NSDC_SIDH would refuse the whole list later.
 */
async function assertRosterFits(batch: ServiceBatch, next: BatchAssignmentContext & { batchSize: number }) {
  const { batchCandidates, candidates } = await loadBatchRoster(batch.batchId);
  if (batchCandidates.length === 0) {
    return;
  }
  if (batchCandidates.length > next.batchSize) {
    throw new ApiError(
      409,
      "BATCH_SIZE_BELOW_LEARNERS",
      `This batch has ${batchCandidates.length} learners, so its size cannot be ${next.batchSize}. Remove learners first, or keep a size of at least ${batchCandidates.length}.`,
    );
  }

  const unchanged =
    next.courseId === batch.courseId &&
    next.centerId === batch.centerId &&
    next.startDate.getTime() === batch.startDate.getTime() &&
    next.endDate.getTime() === batch.endDate.getTime();
  if (unchanged) {
    return;
  }

  const checkAgainst = async (context: BatchAssignmentContext) => {
    const [course, conflictingBatches] = await Promise.all([ensureCourse(context.courseId), loadConflictingBatches(context, { onlySameDays: true })]);
    return (candidate: ServiceCandidate) =>
      evaluateCandidateBatchAssignment(context, course, candidate, { conflictingBatches, existingBatchCandidateIds: new Set() }).errors.map((error) => error.message);
  };
  const [problemsNow, problemsNext] = await Promise.all([checkAgainst(batch), checkAgainst(next)]);
  const problems = candidates.flatMap((candidate) => {
    // What was already so before this change is no reason to refuse it.
    const known = new Set(problemsNow(candidate));
    const added = problemsNext(candidate).filter((message) => !known.has(message));
    return added.length > 0 ? [{ field: candidate.candidateId, message: `${candidate.fullName ?? candidate.candidateId}: ${added.join("; ")}` }] : [];
  });
  if (problems.length > 0) {
    throw new ApiError(
      409,
      "BATCH_LEARNERS_DO_NOT_FIT",
      `${problems.length} of the ${candidates.length} learners do not fit the changed batch. Remove them from the batch first, or keep the course, center and dates`,
      firstTen(problems),
    );
  }
}

async function validateCandidateAssignments(batch: BatchAssignmentContext, candidateIds: string[]) {
  const uniqueCandidateIds = [...new Set(candidateIds.map((candidateId) => normalizeString(candidateId)).filter(Boolean))];

  if (uniqueCandidateIds.length === 0) {
    throw new ApiError(400, "CANDIDATE_REQUIRED", "At least one candidate is required");
  }

  const course = await ensureCourse(batch.courseId);
  const existingBatchCandidates = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  const existingIds = new Set(existingBatchCandidates.map((item) => item.candidateId));
  const incomingIds = uniqueCandidateIds.filter((candidateId) => !existingIds.has(candidateId));

  const batchCapacity = resolveBatchSize(batch.batchSize);
  if ((existingIds.size + incomingIds.length) > batchCapacity) {
    throw batchFullError(batchCapacity, existingIds.size);
  }

  const candidates = (await CandidateModel.find({ candidateId: { $in: incomingIds } }).select({
    candidateId: 1,
    centerId: 1,
    dateOfBirth: 1,
    fullName: 1,
    mobileNumber: 1,
    programId: 1,
    registrationMode: 1,
    sidhCandidateId: 1,
    syncState: 1,
    trainingStatus: 1,
  })) as ServiceCandidate[];

  if (candidates.length !== incomingIds.length) {
    throw new ApiError(400, "CANDIDATE_NOT_FOUND", "One or more candidates do not exist");
  }

  const evaluationContext: BatchAssignmentEvaluationContext = {
    conflictingBatches: await loadConflictingBatches(batch),
    existingBatchCandidateIds: existingIds,
    sidhIdHolders: await loadBatchSidhIdHolders(batch.batchId),
  };

  // Everyone who does not fit is named at once, not one per try.
  const refusals: Array<{ code: string; field: string; message: string; status: number }> = [];
  for (const candidate of candidates) {
    const evaluation = evaluateCandidateBatchAssignment(batch, course, candidate, evaluationContext);

    if (evaluation.status === "invalid") {
      const sharedIdError = evaluation.errors.find((error) => error.field === "sidhCandidateId" && candidate.sidhCandidateId);
      if (sharedIdError) {
        refusals.push({ code: "DUPLICATE_SIDH_ID_IN_BATCH", field: candidate.candidateId, message: sharedIdError.message, status: 409 });
        continue;
      }

      const firstError = evaluation.errors[0];
      const code =
        firstError?.field === "sidhCandidateId" || firstError?.field === "syncState.status"
          ? "CANDIDATE_NOT_VERIFIED_FOR_SIDH"
          : firstError?.field === "centerId"
            ? "CANDIDATE_CENTER_MISMATCH"
            : firstError?.field === "dateOfBirth"
              ? "CANDIDATE_MINIMUM_AGE"
              : firstError?.field === "programId"
                ? "CANDIDATE_PROGRAM_MISMATCH"
                : firstError?.field === "candidateId"
                  ? "CANDIDATE_BATCH_OVERLAP"
                  : "CANDIDATE_ASSIGNMENT_INVALID";

      refusals.push({ code, field: candidate.candidateId, message: `${candidate.fullName ?? candidate.candidateId}: ${evaluation.errors.map((error) => error.message).join("; ")}`, status: 400 });
      continue;
    }

    // Two learners picked together with the same ID are caught too.
    rememberSidhIdHolder(evaluationContext.sidhIdHolders, candidate);
  }

  const [first] = refusals;
  if (refusals.length === 1) {
    throw new ApiError(first.status, first.code, first.message);
  }
  if (first) {
    throw new ApiError(first.status, first.code, `${refusals.length} learners cannot join this batch, so nobody was added`, firstTen(refusals));
  }
  return candidates;
}

const buildBatchCandidateRows = (batchId: string, actorUserId: string, candidates: ServiceCandidate[]) =>
  candidates.map((candidate) => ({
    addedByUserId: actorUserId,
    batchCandidateId: createPrefixedId("batc"),
    batchId,
    candidateId: candidate.candidateId,
    programId: toCandidateProgram(candidate.programId),
  }));

/**
 * Saves learners into a batch and looks once more afterwards. Two people can add at the same moment,
 * each seeing free seats and free learners; whoever then finds a problem takes only their own rows back.
 */
async function insertLearnersOrUndo(batch: ServiceBatch, actorUserId: string, candidates: ServiceCandidate[]) {
  if (candidates.length === 0) {
    return;
  }
  const rows = buildBatchCandidateRows(batch.batchId, actorUserId, candidates);
  const capacity = resolveBatchSize(batch.batchSize);
  let problem: unknown = null;

  try {
    await BatchCandidateModel.insertMany(rows, { ordered: false });
    const [learnerCount, conflicts] = await Promise.all([BatchCandidateModel.countDocuments({ batchId: batch.batchId }), loadConflictingBatches(batch)]);
    const clashing = candidates.find((candidate) => conflicts.has(candidate.candidateId));
    if (learnerCount > capacity) {
      problem = batchFullError(capacity, learnerCount - rows.length);
    } else if (clashing) {
      problem = new ApiError(409, "LEARNER_IN_OTHER_BATCH", `${clashing.fullName}: ${describeConflict(conflicts.get(clashing.candidateId)!)}`);
    }
  } catch (error) {
    problem =
      (error as { code?: number }).code === 11000
        ? new ApiError(409, "BATCH_LEARNERS_CHANGED", "Someone else changed this batch's learners at the same moment. Nothing was added; reload the page and try again.")
        : error;
  }

  if (problem) {
    await BatchCandidateModel.deleteMany({ batchCandidateId: { $in: rows.map((row) => row.batchCandidateId) }, enrolledAt: null });
    await refreshBatchCandidateCount(batch.batchId, actorUserId);
    throw problem;
  }
}

async function upsertDailySessions(batchId: string, affectedDates: Date[], sourceUploadId: string) {
  const uniqueDateKeys = [...new Set(affectedDates.map((date) => date.toISOString().slice(0, 10)))];

  for (const dateKey of uniqueDateKeys) {
    const sessionDate = parseDate(dateKey);
    const expectedCandidateCount = await BatchCandidateModel.countDocuments({ batchId });
    const records = (await AttendanceRecordModel.find({ batchId, attendanceDate: sessionDate }).select({ attendanceStatus: 1 })) as Array<{
      attendanceStatus: "present" | "absent";
    }>;
    const presentCount = records.filter((record) => record.attendanceStatus === "present").length;
    const absentCount = records.filter((record) => record.attendanceStatus === "absent").length;

    await BatchDailySessionModel.updateOne(
      { batchId, sessionDate },
      {
        $set: {
          absentCount,
          committedAt: new Date(),
          expectedCandidateCount,
          presentCount,
          sourceUploadId,
        },
        $setOnInsert: {
          batchDailySessionId: createPrefixedId("bds"),
        },
      },
      { upsert: true },
    );
  }
}

function normalizeAttendanceHeader(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function getAttendanceCellValue(row: Record<string, unknown>, aliases: string[]) {
  const entry = Object.entries(row).find(([key]) => aliases.includes(normalizeAttendanceHeader(key)));
  return entry?.[1];
}

function parseExcelDate(value: unknown) {
  if (typeof value === "number") {
    const parsed = excelSerialToDate(value);

    if (!parsed) {
      return "";
    }

    return parseUserDateInput(parsed);
  }

  return parseUserDateInput(value);
}

function normalizeAttendanceStatus(value: unknown) {
  const normalized = normalizeString(String(value ?? "")).toLowerCase();

  if (["present", "p", "yes", "1"].includes(normalized)) {
    return "present" as const;
  }

  if (["absent", "a", "no", "0"].includes(normalized)) {
    return "absent" as const;
  }

  return null;
}

function normalizeTrainingStatus(value: unknown) {
  const normalized = normalizeString(String(value ?? "")).toLowerCase();

  if (["ongoing", "active"].includes(normalized)) {
    return "ongoing" as const;
  }

  if (["completed", "complete"].includes(normalized)) {
    return "completed" as const;
  }

  if (["dropout", "dropped", "drop_out"].includes(normalized)) {
    return "dropout" as const;
  }

  return null;
}

async function loadBatchWithScope(actor: AuthSession, batchId: string) {
  const batch = await getBatchOrThrow(batchId);
  resolveScopedCenterFilter(actor, batch.centerId);
  return batch;
}

const MAX_STORED_ATTEMPTS = 20;

function setAttempt(state: QueuedSyncState, attempt: SyncAttempt) {
  state.attempts = [...(state.attempts ?? []), attempt].slice(-MAX_STORED_ATTEMPTS);
}

/**
 * True while a worker is talking to SIDH about this batch. Starting a second push now would send it
 * twice. A worker that died is noticed by the reconciler, which puts the push back in the queue.
 */
function isPushRunning(state: QueuedSyncState | null | undefined) {
  return state?.status === "processing";
}

/**
 * SIDH has this learner in the batch. From then on nothing here may take that back: not a failed
 * push, not a retry, not the Remove button. Only a batch cancelled on SIDH releases its learners.
 */
function isEnrolledOnSidh(member: Pick<ServiceBatchCandidate, "enrolledAt" | "enrollmentStatus">) {
  return member.enrollmentStatus !== "cancelled" && (member.enrollmentStatus === "synced" || Boolean(member.enrolledAt));
}

/** The reply that means the batch's one enrollment has been used up, as opposed to any other "already". */
function isBatchAlreadyEnrolledReply(message: string) {
  return /already has candidates|cannot enroll more/i.test(message);
}

const BATCH_ALREADY_ENROLLED_MESSAGE =
  "NSDC_SIDH has already enrolled this batch and takes one enrollment per batch, so no more learners can be added to it.";

function updateLastAttempt(state: QueuedSyncState, patch: Partial<SyncAttempt>) {
  const attempts = [...(state.attempts ?? [])];
  const lastAttempt = attempts.at(-1);

  if (!lastAttempt) {
    return;
  }

  Object.assign(lastAttempt, patch);
  state.attempts = attempts;
}

async function validateBatchSyncEligibility(batch: ServiceBatch) {
  ensureCenterAssignedForSync(batch.centerId, batch.syncEnabled);

  if (!isValidBatchFee(batch.fee)) {
    throw new ApiError(400, "BATCH_FEE_INVALID", BATCH_FEE_MIN_ERROR);
  }

  return validateBatchMasterData({
    centerId: batch.centerId,
    courseId: batch.courseId,
    endDate: batch.endDate,
    schemeId: batch.schemeId,
    startDate: batch.startDate,
    syncEnabled: batch.syncEnabled,
  });
}

async function validateEnrollmentEligibility(
  batch: ServiceBatch,
  selectedBatchCandidates?: ServiceBatchCandidate[],
  options: { requireSidhCandidateIds?: boolean } = {},
) {
  const syncState = await ensureBatchSyncState(batch.batchId);
  const effectiveSidhBatchId = batch.sidhBatchId ?? syncState.sidhBatchId ?? null;
  const requireSidhCandidateIds = options.requireSidhCandidateIds ?? true;

  if (!effectiveSidhBatchId) {
    throw new ApiError(400, "BATCH_NOT_SYNCED", "Batch must have a SIDH batch ID before enrollment sync");
  }

  if (syncState.batchSync?.remoteStatus === "cancelled") {
    throw new ApiError(409, "REMOTE_BATCH_CANCELLED", "The remote batch is cancelled and cannot accept enrollment");
  }

  const batchCandidates = selectedBatchCandidates ?? ((await BatchCandidateModel.find({ batchId: batch.batchId })) as ServiceBatchCandidate[]);
  const candidateIds = batchCandidates.map((item) => item.candidateId);
  const candidates = candidateIds.length
    ? ((await CandidateModel.find({ candidateId: { $in: candidateIds } }).select({
        candidateId: 1,
        fullName: 1,
        mobileNumber: 1,
        registrationMode: 1,
        sidhCandidateId: 1,
      })) as Array<{
        candidateId: string;
        fullName?: string | null;
        mobileNumber?: string | null;
        registrationMode: string;
        sidhCandidateId?: string | null;
      }>)
    : [];
  const candidateMap = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));

  for (const batchCandidate of batchCandidates) {
    const candidate = candidateMap.get(batchCandidate.candidateId);

    if (!candidate) {
      throw new ApiError(400, "CANDIDATE_NOT_FOUND", `Candidate ${batchCandidate.candidateId} could not be loaded for enrollment sync`);
    }

    if (requireSidhCandidateIds && !candidate.sidhCandidateId) {
      throw new ApiError(
        400,
        "CANDIDATE_NOT_SYNCED",
        `Candidate ${candidate.candidateId} must have a SIDH candidate ID before enrollment sync`,
      );
    }
  }

  return {
    batchCandidates,
    candidateMap,
    syncState,
  };
}

export async function createBatch(actor: AuthSession, input: CreateBatchInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  try {
    assertValidBatchFee(input.fee);
  } catch (error) {
    throw new ApiError(400, "BATCH_FEE_INVALID", error instanceof Error ? error.message : BATCH_FEE_MIN_ERROR);
  }

  const centerId = normalizeString(input.centerId) || UNASSIGNED_CENTER_ID;
  const hasAssignedCenter = centerId !== UNASSIGNED_CENTER_ID;
  ensureCenterAssignedForSync(centerId, input.syncEnabled);

  if (hasAssignedCenter) {
    resolveScopedCenterFilter(actor, centerId);
  }

  const startDate = parseDate(input.startDate);
  const endDate = parseDate(input.endDate);
  const assessmentDate = input.assessmentDate ? parseDate(input.assessmentDate) : null;
  if (hasAssignedCenter) {
    await validateBatchMasterData({
      centerId,
      courseId: input.courseId,
      endDate,
      schemeId: input.schemeId,
      startDate,
      syncEnabled: input.syncEnabled,
    });
  } else {
    await Promise.all([ensureCourse(input.courseId), ensureScheme(input.schemeId)]);
  }

  const existingBatch = await BatchModel.findOne({ batchCode: normalizeString(input.batchCode) }).select({ batchId: 1 });
  if (existingBatch) {
    throw new ApiError(409, "BATCH_EXISTS", "A batch with this code already exists");
  }

  const batchId = createPrefixedId("bat");
  const validatedCandidates = input.candidateIds.length
    ? await validateCandidateAssignments(
        {
          batchId,
          batchSize: input.batchSize,
          centerId,
          courseId: input.courseId,
          endDate,
          startDate,
        },
        input.candidateIds,
      )
    : [];

  const course = await ensureCourse(input.courseId);
  const scheme = await ensureScheme(input.schemeId);
  const program = course.programIds?.[0]
    ? ((await ProgramModel.findOne({ programId: course.programIds[0] }).select({
        assessmentMode: 1,
        batchCategoryType: 1,
        batchType: 1,
        createdSource: 1,
        feePaidBy: 1,
        name: 1,
        programId: 1,
        skillingCategoryId: 1,
        skillingCategoryName: 1,
        skillingCategoryScheme: 1,
      })) as ServiceProgram | null)
    : null;

  const sidhFields = resolveSidhBatchFieldSelection({
    batch: {
      assessmentMode: input.assessmentMode,
      batchType: input.batchType,
      categoryType: input.categoryType,
      createdSource: input.createdSource,
      feePaidBy: input.feePaidBy,
      tpId: input.tpId,
    },
    configuredTpId: getSidhBatchContext().tpId,
    course,
    program,
    scheme,
  });

  if (input.syncEnabled && !sidhFields.tpId) {
    throw new ApiError(400, "SIDH_TP_ID_REQUIRED", "SIDH TP ID is required when batch sync is enabled");
  }

  const batch = (await BatchModel.create({
    assessmentDate,
    assessmentEligibilityThreshold: input.assessmentEligibilityThreshold,
    allowAssessmentBeforeBatchEnd: input.allowAssessmentBeforeBatchEnd,
    allowCandidateOverlap: input.allowCandidateOverlap,
    batchCode: normalizeString(input.batchCode),
    batchId,
    batchName: normalizeString(input.batchName) || null,
    batchSize: input.batchSize,
    candidateCount: validatedCandidates.length,
    centerId,
    courseId: input.courseId,
    createdByUserId: actor.user.id,
    endDate,
    endTime: input.endTime,
    fee: input.fee,
    schemeId: input.schemeId,
    sidhAssessmentMode: sidhFields.assessmentMode,
    sidhBatchType: sidhFields.batchType,
    sidhCategoryType: sidhFields.categoryType,
    sidhCreatedSource: sidhFields.createdSource,
    sidhFeePaidBy: sidhFields.feePaidBy,
    sidhTpId: sidhFields.tpId || null,
    startDate,
    startTime: input.startTime,
    status: input.status,
    syncEnabled: input.syncEnabled,
    trainingHoursPerDay: input.trainingHoursPerDay,
    updatedByUserId: actor.user.id,
  })) as ServiceBatch;

  if (validatedCandidates.length > 0) {
    await BatchCandidateModel.insertMany(buildBatchCandidateRows(batch.batchId, actor.user.id, validatedCandidates), { ordered: true });
  }

  await ensureBatchSyncState(batch.batchId, actor.user.id);

  await writeAuditLog({
    action: "batch.created",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: {
      batchCode: batch.batchCode,
      centerId: batch.centerId,
      courseId: batch.courseId,
      schemeId: batch.schemeId,
    },
    requestId,
  });

  await bustDashboardCaches();

  return getBatch(actor, batch.batchId);
}

async function ensureBatchEditable(batch: ServiceBatch) {
  if (batch.sidhBatchId) {
    throw new ApiError(409, "BATCH_ALREADY_SYNCED", "This batch is already synced to SIDH and cannot be edited");
  }

  const syncState = await ensureBatchSyncState(batch.batchId);
  const syncStatus = syncState.batchSync?.status ?? "not_synced";
  const effectiveSidhBatchId = batch.sidhBatchId ?? syncState.sidhBatchId ?? null;

  // Incomplete "synced" without a SIDH ID must remain editable so operators can fix and re-push.
  if (syncStatus === "synced" && !effectiveSidhBatchId) {
    return;
  }

  if (["synced", "queued", "processing"].includes(syncStatus)) {
    throw new ApiError(
      409,
      "BATCH_SYNC_IN_PROGRESS",
      syncStatus === "synced"
        ? "This batch is already synced to SIDH and cannot be edited"
        : "This batch is currently syncing to SIDH. Wait for the push to finish before editing",
    );
  }
}

export async function updateBatch(actor: AuthSession, batchId: string, input: UpdateBatchInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  if (input.fee !== undefined) {
    try {
      assertValidBatchFee(input.fee);
    } catch (error) {
      throw new ApiError(400, "BATCH_FEE_INVALID", error instanceof Error ? error.message : BATCH_FEE_MIN_ERROR);
    }
  }

  const batch = await loadBatchWithScope(actor, batchId);
  await ensureBatchEditable(batch);

  const nextStartDate = input.startDate ? parseDate(input.startDate) : batch.startDate;
  const nextEndDate = input.endDate ? parseDate(input.endDate) : batch.endDate;
  const nextAssessmentDate = input.assessmentDate ? parseDate(input.assessmentDate) : batch.assessmentDate ?? null;
  const nextCenterId = input.centerId ?? batch.centerId;
  const nextCourseId = input.courseId ?? batch.courseId;
  const nextSchemeId = input.schemeId ?? batch.schemeId;
  const nextSyncEnabled = input.syncEnabled ?? batch.syncEnabled;

  ensureCenterAssignedForSync(nextCenterId, nextSyncEnabled);
  resolveScopedCenterFilter(actor, nextCenterId);
  await validateBatchMasterData({
    centerId: nextCenterId,
    courseId: nextCourseId,
    endDate: nextEndDate,
    schemeId: nextSchemeId,
    startDate: nextStartDate,
    syncEnabled: nextSyncEnabled,
  });
  await assertRosterFits(batch, {
    batchId: batch.batchId,
    batchSize: resolveBatchSize(input.batchSize ?? batch.batchSize),
    centerId: nextCenterId,
    courseId: nextCourseId,
    endDate: nextEndDate,
    startDate: nextStartDate,
  });

  if (input.batchCode && normalizeString(input.batchCode) !== batch.batchCode) {
    const existingBatch = await BatchModel.findOne({ batchCode: normalizeString(input.batchCode) }).select({ batchId: 1 });
    if (existingBatch) {
      throw new ApiError(409, "BATCH_EXISTS", "A batch with this code already exists");
    }
  }

  if (input.batchCode !== undefined) {
    batch.batchCode = normalizeString(input.batchCode);
  }
  if (input.batchName !== undefined) {
    batch.batchName = normalizeString(input.batchName) || null;
  }
  if (input.batchSize !== undefined) {
    batch.batchSize = input.batchSize;
  }
  if (input.courseId !== undefined) {
    batch.courseId = input.courseId;
  }
  if (input.schemeId !== undefined) {
    batch.schemeId = input.schemeId;
  }
  if (input.centerId !== undefined) {
    batch.centerId = input.centerId;
  }
  if (input.startDate !== undefined) {
    batch.startDate = nextStartDate;
  }
  if (input.endDate !== undefined) {
    batch.endDate = nextEndDate;
  }
  if (input.assessmentDate !== undefined) {
    batch.assessmentDate = nextAssessmentDate;
  }
  if (input.startTime !== undefined) {
    batch.startTime = input.startTime;
  }
  if (input.endTime !== undefined) {
    batch.endTime = input.endTime;
  }
  if (input.trainingHoursPerDay !== undefined) {
    batch.trainingHoursPerDay = input.trainingHoursPerDay;
  }
  if (input.fee !== undefined) {
    batch.fee = input.fee;
  }
  if (input.status !== undefined) {
    batch.status = input.status;
  }
  if (input.syncEnabled !== undefined) {
    batch.syncEnabled = input.syncEnabled;
  }
  if (input.allowAssessmentBeforeBatchEnd !== undefined) {
    batch.allowAssessmentBeforeBatchEnd = input.allowAssessmentBeforeBatchEnd;
  }
  if (input.allowCandidateOverlap !== undefined) {
    batch.allowCandidateOverlap = input.allowCandidateOverlap;
  }
  if (input.assessmentEligibilityThreshold !== undefined) {
    batch.assessmentEligibilityThreshold = input.assessmentEligibilityThreshold;
  }

  if (
    input.assessmentMode !== undefined ||
    input.batchType !== undefined ||
    input.categoryType !== undefined ||
    input.createdSource !== undefined ||
    input.feePaidBy !== undefined ||
    input.tpId !== undefined
  ) {
    const course = await ensureCourse(batch.courseId);
    const scheme = await ensureScheme(batch.schemeId);
    const program = course.programIds?.[0]
      ? ((await ProgramModel.findOne({ programId: course.programIds[0] }).select({
          assessmentMode: 1,
          batchCategoryType: 1,
          batchType: 1,
          createdSource: 1,
          feePaidBy: 1,
          name: 1,
          programId: 1,
          skillingCategoryId: 1,
          skillingCategoryName: 1,
          skillingCategoryScheme: 1,
        })) as ServiceProgram | null)
      : null;
    const sidhFields = resolveSidhBatchFieldSelection({
      batch: {
        assessmentMode: input.assessmentMode ?? batch.sidhAssessmentMode ?? undefined,
        batchType: input.batchType ?? batch.sidhBatchType ?? undefined,
        categoryType: input.categoryType ?? batch.sidhCategoryType ?? undefined,
        createdSource: input.createdSource ?? batch.sidhCreatedSource ?? undefined,
        feePaidBy: input.feePaidBy ?? batch.sidhFeePaidBy ?? undefined,
        tpId: input.tpId ?? batch.sidhTpId ?? undefined,
      },
      configuredTpId: getSidhBatchContext().tpId,
      course,
      program,
      scheme,
    });

    if (nextSyncEnabled && !sidhFields.tpId) {
      throw new ApiError(400, "SIDH_TP_ID_REQUIRED", "SIDH TP ID is required when batch sync is enabled");
    }

    batch.sidhAssessmentMode = sidhFields.assessmentMode;
    batch.sidhBatchType = sidhFields.batchType;
    batch.sidhCategoryType = sidhFields.categoryType;
    batch.sidhCreatedSource = sidhFields.createdSource;
    batch.sidhFeePaidBy = sidhFields.feePaidBy;
    batch.sidhTpId = sidhFields.tpId || null;
  }

  batch.updatedByUserId = actor.user.id;
  await (batch as never as { save: () => Promise<void> }).save();

  await writeAuditLog({
    action: "batch.updated",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: input,
    requestId,
  });

  await bustDashboardCaches();
  return getBatch(actor, batch.batchId);
}

export async function listBatches(actor: AuthSession, query: BatchListQuery): Promise<PagedList<ReturnType<typeof serializeBatch>>> {
  await connectToDatabase();
  ensureCanReadBatches(actor);

  const scopedCenterFilter = resolveScopedCenterFilter(actor, query.centerId);
  const searchRegex = createSearchRegex(query.search);
  const filter: Record<string, unknown> = {};

  if (scopedCenterFilter) {
    filter.centerId = Array.isArray(scopedCenterFilter) ? { $in: scopedCenterFilter } : scopedCenterFilter;
  }
  if (query.courseId) {
    filter.courseId = query.courseId;
  }
  if (query.schemeId) {
    filter.schemeId = query.schemeId;
  }
  if (query.status) {
    filter.status = query.status;
  }
  if (query.syncEnabled !== undefined) {
    filter.syncEnabled = query.syncEnabled;
  }
  if (searchRegex) {
    filter.$or = [{ batchCode: searchRegex }, { batchName: searchRegex }];
  }

  if (query.syncStatus) {
    const states = (await BatchSyncStateModel.find({ "batchSync.status": query.syncStatus }).select({ batchId: 1 })) as Array<{ batchId: string }>;
    filter.batchId = { $in: states.map((item) => item.batchId) };
  }

  const [items, total] = await Promise.all([
    BatchModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize),
    BatchModel.countDocuments(filter),
  ]);
  const batches = items as ServiceBatch[];
  const syncStates = batches.length
    ? ((await BatchSyncStateModel.find({ batchId: { $in: batches.map((item) => item.batchId) } })) as ServiceBatchSyncState[])
    : [];
  const syncStateMap = new Map(syncStates.map((item) => [item.batchId, item]));
  const [courseMap, enrollmentCountMap] = await Promise.all([
    loadBatchCourseSummaries(batches.map((batch) => batch.courseId)),
    loadBatchEnrollmentCounts(batches.map((batch) => batch.batchId)),
  ]);

  return {
    items: batches.map((batch) =>
      serializeBatch(
        batch,
        syncStateMap.get(batch.batchId),
        undefined,
        courseMap.get(batch.courseId),
        enrollmentCountMap.get(batch.batchId),
      ),
    ),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

export async function getBatch(actor: AuthSession, batchId: string) {
  await connectToDatabase();
  ensureCanReadBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const [syncState, roster, courseMap] = await Promise.all([
    ensureBatchSyncState(batch.batchId),
    loadBatchRoster(batch.batchId, { withCancelled: true }),
    loadBatchCourseSummaries([batch.courseId]),
  ]);

  return serializeBatch(batch, syncState, roster.serialized, courseMap.get(batch.courseId));
}

export async function addCandidatesToBatch(actor: AuthSession, batchId: string, input: AddCandidatesToBatchInput, requestId?: string) {
  const { batch } = await addLearners(actor, batchId, input, requestId);
  return batch;
}

/** Adds learners and says who was really added; those already in the batch are left as they are. */
export async function addLearners(actor: AuthSession, batchId: string, input: AddCandidatesToBatchInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  await assertRosterCanChange(batch, "add");
  const candidates = await validateCandidateAssignments(batch, input.candidateIds);
  const existingMemberships = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  const existingIds = new Set(existingMemberships.map((item) => item.candidateId));
  const incomingCandidates = candidates.filter((candidate) => !existingIds.has(candidate.candidateId));

  await insertLearnersOrUndo(batch, actor.user.id, incomingCandidates);

  if (batch.centerId !== UNASSIGNED_CENTER_ID) {
    const adoptableCandidateIds = incomingCandidates
      .filter((candidate) => isSyntheticCandidateCenterId(candidate.centerId))
      .map((candidate) => candidate.candidateId);

    if (adoptableCandidateIds.length > 0) {
      await CandidateModel.updateMany(
        { candidateId: { $in: adoptableCandidateIds } },
        { $set: { centerId: batch.centerId, updatedByUserId: actor.user.id } },
      );
    }
  }

  await refreshBatchCandidateCount(batch.batchId, actor.user.id);

  await writeAuditLog({
    action: "batch.candidates.added",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { candidateIds: incomingCandidates.map((candidate) => candidate.candidateId) },
    requestId,
  });

  if (incomingCandidates.length > 0) {
    const syncState = await ensureBatchSyncState(batch.batchId);
    const effectiveSidhBatchId = batch.sidhBatchId ?? syncState.sidhBatchId ?? null;

    // The learners are saved at this point. Someone without push rights may add them; the push is then
    // left to someone who has them. A push that cannot start must not make the saved learners look unsaved.
    if (effectiveSidhBatchId && canManageBatchSync(actor.user.roles)) {
      try {
        await queueEnrollmentSync(actor, batch.batchId, { forceResync: false }, requestId);
      } catch (error) {
        console.error(`[SIDH enrollment sync] auto-queue failed for ${batch.batchId}`, error);
      }
    }

    await bustDashboardCaches();
  }

  return { addedIds: incomingCandidates.map((candidate) => candidate.candidateId), batch: await getBatch(actor, batch.batchId) };
}

export async function resolveSidhBatchIdForActor(actor: AuthSession, batchId: string) {
  await connectToDatabase();
  ensureCanReadBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const syncState = await ensureBatchSyncState(batch.batchId);
  const sidhBatchId = batch.sidhBatchId ?? syncState.sidhBatchId ?? null;

  if (!sidhBatchId) {
    throw new ApiError(
      400,
      "BATCH_NOT_SYNCED",
      "Batch must be synced to SIDH before certificates or assessments can be submitted",
    );
  }

  return { batch, sidhBatchId, syncState };
}

const CERTIFICATES_AT_ONCE = 5;
/** Well inside the web server's five minutes, with room for the downloads that are still running. */
const CERTIFICATE_ZIP_TIME_MS = 150_000;

export async function downloadBatchCertificatesZip(
  actor: AuthSession,
  batchId: string,
  input: { candidateIds: string[]; type?: string },
) {
  await connectToDatabase();
  ensureCanProcessBatchSync(actor);

  const { batch, sidhBatchId } = await resolveSidhBatchIdForActor(actor, batchId);
  const roster = await loadBatchRoster(batch.batchId);
  const requestedIds = new Set(input.candidateIds.map((value) => value.trim().toLowerCase()));
  const learners = roster.serialized
    .filter((candidate) => candidate.sidhCandidateId && (requestedIds.has(candidate.sidhCandidateId.toLowerCase()) || requestedIds.has(candidate.candidateId.toLowerCase())))
    .slice(0, MAX_CERTIFICATES_PER_ZIP);

  if (learners.length === 0) {
    throw new ApiError(400, "CERTIFICATE_LEARNERS_MISSING", "No learners with a SIDH candidate ID are available for download");
  }

  const { connector } = getSidhRuntime();
  const stopAt = Date.now() + CERTIFICATE_ZIP_TIME_MS;
  const files = new Map<string, Buffer>();
  const failed: Array<CertificateFailure & { name: string }> = [];
  let ranOutOfTime = false;

  await forEachPooled(learners, CERTIFICATES_AT_ONCE, async (learner) => {
    const sidhCandidateId = learner.sidhCandidateId as string;
    const fail = (message: string) => failed.push({ message, name: learner.candidateName ?? "", sidhCandidateId });
    if (Date.now() > stopAt) {
      ranOutOfTime = true;
      fail("Not tried: NSDC_SIDH is answering too slowly. Download again later");
      return;
    }
    try {
      const result = await connector.downloadCertificate({
        attemptId: createPrefixedId("certdownatt"),
        payload: { batchId: sidhBatchId, candidateId: sidhCandidateId, type: input.type ?? "externalcertificate" },
        syncJobId: createPrefixedId("certdown"),
      });
      files.set(sidhCandidateId, Buffer.from(result.responseBody));
    } catch (error) {
      fail(error instanceof Error ? error.message : "Download failed");
    }
  });

  if (files.size === 0) {
    throw new ApiError(502, ranOutOfTime ? "CERTIFICATE_DOWNLOAD_TOO_SLOW" : "CERTIFICATE_ZIP_EMPTY", failed[0]?.message ?? "Unable to download certificates from SIDH");
  }

  const JSZipModule = await import("jszip");
  const JSZip = JSZipModule.default ?? JSZipModule;
  const zip = new JSZip();
  const usedNames = new Set<string>();
  // In the order of the batch, so two learners with one name always get the same file names.
  for (const learner of learners) {
    const file = files.get(learner.sidhCandidateId as string);
    if (file) {
      zip.file(uniqueCertificateFileName(buildCertificateFileName(learner.candidateName, learner.sidhCandidateId as string), usedNames), file);
    }
  }
  if (failed.length > 0) {
    zip.file(MISSING_CERTIFICATES_FILE, failed.map((failure) => `${failure.name} (${failure.sidhCandidateId}): ${failure.message}`).join("\r\n"));
  }

  return {
    downloadedCount: files.size,
    failed,
    fileName: `${batch.batchCode}_certificates.zip`,
    // Sent piece by piece and uncompressed: a PDF does not get smaller, and a second copy would double the memory.
    zip: toWebStream(zip.generateInternalStream({ compression: "STORE", type: "uint8array" })),
  };
}

function toWebStream(source: JSZipInstance.JSZipStreamHelper<Uint8Array>) {
  return new ReadableStream<Uint8Array>({
    cancel: () => void source.pause(),
    pull: () => void source.resume(),
    start(controller) {
      source
        .on("data", (chunk) => {
          controller.enqueue(chunk);
          if ((controller.desiredSize ?? 0) <= 0) {
            source.pause();
          }
        })
        .on("error", (error) => controller.error(error))
        .on("end", () => controller.close());
    },
  });
}

export async function resolveCertificateDownloadFileName(internalBatchId: string, sidhCandidateId: string) {
  const roster = await loadBatchRoster(internalBatchId);
  const needle = sidhCandidateId.trim().toLowerCase();
  const learner = roster.serialized.find(
    (candidate) =>
      candidate.sidhCandidateId?.toLowerCase() === needle || candidate.candidateId.toLowerCase() === needle,
  );

  return buildCertificateFileName(learner?.candidateName, learner?.sidhCandidateId ?? sidhCandidateId);
}

async function ensureBatchDeletable(batch: ServiceBatch, confirmedNotOnSidh: boolean) {
  const syncState = await ensureBatchSyncState(batch.batchId);

  if (batch.sidhBatchId || syncState.sidhBatchId) {
    throw new ApiError(409, "BATCH_ALREADY_SYNCED", "Synced batches cannot be deleted");
  }
  if (["queued", "processing"].includes(syncState.batchSync?.status ?? "")) {
    throw new ApiError(409, "BATCH_SYNC_IN_PROGRESS", "This batch is currently syncing to SIDH and cannot be deleted yet");
  }
  if (!confirmedNotOnSidh && listUnsettledCreates(syncState.batchSync?.attempts).length > 0) {
    throw new ApiError(409, "SIDH_BATCH_CREATE_UNCONFIRMED", CHECK_PORTAL_FIRST_MESSAGE);
  }
}

export async function deleteBatch(actor: AuthSession, batchId: string, requestId?: string, options: { confirmedNotOnSidh?: boolean } = {}) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  await ensureBatchDeletable(batch, options.confirmedNotOnSidh ?? false);

  // First the push state, and only while nothing runs: without it no worker can start sending this batch.
  const released = await BatchSyncStateModel.deleteOne({
    batchId: batch.batchId,
    "batchSync.status": { $nin: ["queued", "processing"] },
    sidhBatchId: { $in: [null, ""] },
  });
  if (released.deletedCount === 0) {
    throw new ApiError(409, "BATCH_SYNC_IN_PROGRESS", "This batch is currently syncing to SIDH and cannot be deleted yet");
  }

  await Promise.all([
    BatchCandidateModel.deleteMany({ batchId: batch.batchId }),
    AttendanceRecordModel.deleteMany({ batchId: batch.batchId }),
    CandidateTrainingStatusHistoryModel.deleteMany({ batchId: batch.batchId }),
    BatchDailySessionModel.deleteMany({ batchId: batch.batchId }),
    AttendanceUploadModel.deleteMany({ batchId: batch.batchId }),
    BatchEnrollmentJobModel.distinct("enrollmentJobId", { batchId: batch.batchId }).then(async (enrollmentJobIds) => {
      await BatchEnrollmentRowModel.deleteMany({ enrollmentJobId: { $in: enrollmentJobIds } });
      await BatchEnrollmentJobModel.deleteMany({ batchId: batch.batchId });
    }),
    BatchModel.deleteOne({ batchId: batch.batchId }),
  ]);

  await writeAuditLog({
    action: "batch.deleted",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { batchCode: batch.batchCode, ...(options.confirmedNotOnSidh ? { confirmedNotOnSidh: true } : {}) },
    requestId,
  });

  await bustDashboardCaches();
  return { batchId: batch.batchId, deleted: true };
}

export async function removeCandidateFromBatch(actor: AuthSession, batchId: string, candidateId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const batchCandidate = (await BatchCandidateModel.findOne({
    batchId: batch.batchId,
    candidateId: normalizeString(candidateId),
  })) as ServiceBatchCandidate | null;

  if (!batchCandidate) {
    throw new ApiError(404, "BATCH_CANDIDATE_NOT_FOUND", "Candidate is not assigned to the batch");
  }

  if (isEnrolledOnSidh(batchCandidate)) {
    throw new ApiError(
      409,
      "CANDIDATE_ALREADY_ENROLLED",
      "This learner is already enrolled in SIDH and cannot be removed from the batch",
    );
  }
  await assertRosterCanChange(batch, "remove");

  const deleteResult = await BatchCandidateModel.deleteOne({ batchId: batch.batchId, candidateId: normalizeString(candidateId) });

  if (!deleteResult.deletedCount) {
    throw new ApiError(404, "BATCH_CANDIDATE_NOT_FOUND", "Candidate is not assigned to the batch");
  }

  await Promise.all([
    AttendanceRecordModel.deleteMany({ batchId: batch.batchId, candidateId: normalizeString(candidateId) }),
    CandidateTrainingStatusHistoryModel.deleteMany({ batchId: batch.batchId, candidateId: normalizeString(candidateId) }),
  ]);

  await refreshBatchCandidateCount(batch.batchId, actor.user.id);
  await resetEnrollmentStateAfterRemoval(batch);
  await bustDashboardCaches();

  await writeAuditLog({
    action: "batch.candidate.removed",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { candidateId: normalizeString(candidateId) },
    requestId,
  });

  return getBatch(actor, batch.batchId);
}

export async function removeAllCandidatesFromBatch(actor: AuthSession, batchId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  await assertRosterCanChange(batch, "remove");
  const filter = {
    batchId: batch.batchId,
    $or: [{ enrolledAt: null, enrollmentStatus: { $ne: "synced" as const } }, { enrollmentStatus: "cancelled" as const }],
  };
  const removableCandidates = (await BatchCandidateModel.find(filter).select({ candidateId: 1 })) as Array<{ candidateId: string }>;

  if (removableCandidates.length === 0) {
    throw new ApiError(404, "NO_REMOVABLE_CANDIDATES", "No removable learners were found in this batch");
  }

  const candidateIds = removableCandidates.map((candidate) => candidate.candidateId);

  await Promise.all([
    BatchCandidateModel.deleteMany(filter),
    AttendanceRecordModel.deleteMany({ batchId: batch.batchId, candidateId: { $in: candidateIds } }),
    CandidateTrainingStatusHistoryModel.deleteMany({ batchId: batch.batchId, candidateId: { $in: candidateIds } }),
  ]);

  await refreshBatchCandidateCount(batch.batchId, actor.user.id);
  await resetEnrollmentStateAfterRemoval(batch);
  await bustDashboardCaches();

  await writeAuditLog({
    action: "batch.candidates.removed_all",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { candidateIds, removableOnly: Boolean(batch.sidhBatchId) },
    requestId,
  });

  return getBatch(actor, batch.batchId);
}

const CHECK_PORTAL_FIRST_MESSAGE =
  "NSDC_SIDH gave no clear answer when this batch was pushed, so it may already be there. Look for it on the NSDC_SIDH portal first.";

/**
 * Changes a push from outside the worker, unless a worker holds it at this very moment. The check and
 * the write are one database step, so two clicks, or a click and the worker, can never both get through.
 */
async function writePushState(syncState: ServiceBatchSyncState, key: PushKey, next: QueuedSyncState, extra: Record<string, unknown> = {}) {
  const updated = await BatchSyncStateModel.updateOne(
    { batchId: syncState.batchId, [`${key}.status`]: { $ne: "processing" } },
    { $set: { [key]: next, ...extra } },
  );
  if (updated.matchedCount === 0) {
    return false;
  }
  syncState[key] = next;
  return true;
}

export async function queueBatchSync(actor: AuthSession, batchId: string, input: BatchSyncRequestInput, requestId?: string, options: { immediate?: boolean } = {}) {
  await connectToDatabase();
  ensureCanProcessBatchSync(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const syncState = await ensureBatchSyncState(batch.batchId, actor.user.id);
  const currentStatus = syncState.batchSync?.status ?? "not_synced";
  const effectiveSidhBatchId = batch.sidhBatchId ?? syncState.sidhBatchId ?? null;

  // A batch that has a SIDH ID exists there. Creating it again would leave a second one on SIDH that
  // nobody can delete, so this holds even for a forced resync.
  if (effectiveSidhBatchId) {
    if (currentStatus !== "synced" || !batch.sidhBatchId) {
      await saveSidhBatchId(batch, effectiveSidhBatchId, actor.user.id);
      await markPushDone(batch.batchId, "batchSync", syncState.batchSync?.lastSuccessAt ?? new Date());
    }
    return getBatchStatus(actor, batch.batchId);
  }

  // Someone else's click, another tab, or the worker is already creating it.
  if (isPushRunning(syncState.batchSync)) {
    return getBatchStatus(actor, batch.batchId);
  }

  // SIDH creates a batch as often as it is asked, so a person has to look at the portal first.
  const unsettled = listUnsettledCreates(syncState.batchSync?.attempts?.filter((attempt) => attempt.status !== "processing"));
  if (unsettled.length > 0 && !input.confirmedNotOnSidh) {
    throw new ApiError(409, "SIDH_BATCH_CREATE_UNCONFIRMED", CHECK_PORTAL_FIRST_MESSAGE);
  }
  await validateBatchSyncEligibility(batch);

  const lastJobId = createPrefixedId("bsjob");
  const previous = plainSyncState(syncState.batchSync);
  const cleared = new Set(unsettled.map((attempt) => attempt.attemptId));
  const queued = await writePushState(
    syncState,
    "batchSync",
    {
      ...previous,
      attempts: (previous.attempts ?? []).map((attempt) => (cleared.has(attempt.attemptId) ? { ...attempt, outcome: "cleared" as const } : attempt)),
      lastFailureCode: null,
      lastFailureMessage: null,
      lastJobId,
      lockId: null,
      lockedAt: null,
      nextRunAt: new Date(),
      retryCount: 0,
      status: "queued",
    },
    { updatedByUserId: actor.user.id },
  );
  if (!queued) {
    return getBatchStatus(actor, batch.batchId);
  }

  await writeAuditLog({
    action: "batch.sync.queued",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: {
      ...(cleared.size > 0 ? { confirmedNotOnSidh: true } : {}),
      forceResync: input.forceResync,
      jobId: lastJobId,
      previousStatus: currentStatus,
      previousSidhBatchId: effectiveSidhBatchId,
    },
    requestId,
  });

  if (options.immediate) {
    try {
      await processQueuedBatchSyncJobs(actor, { limit: 1, requestId });
    } catch (error) {
      console.error(`[SIDH batch sync] failed to process jobs for ${batch.batchId}`, error);
    }
  } else {
    await notifyBatchSyncQueue().catch((error) => {
      console.error(`[SIDH batch sync] failed to notify worker for ${batch.batchId}`, error);
    });
  }

  return getBatchStatus(actor, batch.batchId);
}

/** Two batches here must never point at one batch on SIDH. The number may be on the batch or only on its sync state. */
async function assertSidhBatchIdUnused(actor: AuthSession, batchId: string, sidhBatchId: string) {
  const elsewhere = { batchId: { $ne: batchId }, sidhBatchId };
  const state = (await BatchSyncStateModel.findOne(elsewhere)) as Pick<ServiceBatchSyncState, "batchId"> | null;
  const other = (await BatchModel.findOne({ $or: [elsewhere, ...(state ? [{ batchId: state.batchId }] : [])] }).select({
    batchCode: 1,
    batchName: 1,
    centerId: 1,
  })) as { batchCode: string; batchName?: string | null; centerId: string } | null;
  if (!other) {
    return;
  }

  const visible = actor.user.roles.includes("platform_admin") || canAccessCenters(actor.user.roles, actor.user.centerIds, [other.centerId]);
  const name = visible ? other.batchName || other.batchCode : "a batch of another training center";
  throw new ApiError(409, "SIDH_BATCH_ID_IN_USE", `SIDH batch ${sidhBatchId} already belongs to ${name}. Check the ID on the NSDC_SIDH portal.`);
}

export async function linkBatchToSidh(
  actor: AuthSession,
  batchId: string,
  input: { sidhBatchId: string | number },
  requestId?: string,
) {
  await connectToDatabase();
  ensureCanProcessBatchSync(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  await validateBatchSyncEligibility(batch);

  const remoteBatchId = String(input.sidhBatchId).trim();
  if (!remoteBatchId) {
    throw new ApiError(400, "SIDH_BATCH_ID_REQUIRED", "SIDH batch ID is required");
  }
  if (!/^\d{4,12}$/.test(remoteBatchId)) {
    throw new ApiError(400, "SIDH_BATCH_ID_INVALID", `"${remoteBatchId}" is not a SIDH batch ID. It is a number, for example 4049550.`);
  }

  const syncState = await ensureBatchSyncState(batch.batchId, actor.user.id);
  const now = new Date();

  const inProgress = () => new ApiError(409, "BATCH_SYNC_IN_PROGRESS", "This batch is being sent to SIDH right now. Wait for it to finish before linking an ID.");
  if (isPushRunning(syncState.batchSync) || isPushRunning(syncState.enrollmentSync)) {
    throw inProgress();
  }

  const currentRemoteId = batch.sidhBatchId ?? syncState.sidhBatchId ?? null;
  if (currentRemoteId && currentRemoteId !== remoteBatchId) {
    throw new ApiError(409, "BATCH_ALREADY_SYNCED", `This batch is already on SIDH as ${currentRemoteId}. Its ID cannot be changed.`);
  }

  await assertSidhBatchIdUnused(actor, batch.batchId, remoteBatchId);

  // One step that also closes the push, so a worker cannot start creating the batch in between.
  const linked = await writePushState(
    syncState,
    "batchSync",
    {
      ...plainSyncState(syncState.batchSync),
      lastAttemptAt: now,
      lastFailureCode: null,
      lastFailureMessage: null,
      lastSuccessAt: now,
      lockId: null,
      lockedAt: null,
      nextRunAt: null,
      remoteStatus: "active",
      retryCount: 0,
      status: "synced",
    },
    { sidhBatchId: remoteBatchId, updatedByUserId: actor.user.id },
  );
  if (!linked) {
    throw inProgress();
  }
  await saveSidhBatchId(batch, remoteBatchId, actor.user.id);

  await writeAuditLog({
    action: "batch.sync.linked",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { remoteBatchId, source: "manual_link" },
    requestId,
  });
  await bustDashboardCaches();

  return getBatchStatus(actor, batch.batchId);
}

export async function queueEnrollmentSync(actor: AuthSession, batchId: string, input: EnrollmentSyncRequestInput, requestId?: string) {
  await connectToDatabase();
  ensureCanProcessBatchSync(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const roster = await loadActiveEnrollmentRoster(batch.batchId);

  if (roster.length === 0) {
    throw new ApiError(400, "BATCH_CANDIDATES_REQUIRED", "Select at least one batch candidate for enrollment sync");
  }

  const { candidateMap, syncState } = await validateEnrollmentEligibility(batch, roster, { requireSidhCandidateIds: false });

  // Another click, another tab, or the worker is already sending it.
  if (isPushRunning(syncState.enrollmentSync)) {
    return getBatchStatus(actor, batch.batchId);
  }

  // SIDH takes one enrollment per batch. Once it has one there is nothing left to send, and the
  // learners it holds must keep their status whatever happens next. Only when an earlier answer is
  // still open can the others be on SIDH as well; the worker finds that out.
  const answerIsOpen = (syncState.enrollmentSync?.attempts ?? []).at(-1)?.status === "processing" || listUnsettledEnrollments(syncState.enrollmentSync?.attempts).length > 0;
  if (!answerIsOpen && roster.some((membership) => isEnrolledOnSidh(membership))) {
    const leftOutCount = await holdLearnersLeftOutOnSidh(roster, BATCH_ALREADY_ENROLLED_MESSAGE, new Date());
    await writePushState(syncState, "enrollmentSync", {
      ...plainSyncState(syncState.enrollmentSync),
      lastFailureCode: leftOutCount > 0 ? "SIDH_BATCH_ALREADY_ENROLLED" : null,
      lastFailureMessage: leftOutCount > 0 ? BATCH_ALREADY_ENROLLED_MESSAGE : null,
      lockId: null,
      lockedAt: null,
      nextRunAt: null,
      status: leftOutCount > 0 ? "manual_review" : "synced",
    });
    await bustDashboardCaches();
    return getBatchStatus(actor, batch.batchId);
  }

  const candidateIds = roster.map((item) => item.candidateId);
  const rosterCheck = inspectEnrollmentRoster(batch, roster, candidateMap);

  await updateMemberships(roster, {
    enrollmentStatus: "queued",
    lastEnrollmentFailureCode: rosterCheck.failureCode,
    lastEnrollmentFailureMessage: rosterCheck.waitMessage,
  });

  // Learners sharing an NSDC_SIDH ID need someone to choose which record stays.
  for (const [candidateId, message] of rosterCheck.learnerMessages) {
    await updateMemberships(roster.filter((membership) => membership.candidateId === candidateId), {
      enrollmentStatus: "manual_review",
      lastEnrollmentFailureCode: "ENROLLMENT_DUPLICATE_SIDH_ID",
      lastEnrollmentFailureMessage: message,
    });
  }

  if (!rosterCheck.ready) {
    await writePushState(syncState, "enrollmentSync", {
      ...plainSyncState(syncState.enrollmentSync),
      lastFailureCode: rosterCheck.failureCode,
      lastFailureMessage: rosterCheck.waitMessage,
      lastJobId: syncState.enrollmentSync?.lastJobId ?? null,
      lockId: null,
      lockedAt: null,
      nextRunAt: null,
      retryCount: syncState.enrollmentSync?.retryCount ?? 0,
      status: rosterCheck.failureCode === "ENROLLMENT_DUPLICATE_SIDH_ID" ? "manual_review" : "not_synced",
    });

    await writeAuditLog({
      action: "batch.enrollment_sync.waiting",
      actorUserId: actor.user.id,
      entityId: batch.batchId,
      entityType: "batch",
      metadata: {
        candidateIds,
        expectedSize: rosterCheck.expectedSize,
        failureCode: rosterCheck.failureCode,
        forceResync: input.forceResync,
        rosterCount: roster.length,
        sharedSidhIds: rosterCheck.sharedSidhIds.map((group) => group.sidhCandidateId),
      },
      requestId,
    });

    return getBatchStatus(actor, batch.batchId);
  }

  const queued = await writePushState(
    syncState,
    "enrollmentSync",
    {
      ...plainSyncState(syncState.enrollmentSync),
      lastFailureCode: null,
      lastFailureMessage: null,
      lastJobId: createPrefixedId("enjob"),
      lockId: null,
      lockedAt: null,
      nextRunAt: new Date(),
      // Someone asked for it, so it gets the full number of tries again.
      retryCount: 0,
      status: "queued",
    },
    { updatedByUserId: actor.user.id },
  );
  if (!queued) {
    return getBatchStatus(actor, batch.batchId);
  }

  await writeAuditLog({
    action: "batch.enrollment_sync.queued",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { candidateIds, forceResync: input.forceResync },
    requestId,
  });

  try {
    await notifyEnrollmentSyncQueue();
  } catch (error) {
    console.error(`[SIDH enrollment sync] failed to notify worker for ${batch.batchId}`, error);
  }

  return getBatchStatus(actor, batch.batchId);
}

export async function getBatchStatus(actor: AuthSession, batchId: string) {
  await connectToDatabase();
  ensureCanReadBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const [syncState, enrollmentBreakdown] = await Promise.all([
    ensureBatchSyncState(batch.batchId),
    BatchCandidateModel.aggregate([
      { $match: { batchId: batch.batchId } },
      { $group: { _id: "$enrollmentStatus", count: { $sum: 1 } } },
    ]),
  ]);

  const enrollmentCounts = enrollmentBreakdown.reduce<Record<string, number>>((accumulator, item) => {
    accumulator[item._id as string] = item.count as number;
    return accumulator;
  }, {});

  return {
    batchId: batch.batchId,
    batchCode: batch.batchCode,
    candidateCount: batch.candidateCount ?? 0,
    status: batch.status,
    sidhBatchId: batch.sidhBatchId ?? syncState.sidhBatchId ?? null,
    batchSync: serializeSyncState("batchSync", syncState.batchSync),
    enrollmentSync: serializeSyncState("enrollmentSync", syncState.enrollmentSync),
    enrollmentCounts,
  };
}

export async function createAttendanceImport(actor: AuthSession, batchId: string, fileName: string, fileBuffer: ArrayBuffer) {
  await connectToDatabase();
  ensureCanWriteAttendance(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const roster = await loadBatchRoster(batch.batchId);
  const rosterIdSet = new Set(roster.batchCandidates.map((item) => item.candidateId));
  const [worksheet] = await readWorkbookSheetsFromArrayBuffer(fileBuffer, { defaultValue: "" });

  if (!worksheet) {
    throw new ApiError(400, "ATTENDANCE_SHEET_MISSING", "The uploaded workbook does not contain a readable worksheet");
  }

  const rawRows = worksheet.rows;
  const seenKeys = new Set<string>();
  const rows = rawRows.map((row, index) => {
    const normalized = {
      attendanceDate: parseExcelDate(getAttendanceCellValue(row, ["attendancedate", "date", "sessiondate"])),
      attendanceStatus: normalizeAttendanceStatus(getAttendanceCellValue(row, ["attendancestatus", "status", "presentabsent", "attendance"])),
      candidateId: normalizeString(String(getAttendanceCellValue(row, ["candidateid", "candidatecode", "candidate"]) ?? "")),
      trainingStatus: normalizeTrainingStatus(getAttendanceCellValue(row, ["trainingstatus", "candidatetrainingstatus", "statusupdate"])),
    };

    const errors: Array<{ field?: string; message: string }> = [];

    try {
      attendanceImportRowSchema.parse({
        attendanceDate: normalized.attendanceDate,
        attendanceStatus: normalized.attendanceStatus,
        candidateId: normalized.candidateId,
        ...(normalized.trainingStatus ? { trainingStatus: normalized.trainingStatus } : {}),
      });
    } catch (error) {
      const apiError = error as { issues?: Array<{ path: Array<string | number>; message: string }> };
      for (const issue of apiError.issues ?? []) {
        errors.push({ field: String(issue.path[0] ?? "row"), message: issue.message });
      }
    }

    if (normalized.attendanceDate) {
      const attendanceDate = parseDate(normalized.attendanceDate);
      if (attendanceDate.getTime() < batch.startDate.getTime() || attendanceDate.getTime() > batch.endDate.getTime()) {
        errors.push({ field: "attendanceDate", message: "Attendance date must fall within the batch date range" });
      }
    }

    if (normalized.candidateId && !rosterIdSet.has(normalized.candidateId)) {
      errors.push({ field: "candidateId", message: "Candidate is not assigned to the selected batch" });
    }

    const dedupeKey = `${normalized.candidateId}|${normalized.attendanceDate}`;
    const isDuplicate = Boolean(normalized.candidateId && normalized.attendanceDate && seenKeys.has(dedupeKey));

    if (normalized.candidateId && normalized.attendanceDate) {
      seenKeys.add(dedupeKey);
    }

    return {
      attendanceDate: normalized.attendanceDate ? parseDate(normalized.attendanceDate) : null,
      attendanceStatus: normalized.attendanceStatus,
      candidateId: normalized.candidateId || null,
      errors,
      normalized,
      rowId: createPrefixedId("attrow"),
      rowNumber: excelRowNumber(row, index),
      status: isDuplicate ? "duplicate" : errors.length > 0 ? "invalid" : "valid",
      trainingStatus: normalized.trainingStatus,
    } satisfies AttendanceUploadRow;
  });

  const upload = (await AttendanceUploadModel.create({
    attendanceUploadId: createPrefixedId("attup"),
    batchId: batch.batchId,
    committedRows: 0,
    createdByUserId: actor.user.id,
    fileName,
    invalidRows: rows.filter((row) => row.status !== "valid").length,
    rows,
    status: rows.every((row) => row.status === "valid") ? "validated" : "staged",
    totalRows: rows.length,
    validRows: rows.filter((row) => row.status === "valid").length,
  })) as ServiceAttendanceUpload;

  await writeAuditLog({
    action: "attendance.import.staged",
    actorUserId: actor.user.id,
    entityId: upload.attendanceUploadId,
    entityType: "attendance_upload",
    metadata: { batchId: batch.batchId, fileName, totalRows: upload.totalRows },
  });

  return serializeAttendanceUpload(upload);
}

export async function getAttendanceImport(actor: AuthSession, jobId: string) {
  await connectToDatabase();
  ensureCanReadBatches(actor);

  const upload = (await AttendanceUploadModel.findOne({ attendanceUploadId: normalizeString(jobId) })) as ServiceAttendanceUpload | null;
  if (!upload) {
    throw new ApiError(404, "ATTENDANCE_IMPORT_NOT_FOUND", "Attendance import job not found");
  }

  await loadBatchWithScope(actor, upload.batchId);
  return serializeAttendanceUpload(upload);
}

export async function commitAttendanceImport(actor: AuthSession, jobId: string, input: AttendanceCommitInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteAttendance(actor);

  const upload = (await AttendanceUploadModel.findOne({ attendanceUploadId: normalizeString(jobId) })) as ServiceAttendanceUpload | null;
  if (!upload) {
    throw new ApiError(404, "ATTENDANCE_IMPORT_NOT_FOUND", "Attendance import job not found");
  }

  const batch = await loadBatchWithScope(actor, upload.batchId);

  if (upload.status === "committed") {
    throw new ApiError(409, "ATTENDANCE_ALREADY_COMMITTED", "This attendance file has already been saved");
  }
  if (upload.invalidRows > 0) {
    throw new ApiError(400, "ATTENDANCE_IMPORT_INVALID", "Attendance imports with invalid rows must be corrected before commit");
  }

  const validRows = upload.rows.filter((row) => row.status === "valid" && row.candidateId && row.attendanceDate && row.attendanceStatus);
  if (validRows.length === 0) {
    throw new ApiError(400, "ATTENDANCE_IMPORT_EMPTY", "No valid attendance rows are available to commit");
  }

  // Learners may have left the batch since the file was checked.
  const members = new Set((await loadBatchRoster(batch.batchId)).batchCandidates.map((item) => item.candidateId));
  const gone = [...new Set(validRows.map((row) => row.candidateId as string))].filter((candidateId) => !members.has(candidateId));
  if (gone.length > 0) {
    throw new ApiError(
      409,
      "ATTENDANCE_LEARNERS_CHANGED",
      `${gone.length} learner${gone.length === 1 ? " in this file is" : "s in this file are"} no longer in the batch: ${gone.slice(0, 10).join(", ")}${gone.length > 10 ? " and others" : ""}. Upload the file again without them.`,
    );
  }

  if (input.overwriteExisting) {
    await AttendanceRecordModel.deleteMany({
      $or: validRows.map((row) => ({
        attendanceDate: row.attendanceDate,
        batchId: batch.batchId,
        candidateId: row.candidateId,
      })),
    });
  } else {
    const existingRecord = await AttendanceRecordModel.findOne({
      $or: validRows.map((row) => ({
        attendanceDate: row.attendanceDate,
        batchId: batch.batchId,
        candidateId: row.candidateId,
      })),
    }).select({ attendanceRecordId: 1 });

    if (existingRecord) {
      throw new ApiError(409, "ATTENDANCE_RECORD_EXISTS", "Attendance already exists for at least one staged candidate-day combination");
    }
  }

  await AttendanceRecordModel.insertMany(
    validRows.map((row) => ({
      attendanceDate: row.attendanceDate,
      attendanceRecordId: createPrefixedId("attrec"),
      attendanceStatus: row.attendanceStatus,
      batchId: batch.batchId,
      candidateId: row.candidateId,
      committedAt: new Date(),
      committedByUserId: actor.user.id,
      sourceUploadId: upload.attendanceUploadId,
      trainingStatus: row.trainingStatus ?? null,
    })),
    { ordered: false },
  );

  const statusRows = validRows
    .filter((row) => row.trainingStatus)
    .map((row) => ({
      attendanceDate: row.attendanceDate as Date,
      batchId: batch.batchId,
      candidateId: row.candidateId as string,
      trainingStatus: row.trainingStatus ?? null,
    }));

  if (statusRows.length > 0) {
    // What was known before this file, so that an older file cannot undo a newer status.
    const [earlier, syncState] = await Promise.all([
      CandidateTrainingStatusHistoryModel.find({ candidateId: { $in: [...new Set(statusRows.map((row) => row.candidateId))] } }).select({ candidateId: 1, effectiveDate: 1 }) as unknown as Promise<Array<{ candidateId: string; effectiveDate: Date }>>,
      BatchSyncStateModel.findOne({ batchId: batch.batchId }),
    ]);
    const newestKnown = new Map<string, number>();
    for (const row of earlier ?? []) {
      newestKnown.set(row.candidateId, Math.max(newestKnown.get(row.candidateId) ?? 0, new Date(row.effectiveDate).getTime()));
    }
    // The assessment SIDH accepted is final; attendance entered afterwards does not change it.
    const isAssessed = ["assessed", "certified"].includes((syncState as ServiceBatchSyncState | null)?.batchSync?.remoteStatus ?? "");

    await CandidateTrainingStatusHistoryModel.insertMany(
      statusRows.map((row) => ({
        batchId: row.batchId,
        candidateId: row.candidateId,
        candidateTrainingStatusHistoryId: createPrefixedId("ctsh"),
        createdByUserId: actor.user.id,
        effectiveDate: row.attendanceDate,
        sourceUploadId: upload.attendanceUploadId,
        trainingStatus: row.trainingStatus,
      })),
      { ordered: false },
    );

    const latestByCandidate = new Map<string, { attendanceDate: Date; trainingStatus: string }>();
    for (const row of statusRows) {
      const existing = latestByCandidate.get(row.candidateId);
      if (!existing || existing.attendanceDate.getTime() <= row.attendanceDate.getTime()) {
        latestByCandidate.set(row.candidateId, {
          attendanceDate: row.attendanceDate,
          trainingStatus: row.trainingStatus as string,
        });
      }
    }

    for (const [candidateId, latest] of latestByCandidate) {
      if (!isAssessed && latest.attendanceDate.getTime() >= (newestKnown.get(candidateId) ?? 0)) {
        await CandidateModel.updateOne({ candidateId }, { $set: { trainingStatus: latest.trainingStatus } });
      }
    }
  }

  await upsertDailySessions(
    batch.batchId,
    validRows.map((row) => row.attendanceDate as Date),
    upload.attendanceUploadId,
  );

  upload.committedAt = new Date();
  upload.committedRows = validRows.length;
  upload.status = "committed";
  await (upload as never as { save: () => Promise<void> }).save();

  await writeAuditLog({
    action: "attendance.import.committed",
    actorUserId: actor.user.id,
    entityId: upload.attendanceUploadId,
    entityType: "attendance_upload",
    metadata: { batchId: batch.batchId, committedRows: validRows.length, overwriteExisting: input.overwriteExisting },
    requestId,
  });

  return getAttendanceImport(actor, upload.attendanceUploadId);
}

export async function getBatchAttendanceSummary(actor: AuthSession, batchId: string) {
  await connectToDatabase();
  ensureCanReadBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const [roster, dailySessions, records, latestStatuses] = await Promise.all([
    loadBatchRoster(batch.batchId),
    BatchDailySessionModel.find({ batchId: batch.batchId }).sort({ sessionDate: 1 }),
    AttendanceRecordModel.find({ batchId: batch.batchId }).sort({ attendanceDate: 1 }),
    CandidateTrainingStatusHistoryModel.find({ batchId: batch.batchId }).sort({ effectiveDate: -1, createdAt: -1 }),
  ]);

  const totalSessions = dailySessions.length;
  const statusMap = new Map<string, string>();
  for (const entry of latestStatuses as Array<{ candidateId: string; trainingStatus: string }>) {
    if (!statusMap.has(entry.candidateId)) {
      statusMap.set(entry.candidateId, entry.trainingStatus);
    }
  }

  const presentCountByCandidate = new Map<string, number>();
  for (const record of records as Array<{ attendanceStatus: string; candidateId: string }>) {
    if (record.attendanceStatus === "present") {
      presentCountByCandidate.set(record.candidateId, (presentCountByCandidate.get(record.candidateId) ?? 0) + 1);
    }
  }

  const candidateMap = new Map(roster.candidates.map((candidate) => [candidate.candidateId, candidate]));

  return {
    batchId: batch.batchId,
    assessmentEligibilityThreshold: batch.assessmentEligibilityThreshold,
    totalSessions,
    dailySessions: (dailySessions as Array<{ absentCount: number; expectedCandidateCount: number; presentCount: number; sessionDate: Date }>).map((session) => ({
      absentCount: session.absentCount,
      attendanceDate: toIsoDate(session.sessionDate)?.slice(0, 10) ?? null,
      expectedCandidateCount: session.expectedCandidateCount,
      presentCount: session.presentCount,
    })),
    candidates: roster.batchCandidates.map((membership) => {
      const candidate = candidateMap.get(membership.candidateId);
      const presentDays = presentCountByCandidate.get(membership.candidateId) ?? 0;
      const attendancePercentage = totalSessions === 0 ? 0 : Number(((presentDays / totalSessions) * 100).toFixed(2));
      const trainingStatus = statusMap.get(membership.candidateId) ?? candidate?.trainingStatus ?? null;

      return {
        attendancePercentage,
        candidateId: membership.candidateId,
        candidateName: candidate?.fullName ?? null,
        eligibleForAssessment: attendancePercentage >= batch.assessmentEligibilityThreshold && trainingStatus !== "dropout",
        enrolledAt: toIsoDate(membership.enrolledAt),
        enrolledOnSidh: isEnrolledOnSidh(membership),
        enrollmentStatus: membership.enrollmentStatus,
        presentDays,
        // Only what was uploaded for this batch; null means nobody recorded it, which is not the same as 0.
        recordedAttendance: totalSessions === 0 ? null : Math.round(attendancePercentage),
        recordedTrainingStatus: statusMap.get(membership.candidateId) ?? null,
        sidhCandidateId: candidate?.sidhCandidateId ?? null,
        totalSessions,
        trainingStatus,
      };
    }),
  };
}

function classifyMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown sync failure";
}

function resolveEnrollmentBatchSize(batch: Pick<ServiceBatch, "batchSize">) {
  return resolveBatchSize(batch.batchSize);
}

export function describeEnrollmentRosterWait(expectedSize: number, rosterCount: number, missingSidhCount = 0) {
  if (missingSidhCount > 0) {
    return `SIDH enrollment needs ${expectedSize} learners with a SIDH candidate ID. This batch has ${rosterCount}, and ${missingSidhCount} still need a CAN_ ID.`;
  }

  return `SIDH requires exactly ${expectedSize} learners in one enrollment. This batch has ${rosterCount}.`;
}

async function loadActiveEnrollmentRoster(batchId: string) {
  return (await BatchCandidateModel.find({
    batchId,
    enrollmentStatus: { $ne: "cancelled" },
  })) as ServiceBatchCandidate[];
}

export function inspectEnrollmentRoster(
  batch: Pick<ServiceBatch, "batchSize">,
  roster: Array<Pick<ServiceBatchCandidate, "candidateId">>,
  candidateMap: Map<string, Pick<ServiceCandidate, "sidhCandidateId"> & { fullName?: string | null; mobileNumber?: string | null }>,
) {
  const expectedSize = resolveEnrollmentBatchSize(batch);
  const missingSidhCount = roster.filter((membership) => !candidateMap.get(membership.candidateId)?.sidhCandidateId).length;
  // SIDH counts each ID once, so learners sharing one would leave the batch short and get it rejected.
  const sharedSidhIds = findSharedSidhIds(
    roster.map((membership) => {
      const learner = candidateMap.get(membership.candidateId);
      return {
        candidateId: membership.candidateId,
        fullName: learner?.fullName ?? null,
        mobileNumber: learner?.mobileNumber ?? null,
        sidhCandidateId: learner?.sidhCandidateId ?? null,
      };
    }),
  );
  const ready = roster.length === expectedSize && missingSidhCount === 0 && sharedSidhIds.length === 0;

  // One learner per seat comes first; shared IDs are reported once the count is right.
  const failureCode = ready
    ? null
    : sharedSidhIds.length > 0 && roster.length === expectedSize
      ? ("ENROLLMENT_DUPLICATE_SIDH_ID" as const)
      : ("ENROLLMENT_ROSTER_INCOMPLETE" as const);

  const learnerMessages = new Map<string, string>();
  for (const group of sharedSidhIds) {
    for (const learner of group.learners) {
      learnerMessages.set(
        learner.candidateId,
        describeSharedSidhIdForLearner(group.sidhCandidateId, group.learners.filter((other) => other.candidateId !== learner.candidateId)),
      );
    }
  }

  return {
    expectedSize,
    failureCode,
    /** Messages for the learners who share an ID, keyed by learner. */
    learnerMessages,
    missingSidhCount,
    ready,
    sharedSidhIds,
    waitMessage: ready
      ? null
      : failureCode === "ENROLLMENT_DUPLICATE_SIDH_ID"
        ? describeSharedSidhIdsInBatch(sharedSidhIds, expectedSize)
        : describeEnrollmentRosterWait(expectedSize, roster.length, missingSidhCount),
  };
}

/** Anything that is not SIDH's own answer. Our own checks need a person; an unexpected failure may pass. */
function toConnectorError(error: unknown, fallbackCode: string) {
  if (error instanceof SidhConnectorError) {
    return error;
  }
  if (error instanceof ApiError) {
    return new SidhConnectorError({ code: error.errorCode, manualReview: true, message: error.message, retryable: false, status: error.status });
  }
  return new SidhConnectorError({ code: fallbackCode, message: classifyMessage(error), retryable: true });
}

type MembershipPatch = Partial<
  Pick<
    ServiceBatchCandidate,
    | "enrolledAt"
    | "enrollmentStatus"
    | "lastEnrollmentFailureCode"
    | "lastEnrollmentFailureMessage"
    | "lastEnrollmentSyncAt"
    | "remoteStatus"
    | "sidhEnrollmentId"
  >
>;

/**
 * Writes the same change to many learners in one go; a batch can hold hundreds. Unless the change is
 * about enrolled learners, those are left alone: they may have been marked after this roster was read.
 */
async function updateMemberships(memberships: ServiceBatchCandidate[], patch: MembershipPatch) {
  if (memberships.length === 0) {
    return;
  }

  await BatchCandidateModel.updateMany(
    {
      batchCandidateId: { $in: memberships.map((membership) => membership.batchCandidateId) },
      ...(patch.enrollmentStatus === "synced" ? {} : { enrolledAt: null, enrollmentStatus: { $ne: "synced" as const } }),
    },
    { $set: patch },
  );
  for (const membership of memberships) {
    Object.assign(membership, patch);
  }
}

async function markEnrollmentMembershipsSynced(
  memberships: ServiceBatchCandidate[],
  syncedAt: Date,
  remoteEnrollmentId?: string | null,
) {
  await updateMemberships(memberships, {
    enrolledAt: syncedAt,
    enrollmentStatus: "synced",
    lastEnrollmentFailureCode: null,
    lastEnrollmentFailureMessage: null,
    lastEnrollmentSyncAt: syncedAt,
    remoteStatus: "active",
    ...(remoteEnrollmentId ? { sidhEnrollmentId: remoteEnrollmentId } : {}),
  });
}

/**
 * The batch is enrolled on SIDH and some learners here are not part of it. SIDH will not take them,
 * so they go to review; the enrolled ones keep their status.
 */
async function holdLearnersLeftOutOnSidh(roster: ServiceBatchCandidate[], message: string, at: Date) {
  const leftOut = roster.filter((membership) => !isEnrolledOnSidh(membership));
  await updateMemberships(
    roster.filter((membership) => isEnrolledOnSidh(membership) && membership.enrollmentStatus !== "synced"),
    { enrollmentStatus: "synced", lastEnrollmentFailureCode: null, lastEnrollmentFailureMessage: null },
  );
  await updateMemberships(leftOut, {
    enrollmentStatus: "manual_review",
    lastEnrollmentFailureCode: "SIDH_BATCH_ALREADY_ENROLLED",
    lastEnrollmentFailureMessage: message,
    lastEnrollmentSyncAt: at,
  });
  return leftOut.length;
}

function buildBatchPayload(
  batch: ServiceBatch,
  center: ServiceCenter | null,
  course: ServiceCourse,
  scheme: ServiceScheme,
  program: ServiceProgram | null,
  candidateCount: number,
) {
  return buildSidhBatchPayload({
    assessmentDate: batch.assessmentDate ?? batch.endDate,
    batchName: batch.batchName ?? batch.batchCode,
    batchSize: batch.batchSize ?? candidateCount,
    candidateCount,
    configuredTpId: getSidhBatchContext().tpId,
    course: {
      assessmentMode: course.assessmentMode,
      sidhCourseId: course.sidhCourseId,
      trainingPerDayHours: batch.trainingHoursPerDay ?? course.trainingPerDayHours,
    },
    endDate: batch.endDate,
    endTime: batch.endTime,
    fee: batch.fee,
    options: {
      assessmentMode: batch.sidhAssessmentMode ?? undefined,
      batchType: batch.sidhBatchType ?? undefined,
      categoryType: batch.sidhCategoryType ?? undefined,
      createdSource: batch.sidhCreatedSource ?? undefined,
      feePaidBy: batch.sidhFeePaidBy ?? undefined,
      tpId: batch.sidhTpId ?? undefined,
    },
    program: program
      ? {
          name: program.name,
          skillingCategoryId: program.skillingCategoryId,
          skillingCategoryName: program.skillingCategoryName,
          skillingCategoryScheme: program.skillingCategoryScheme,
          assessmentMode: program.assessmentMode,
          batchCategoryType: program.batchCategoryType,
          batchType: program.batchType,
          createdSource: program.createdSource,
          feePaidBy: program.feePaidBy,
        }
      : null,
    scheme: {
      assessmentMode: scheme.assessmentMode,
      batchCategoryType: scheme.batchCategoryType,
      batchType: scheme.batchType,
      createdSource: scheme.createdSource,
      fundingType: scheme.fundingType,
      sidhSchemeId: scheme.sidhSchemeId,
      sidhSchemeReferenceId: scheme.sidhSchemeReferenceId,
      sidhSchemeType: scheme.sidhSchemeType,
    },
    startDate: batch.startDate,
    startTime: batch.startTime,
    tcId: center?.sidhTcId,
  });
}

function buildEnrollmentPayload(batch: ServiceBatch, syncState: ServiceBatchSyncState, candidateIds: string[]) {
  const sidhBatchId = resolveSidhBatchId(syncState.sidhBatchId ?? batch.sidhBatchId);

  if (sidhBatchId === null) {
    throw new ApiError(400, "BATCH_NOT_SYNCED", "Batch must have a SIDH batch ID before enrollment sync");
  }

  return {
    batchId: sidhBatchId,
    candidateIds,
  };
}

type PushKey = "batchSync" | "enrollmentSync";

const PUSH_OPERATIONS = {
  batchSync: { attempt: "batch_sync", attemptPrefix: "batatt", sidh: "batch.create" },
  enrollmentSync: { attempt: "enrollment_sync", attemptPrefix: "enatt", sidh: "batch.enroll_candidate" },
} as const;

/** A push this worker holds. `state` is a plain copy that is worked on and then saved with `saveClaim`. */
type PushClaim = {
  attemptId: string;
  key: PushKey;
  lockId: string;
  state: QueuedSyncState;
  syncState: ServiceBatchSyncState;
};

/** Takes the next queued push. The attempt goes on record in the same step, so a crash can never hide it. */
async function claimNextPush(now: Date, key: PushKey): Promise<PushClaim | null> {
  const operation = PUSH_OPERATIONS[key];
  const attemptId = createPrefixedId(operation.attemptPrefix);
  const lockId = createPrefixedId("lock");
  const attempt: SyncAttempt = { attemptId, operation: operation.attempt, startedAt: now, status: "processing" };
  const syncState = (await BatchSyncStateModel.findOneAndUpdate(
    {
      [`${key}.nextRunAt`]: { $lte: now },
      [`${key}.status`]: "queued",
    },
    {
      $push: { [`${key}.attempts`]: { $each: [attempt], $slice: -MAX_STORED_ATTEMPTS } },
      $set: {
        [`${key}.lockId`]: lockId,
        [`${key}.lockedAt`]: now,
        [`${key}.status`]: "processing",
      },
    },
    {
      returnDocument: "after",
      sort: {
        [`${key}.nextRunAt`]: 1,
        createdAt: 1,
      },
    },
  )) as ServiceBatchSyncState | null;

  return syncState ? { attemptId, key, lockId, state: plainSyncState(syncState[key]), syncState } : null;
}

const earlierAttempts = (claim: PushClaim) => (claim.state.attempts ?? []).filter((attempt) => attempt.attemptId !== claim.attemptId);

/**
 * Saves what this run found, but only while it still holds the push. False means it was taken for dead
 * and someone else has it now, so this run must not send or change anything any more.
 */
async function saveClaim(claim: PushClaim, extra: Record<string, unknown> = {}) {
  const result = await BatchSyncStateModel.updateOne(
    { batchId: claim.syncState.batchId, [`${claim.key}.lockId`]: claim.lockId, [`${claim.key}.status`]: "processing" },
    { $set: { [claim.key]: claim.state, ...extra } },
  );
  claim.syncState[claim.key] = claim.state;
  return result.matchedCount > 0;
}

/** Ends this run: records the attempt and gives the push back. */
async function closeClaim(claim: PushClaim, at: Date, patch: Partial<QueuedSyncState>, attempt: Partial<SyncAttempt>, extra?: Record<string, unknown>) {
  Object.assign(claim.state, { lastAttemptAt: at, nextRunAt: null, ...patch, lockId: null, lockedAt: null });
  updateLastAttempt(claim.state, {
    failureCode: claim.state.lastFailureCode ?? null,
    failureMessage: claim.state.lastFailureMessage ?? null,
    finishedAt: at,
    retryable: false,
    ...attempt,
  });
  return saveClaim(claim, extra);
}

const DEFERRED_BATCH_CLAIM_DELAY_MS = 5_000;

/** Puts a push back untouched, because SIDH is not being called at the moment. It does not count as a try. */
async function deferClaim(claim: PushClaim, now: Date) {
  claim.state = {
    ...claim.state,
    attempts: earlierAttempts(claim),
    lockId: null,
    lockedAt: null,
    nextRunAt: new Date(now.getTime() + DEFERRED_BATCH_CLAIM_DELAY_MS),
    status: "queued",
  };
  await saveClaim(claim);
}

/** SIDH said yes and saving that failed. The next run only has to save it; it sends nothing. */
async function reopenAfterFailedSave(claim: PushClaim, error: unknown, now: Date, extra?: Record<string, unknown>) {
  console.error(`[SIDH push] could not save SIDH's answer for ${claim.syncState.batchId} (${claim.attemptId})`, error);
  Object.assign(claim.state, { lockId: null, lockedAt: null, nextRunAt: new Date(now.getTime() + DEFERRED_BATCH_CLAIM_DELAY_MS), status: "queued" });
  updateLastAttempt(claim.state, { finishedAt: now, outcome: "accepted", status: "succeeded" });
  await saveClaim(claim, extra).catch((saveError) => {
    // The database is away. The push stays marked as running and is picked up again once its time is over.
    console.error(`[SIDH push] could not reopen ${claim.syncState.batchId}`, saveError);
  });
}

/** Decides what became of attempts that were cut off, from what SIDH answered according to the request log. */
async function settleInterruptedAttempts(claim: PushClaim, at: Date) {
  for (const attempt of earlierAttempts(claim).filter((entry) => entry.status === "processing")) {
    const outcome = attempt.requestFingerprint ? await readOutcomeFromLog(claim, attempt) : "not_sent";
    Object.assign(attempt, {
      failureCode: outcome === "accepted" ? null : "SYNC_INTERRUPTED",
      failureMessage: outcome === "accepted" ? null : "The app stopped before NSDC_SIDH's answer was saved",
      finishedAt: at,
      outcome,
      status: outcome === "accepted" ? "succeeded" : "failed",
    });
  }
}

async function readOutcomeFromLog(claim: PushClaim, attempt: SyncAttempt) {
  const reply = (await SidhApiTransactionModel.findOne({
    attemptId: attempt.attemptId,
    operation: PUSH_OPERATIONS[claim.key].sidh,
  }).sort({ createdAt: -1 })) as { responsePayload?: unknown; responseStatus?: number | null; success?: boolean } | null;
  if (!reply) {
    return "unknown" as const;
  }
  if (claim.key === "enrollmentSync" && reply.success && !isEnrollmentConfirmed(reply.responsePayload)) {
    return "unknown" as const;
  }
  // It says nothing about this list, only that SIDH has one. Sending it again gives the same answer.
  if (claim.key === "enrollmentSync" && !reply.success && isBatchAlreadyEnrolledReply(JSON.stringify(reply.responsePayload ?? ""))) {
    return "not_sent" as const;
  }
  return readLoggedOutcome(reply);
}

/** The batch ID SIDH returned to an earlier attempt, when the app could not save it at the time. */
async function findCreatedBatchId(claim: PushClaim) {
  const attemptIds = earlierAttempts(claim).map((attempt) => attempt.attemptId);
  if (attemptIds.length === 0) {
    return null;
  }
  const reply = (await SidhApiTransactionModel.findOne({
    $or: [{ attemptId: { $in: attemptIds } }, ...(claim.state.lastJobId ? [{ syncJobId: claim.state.lastJobId }] : [])],
    operation: "batch.create",
    success: true,
  }).sort({ createdAt: -1 })) as { responsePayload?: unknown } | null;
  return reply ? extractRemoteBatchId(reply.responsePayload) : null;
}

/** Puts the batch's learners in line once the batch exists. A problem is shown on the batch, not swallowed. */
async function queueEnrollmentAfterBatchPush(actor: AuthSession, batchId: string, requestId?: string) {
  if ((await BatchCandidateModel.countDocuments({ batchId, enrollmentStatus: { $ne: "cancelled" } })) === 0) {
    return;
  }
  try {
    await queueEnrollmentSync(actor, batchId, { forceResync: false }, requestId);
  } catch (error) {
    console.error(`[SIDH enrollment sync] auto-queue failed for ${batchId}`, error);
    await BatchSyncStateModel.updateOne(
      { batchId, "enrollmentSync.status": { $in: ["not_synced", "failed", "manual_review"] } },
      {
        $set: {
          "enrollmentSync.lastFailureCode": error instanceof ApiError ? error.errorCode : "ENROLLMENT_SYNC_FAILED",
          "enrollmentSync.lastFailureMessage": classifyMessage(error),
          "enrollmentSync.status": "manual_review",
        },
      },
    );
  }
}

/**
 * SIDH has the batch. The ID is saved whoever holds the push by now, because it is a fact about SIDH.
 * The enrollment is queued before the push is closed, so a crash in between repeats this and loses nothing.
 */
async function finishBatchPush(
  actor: AuthSession,
  claim: PushClaim,
  batch: ServiceBatch,
  sidhBatchId: string,
  at: Date,
  attempt: Partial<SyncAttempt>,
  requestId?: string,
) {
  await saveSidhBatchId(batch, sidhBatchId, actor.user.id);
  claim.syncState.sidhBatchId = sidhBatchId;
  await queueEnrollmentAfterBatchPush(actor, batch.batchId, requestId);

  const synced = { lastFailureCode: null, lastFailureMessage: null, lastSuccessAt: at, remoteStatus: claim.state.remoteStatus ?? "active", status: "synced" };
  const closed = await closeClaim(claim, at, synced, { ...attempt, outcome: "accepted", remoteId: sidhBatchId, status: "succeeded" });
  if (!closed) {
    await markPushDone(batch.batchId, "batchSync", at);
  }
  await bustDashboardCaches();
}

/** For a run that lost its claim but knows SIDH did the work: that is true whoever holds the push now. */
async function markPushDone(batchId: string, key: PushKey, at: Date) {
  await BatchSyncStateModel.updateOne(
    { batchId },
    {
      $set: {
        [`${key}.lastFailureCode`]: null,
        [`${key}.lastFailureMessage`]: null,
        [`${key}.lastSuccessAt`]: at,
        [`${key}.lockId`]: null,
        [`${key}.lockedAt`]: null,
        [`${key}.nextRunAt`]: null,
        [`${key}.status`]: "synced",
      },
    },
  );
  if (key === "batchSync") {
    await BatchSyncStateModel.updateOne({ batchId, "batchSync.remoteStatus": null }, { $set: { "batchSync.remoteStatus": "active" } });
  }
}

/** A batch SIDH has is running until its assessment is accepted. The dashboard counts active batches by this. */
export async function markBatchActive(batchId: string) {
  await BatchModel.updateOne({ batchId, status: { $in: ["draft", "ready"] } }, { $set: { status: "active" } });
}

/** Saves the SIDH ID on both the batch and its sync state. An ID that is already there is never replaced. */
async function saveSidhBatchId(batch: ServiceBatch, sidhBatchId: string, actorUserId: string) {
  const unlessOther = { batchId: batch.batchId, sidhBatchId: { $in: [null, "", sidhBatchId] } };
  const onState = await BatchSyncStateModel.updateOne(unlessOther, { $set: { sidhBatchId } });
  const onBatch = await BatchModel.updateOne(unlessOther, { $set: { sidhBatchId } });
  await markBatchActive(batch.batchId);

  if (onState.matchedCount === 0 || onBatch.matchedCount === 0) {
    // Someone linked another number while SIDH was creating this one. Both are on SIDH, so leave a trace.
    console.error(`[SIDH batch push] ${batch.batchId} already has another SIDH ID; ${sidhBatchId} was not saved`);
    await writeAuditLog({
      action: "batch.sync.second_sidh_id",
      actorUserId,
      entityId: batch.batchId,
      entityType: "batch",
      metadata: { ignoredSidhBatchId: sidhBatchId },
    });
    return;
  }
  batch.sidhBatchId = sidhBatchId;
}

async function claimAndProcessNextBatchSync(
  actor: AuthSession,
  connector: ReturnType<typeof createSidhConnector>,
  rateLimiter: RateLimiter,
  circuitBreaker: CircuitBreaker,
  now: () => Date,
  requestId?: string,
): Promise<ProcessBatchSyncJobsResult["jobs"][number] | null> {
  const claim = await claimNextPush(now(), "batchSync");

  if (!claim) {
    return null;
  }
  if (await circuitBreaker.isOpen()) {
    await deferClaim(claim, now());
    return null;
  }

  const { state, syncState } = claim;
  const { batchId } = syncState;
  const report = (status: string, message: string, remoteBatchId: string | null = null) => ({
    batchId,
    message,
    remoteBatchId,
    status,
    syncStateId: syncState.batchSyncStateId,
  });

  const batch = (await BatchModel.findOne({ batchId })) as ServiceBatch | null;
  if (!batch) {
    const message = "Batch not found for sync processing";
    await closeClaim(claim, now(), { lastFailureCode: "BATCH_NOT_FOUND", lastFailureMessage: message, status: "manual_review" }, { outcome: "not_sent", status: "manual_review" });
    return report("manual_review", message);
  }

  const existingRemoteId = batch.sidhBatchId ?? syncState.sidhBatchId ?? (await findCreatedBatchId(claim));
  if (existingRemoteId) {
    await settleInterruptedAttempts(claim, now());
    await finishBatchPush(actor, claim, batch, existingRemoteId, now(), {}, requestId);
    return report("succeeded", "Batch is already on SIDH", existingRemoteId);
  }

  let created: { remoteBatchId: string; responseStatus: number } | null = null;
  try {
    await settleInterruptedAttempts(claim, now());
    const [unsettled] = listUnsettledCreates(earlierAttempts(claim));
    if (unsettled) {
      throw new SidhConnectorError({
        code: "SIDH_BATCH_CREATE_UNCONFIRMED",
        manualReview: true,
        message: `NSDC_SIDH gave no clear answer to an earlier push${unsettled.failureMessage ? ` (${unsettled.failureMessage.slice(0, 160)})` : ""}, so it is not known whether it has this batch.`,
      });
    }

    const [{ center, course, program, scheme }, roster] = await Promise.all([
      validateBatchSyncEligibility(batch),
      loadBatchRoster(batch.batchId),
    ]);
    const payload = buildBatchPayload(batch, center, course, scheme, program, roster.batchCandidates.length);
    console.log(`[SIDH batch push] batchId=${batch.batchId}`);
    console.log(JSON.stringify(payload, null, 2));
    await rateLimiter.acquire();

    // On record before the call: if this process dies now, the next run can see that SIDH may have it.
    const requestFingerprint = computeFingerprint(payload);
    state.requestFingerprint = requestFingerprint;
    updateLastAttempt(state, { requestFingerprint });
    if (!(await saveClaim(claim))) {
      return report("skipped", "Another run is handling this batch");
    }

    const result = await connector.createBatch({
      attemptId: claim.attemptId,
      payload,
      syncJobId: state.lastJobId ?? syncState.batchSyncStateId,
    });
    created = { remoteBatchId: result.remoteBatchId as string, responseStatus: result.responseStatus };
    await circuitBreaker.recordSuccess();
    await finishBatchPush(actor, claim, batch, created.remoteBatchId, now(), { responseCode: created.responseStatus }, requestId);

    await writeAuditLog({
      action: "batch.sync.succeeded",
      actorUserId: actor.user.id,
      entityId: batch.batchId,
      entityType: "batch",
      metadata: { attemptId: claim.attemptId, remoteBatchId: created.remoteBatchId },
      requestId,
    });
    return report("succeeded", "Batch synced successfully", created.remoteBatchId);
  } catch (error) {
    if (created) {
      await reopenAfterFailedSave(claim, error, now(), { sidhBatchId: created.remoteBatchId });
      return report("queued", "SIDH created the batch; saving its ID will be tried again", created.remoteBatchId);
    }

    const connectorError = toConnectorError(error, "BATCH_SYNC_FAILED");
    const outcome = getErrorOutcome(connectorError, "batch.create");
    // SIDH happily creates the same batch twice and neither can be deleted, so a person has to look first.
    const unconfirmed = outcome === "unknown";

    if (connectorError.retryable) {
      await circuitBreaker.recordFailure();
    } else {
      await circuitBreaker.recordSuccess();
    }

    if (connectorError.code === "SIDH_CONFLICT" && connectorError.remoteBatchId) {
      await finishBatchPush(actor, claim, batch, connectorError.remoteBatchId, now(), { responseCode: connectorError.status }, requestId);
      return report("succeeded", "Batch reconciled from SIDH conflict response", connectorError.remoteBatchId);
    }

    const retryCount = (state.retryCount ?? 0) + 1;
    const willRetry = !unconfirmed && connectorError.retryable && retryCount < Math.max(1, state.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    const failed = connectorError.retryable && !unconfirmed;
    const status = willRetry ? "queued" : failed ? "failed" : "manual_review";
    await closeClaim(
      claim,
      now(),
      {
        lastFailureCode: unconfirmed ? "SIDH_BATCH_CREATE_UNCONFIRMED" : connectorError.code,
        lastFailureMessage: connectorError.message,
        nextRunAt: willRetry ? calculateNextRunAt(retryCount, now()) : null,
        remoteStatus: connectorError.code === "SIDH_REMOTE_BATCH_CANCELLED" ? "cancelled" : state.remoteStatus,
        retryCount,
        status,
      },
      { outcome, responseCode: connectorError.status, retryable: failed, status: failed ? "failed" : "manual_review" },
    );
    return report(status, connectorError.message, connectorError.remoteBatchId);
  }
}

export async function processQueuedBatchSyncJobs(actor: AuthSession, input: { limit?: number; requestId?: string } = {}, dependencies: ProcessDependencies = {}): Promise<ProcessBatchSyncJobsResult> {
  await connectToDatabase();
  ensureCanProcessBatchSync(actor);

  const connector = dependencies.connector ?? createSidhConnector();
  const rateLimiter = dependencies.rateLimiter ?? createInMemoryRateLimiter(FALLBACK_RATE_LIMITER_PER_SEC);
  const circuitBreaker = dependencies.circuitBreaker ?? createInMemoryCircuitBreaker(FALLBACK_CIRCUIT_BREAKER_OPTIONS);
  const now = dependencies.now ?? (() => new Date());
  const limit = Math.max(1, Math.min(input.limit ?? DEFAULT_BATCH_LIMIT, 5_000));
  const concurrency = Math.max(1, Math.min(dependencies.concurrency ?? DEFAULT_CONCURRENCY, limit));

  const jobs = await runConcurrentPool(limit, concurrency, () =>
    claimAndProcessNextBatchSync(actor, connector, rateLimiter, circuitBreaker, now, input.requestId),
  );

  return {
    jobs,
    manualReviewCount: jobs.filter((job) => job.status === "manual_review").length,
    processedCount: jobs.length,
    retryScheduledCount: jobs.filter((job) => job.status === "queued").length,
    succeededCount: jobs.filter((job) => job.status === "succeeded").length,
  };
}

/** Starts the always-on batch-create worker for this process, driven by the active queue driver. */
export function startBatchSyncWorker(actor: AuthSession, options: { concurrency?: number; requestIdPrefix?: string } = {}) {
  const env = getEnv();
  const runtime = getSidhRuntime();
  const driver = getQueueDriver();
  const concurrency = Math.max(1, options.concurrency ?? env.SIDH_PUSH_CONCURRENCY);

  return driver.runWorker(
    BATCH_SYNC_QUEUE,
    async () => {
      const result = await claimAndProcessNextBatchSync(
        actor,
        runtime.connector,
        runtime.rateLimiter,
        runtime.circuitBreaker,
        () => new Date(),
        options.requestIdPrefix ? `${options.requestIdPrefix}-${createPrefixedId("bswrun")}` : undefined,
      );
      return result !== null;
    },
    {
      concurrency,
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    },
  );
}

/** Wakes up the batch-create worker immediately instead of waiting for the next poll tick. */
export async function notifyBatchSyncQueue() {
  await getQueueDriver().notify(BATCH_SYNC_QUEUE);
}

/** What is about to be sent to SIDH for a batch, and whether an earlier try may already have enrolled it. */
function describeEnrollmentList(
  batch: ServiceBatch,
  syncState: ServiceBatchSyncState,
  roster: ServiceBatchCandidate[],
  candidateMap: Map<string, { sidhCandidateId?: string | null }>,
) {
  // Always the same order, so the same learners are recognised as the same list on a later try.
  const sidhCandidateIds = roster
    .map((membership) => candidateMap.get(membership.candidateId)?.sidhCandidateId?.trim())
    .filter((value): value is string => Boolean(value))
    .sort();
  // SIDH rejects any enroll whose ID count != batch size, so the full roster goes in one request.
  const payload = buildEnrollmentPayload(batch, syncState, sidhCandidateIds);
  const requestFingerprint = computeFingerprint(payload);

  /**
   * Attempts saved before fingerprints were kept have none. SIDH takes exactly as many learners as the
   * batch has seats, so if everyone here was already in the batch then, the list was the same.
   */
  const isSameList = (attempt: SyncAttempt) =>
    attempt.requestFingerprint
      ? attempt.requestFingerprint === requestFingerprint
      : Boolean(attempt.startedAt) && roster.every((membership) => membership.createdAt && membership.createdAt < attempt.startedAt!);

  return { isSameList, payload, requestFingerprint };
}

const sameLearners = (left: ServiceBatchCandidate[], right: ServiceBatchCandidate[]) => {
  const ids = new Set(left.map((membership) => membership.candidateId));
  return left.length === right.length && right.every((membership) => ids.has(membership.candidateId));
};

/**
 * Claims exactly one queued enrollment-sync job and fully processes it. Returns `null` when
 * there is nothing left to claim, or when the SIDH circuit breaker is open (the claimed
 * state is released back to `queued` without consuming a retry attempt).
 */
async function claimAndProcessNextEnrollmentSync(
  connector: ReturnType<typeof createSidhConnector>,
  rateLimiter: RateLimiter,
  circuitBreaker: CircuitBreaker,
  now: () => Date,
): Promise<ProcessEnrollmentSyncJobsResult["jobs"][number] | null> {
  const claim = await claimNextPush(now(), "enrollmentSync");

  if (!claim) {
    return null;
  }
  if (await circuitBreaker.isOpen()) {
    await deferClaim(claim, now());
    return null;
  }

  const { state, syncState } = claim;
  const { batchId } = syncState;
  const report = (
    status: string,
    message: string,
    counts: Partial<Record<"cancelledCount" | "failedCount" | "queuedCount" | "succeededCount", number>> = {},
  ) => ({
    batchId,
    cancelledCount: 0,
    failedCount: 0,
    message,
    queuedCount: 0,
    succeededCount: 0,
    ...counts,
    status,
    syncStateId: syncState.batchSyncStateId,
  });

  const batch = (await BatchModel.findOne({ batchId })) as ServiceBatch | null;
  if (!batch) {
    const message = "Batch not found for enrollment sync processing";
    await closeClaim(claim, now(), { lastFailureCode: "BATCH_NOT_FOUND", lastFailureMessage: message, status: "manual_review" }, { outcome: "not_sent", status: "manual_review" });
    return report("manual_review", message, { failedCount: 1 });
  }

  const roster = await loadActiveEnrollmentRoster(batchId);

  /** SIDH has this exact list. True whoever holds the push by now, so it is saved in any case. */
  const finishEnrolled = async (attempt: Partial<SyncAttempt> = {}, remoteEnrollmentId?: string | null) => {
    await markEnrollmentMembershipsSynced(roster, now(), remoteEnrollmentId);
    const closed = await closeClaim(
      claim,
      now(),
      { lastFailureCode: null, lastFailureMessage: null, lastSuccessAt: now(), status: "synced" },
      { outcome: "accepted", remoteId: remoteEnrollmentId ?? null, ...attempt, status: "succeeded" },
    );
    if (!closed) {
      await markPushDone(batchId, "enrollmentSync", now());
    }
    await bustDashboardCaches();
    return report("succeeded", "Enrollment sync completed", { succeededCount: roster.length });
  };

  /** SIDH has used up this batch's one enrollment. Those it holds keep their status, the others go to review. */
  const finishWithLearnersLeftOut = async (message: string, attempt: Partial<SyncAttempt>) => {
    const leftOutCount = await holdLearnersLeftOutOnSidh(roster, message, now());
    const settled = leftOutCount === 0;
    await closeClaim(
      claim,
      now(),
      {
        lastFailureCode: settled ? null : "SIDH_BATCH_ALREADY_ENROLLED",
        lastFailureMessage: settled ? null : message,
        status: settled ? "synced" : "manual_review",
      },
      { ...attempt, status: settled ? "succeeded" : "manual_review" },
    );
    await bustDashboardCaches();
    return report(settled ? "succeeded" : "manual_review", settled ? "Every learner is already enrolled on SIDH" : message, { failedCount: leftOutCount });
  };

  /** SIDH cancelled the batch, which ends it for everyone in it. */
  const finishCancelled = async (message: string, responseCode: number | null) => {
    await BatchCandidateModel.updateMany(
      { batchId, enrollmentStatus: { $ne: "cancelled" } },
      {
        $set: {
          enrollmentStatus: "cancelled",
          lastEnrollmentFailureCode: "SIDH_REMOTE_BATCH_CANCELLED",
          lastEnrollmentFailureMessage: message,
          lastEnrollmentSyncAt: now(),
          remoteStatus: "cancelled",
        },
      },
    );
    await closeClaim(
      claim,
      now(),
      { lastFailureCode: "SIDH_REMOTE_BATCH_CANCELLED", lastFailureMessage: message, remoteStatus: "cancelled", status: "cancelled" },
      { outcome: "refused", responseCode, status: "manual_review" },
      { "batchSync.remoteStatus": "cancelled" },
    );
    syncState.batchSync = { ...plainSyncState(syncState.batchSync), remoteStatus: "cancelled" };
    await BatchModel.updateOne({ batchId, status: { $ne: "completed" } }, { $set: { status: "cancelled" } });
    await bustDashboardCaches();
    const cancelledCount = await BatchCandidateModel.countDocuments({ batchId, enrollmentStatus: "cancelled" });
    return report("cancelled", message, { cancelledCount });
  };

  if (roster.length === 0) {
    const cancelled = (await BatchCandidateModel.findOne({
      batchId,
      enrollmentStatus: "cancelled",
      lastEnrollmentFailureCode: "SIDH_REMOTE_BATCH_CANCELLED",
    })) as ServiceBatchCandidate | null;
    if (cancelled) {
      return finishCancelled(cancelled.lastEnrollmentFailureMessage ?? "NSDC_SIDH cancelled this batch", null);
    }
    await closeClaim(claim, now(), { lastFailureCode: null, lastFailureMessage: null, status: "not_synced" }, { outcome: "not_sent", status: "failed" });
    return report("not_synced", "No queued enrollments were found");
  }

  let accepted = false;
  let onlyThisListWasSent = false;
  try {
    await settleInterruptedAttempts(claim, now());
    const { candidateMap } = await validateEnrollmentEligibility(batch, roster, { requireSidhCandidateIds: false });
    const { isSameList, payload, requestFingerprint } = describeEnrollmentList(batch, syncState, roster, candidateMap);
    const someEnrolled = roster.some((membership) => isEnrolledOnSidh(membership));
    const unsettled = listUnsettledEnrollments(earlierAttempts(claim));
    onlyThisListWasSent = unsettled.length > 0 && unsettled.every(isSameList);

    // SIDH said yes to this list and the app stopped before all of it was saved. Nothing has to be sent.
    const lastAnswer = earlierAttempts(claim).findLast((attempt) => attempt.outcome === "accepted" || attempt.outcome === "refused");
    if ((lastAnswer?.outcome === "accepted" && lastAnswer.requestFingerprint === requestFingerprint) || (someEnrolled && onlyThisListWasSent)) {
      accepted = true;
      return await finishEnrolled({ requestFingerprint });
    }
    if (someEnrolled) {
      return await finishWithLearnersLeftOut(BATCH_ALREADY_ENROLLED_MESSAGE, { outcome: "not_sent" });
    }

    const rosterCheck = inspectEnrollmentRoster(batch, roster, candidateMap);
    if (!rosterCheck.ready) {
      const needsReview = rosterCheck.failureCode === "ENROLLMENT_DUPLICATE_SIDH_ID";
      await updateMemberships(
        roster.filter((membership) => !rosterCheck.learnerMessages.has(membership.candidateId)),
        {
          enrollmentStatus: "queued",
          lastEnrollmentFailureCode: rosterCheck.failureCode,
          lastEnrollmentFailureMessage: rosterCheck.waitMessage,
          lastEnrollmentSyncAt: now(),
        },
      );
      for (const [candidateId, message] of rosterCheck.learnerMessages) {
        await updateMemberships(roster.filter((membership) => membership.candidateId === candidateId), {
          enrollmentStatus: "manual_review",
          lastEnrollmentFailureCode: rosterCheck.failureCode,
          lastEnrollmentFailureMessage: message,
          lastEnrollmentSyncAt: now(),
        });
      }
      const status = needsReview ? "manual_review" : "not_synced";
      await closeClaim(
        claim,
        now(),
        { lastFailureCode: rosterCheck.failureCode, lastFailureMessage: rosterCheck.waitMessage, status },
        { outcome: "not_sent", status: needsReview ? "manual_review" : "failed" },
      );
      return report(status, rosterCheck.waitMessage ?? "Enrollment roster is not ready for SIDH", {
        queuedCount: roster.filter((membership) => membership.enrollmentStatus === "queued").length,
      });
    }

    await rateLimiter.acquire();
    // On record before the call: if this process dies now, the next run knows the list may be there.
    state.requestFingerprint = requestFingerprint;
    updateLastAttempt(state, { requestFingerprint });
    if (!(await saveClaim(claim))) {
      return report("skipped", "Another run is handling this batch");
    }
    if (!sameLearners(roster, await loadActiveEnrollmentRoster(batchId))) {
      await deferClaim(claim, now());
      return report("queued", "The learners changed while the list was being prepared, so it is prepared again", { queuedCount: roster.length });
    }

    const result = await connector.enrollCandidate({
      attemptId: claim.attemptId,
      payload,
      syncJobId: state.lastJobId ?? syncState.batchSyncStateId,
    });
    accepted = true;
    await circuitBreaker.recordSuccess();
    return await finishEnrolled({ responseCode: result.responseStatus }, result.remoteEnrollmentId);
  } catch (error) {
    if (accepted) {
      await reopenAfterFailedSave(claim, error, now());
      return report("queued", "SIDH enrolled the batch; saving that will be tried again", { queuedCount: roster.length });
    }

    const connectorError = toConnectorError(error, "ENROLLMENT_SYNC_FAILED");
    const attempt = { outcome: getErrorOutcome(connectorError, "batch.enroll_candidate"), responseCode: connectorError.status };
    if (connectorError.retryable) {
      await circuitBreaker.recordFailure();
    } else {
      await circuitBreaker.recordSuccess();
    }

    if (connectorError.code === "SIDH_REMOTE_BATCH_CANCELLED") {
      return finishCancelled(connectorError.message, connectorError.status);
    }
    if (isBatchAlreadyEnrolledReply(connectorError.message)) {
      if (!onlyThisListWasSent) {
        // SIDH holds learners for this batch that did not come from this list, and refused the list.
        // Nobody new was enrolled, so nobody may be recorded as enrolled.
        return finishWithLearnersLeftOut(connectorError.message, attempt);
      }
      try {
        return await finishEnrolled({ responseCode: connectorError.status });
      } catch (saveError) {
        await reopenAfterFailedSave(claim, saveError, now());
        return report("queued", "SIDH enrolled the batch; saving that will be tried again", { queuedCount: roster.length });
      }
    }

    // Someone else holds this push now; what they find is newer than this.
    if (!(await saveClaim(claim))) {
      return report("skipped", "Another run is handling this batch");
    }
    const retryCount = (state.retryCount ?? 0) + (connectorError.retryable ? 1 : 0);
    const willRetry = connectorError.retryable && retryCount < Math.max(1, state.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    // Out of tries means failed, for the learners as well as for the batch.
    const status = willRetry ? "queued" : connectorError.retryable ? "failed" : "manual_review";
    await updateMemberships(roster, {
      enrollmentStatus: status,
      lastEnrollmentFailureCode: connectorError.code,
      lastEnrollmentFailureMessage: connectorError.message,
      lastEnrollmentSyncAt: now(),
    });
    await closeClaim(
      claim,
      now(),
      {
        lastFailureCode: connectorError.code,
        lastFailureMessage: connectorError.message,
        nextRunAt: willRetry ? calculateNextRunAt(retryCount, now()) : null,
        retryCount,
        status,
      },
      { ...attempt, retryable: connectorError.retryable, status: connectorError.retryable ? "failed" : "manual_review" },
    );
    await bustDashboardCaches();
    return report(status, connectorError.message, willRetry ? { queuedCount: roster.length } : { failedCount: roster.length });
  }
}

export async function processQueuedEnrollmentSyncJobs(actor: AuthSession, input: { limit?: number; requestId?: string } = {}, dependencies: ProcessDependencies = {}): Promise<ProcessEnrollmentSyncJobsResult> {
  await connectToDatabase();
  ensureCanProcessBatchSync(actor);

  const connector = dependencies.connector ?? createSidhConnector();
  const rateLimiter = dependencies.rateLimiter ?? createInMemoryRateLimiter(FALLBACK_RATE_LIMITER_PER_SEC);
  const circuitBreaker = dependencies.circuitBreaker ?? createInMemoryCircuitBreaker(FALLBACK_CIRCUIT_BREAKER_OPTIONS);
  const now = dependencies.now ?? (() => new Date());
  const limit = Math.max(1, Math.min(input.limit ?? DEFAULT_BATCH_LIMIT, 5_000));
  const concurrency = Math.max(1, Math.min(dependencies.concurrency ?? DEFAULT_CONCURRENCY, limit));

  const jobs = await runConcurrentPool(limit, concurrency, () =>
    claimAndProcessNextEnrollmentSync(connector, rateLimiter, circuitBreaker, now),
  );

  return {
    cancelledCount: jobs.reduce((total, job) => total + job.cancelledCount, 0),
    jobs,
    manualReviewCount: jobs.filter((job) => job.status === "manual_review").length,
    processedCount: jobs.length,
    retryScheduledCount: jobs.filter((job) => job.status === "queued").length,
    succeededCount: jobs.filter((job) => job.status === "succeeded").length,
  };
}

/** Starts the always-on enrollment worker for this process, driven by the active queue driver. */
export function startEnrollmentSyncWorker(options: { concurrency?: number } = {}) {
  const env = getEnv();
  const runtime = getSidhRuntime();
  const driver = getQueueDriver();
  const concurrency = Math.max(1, options.concurrency ?? env.SIDH_PUSH_CONCURRENCY);

  return driver.runWorker(
    ENROLLMENT_SYNC_QUEUE,
    async () => {
      const result = await claimAndProcessNextEnrollmentSync(runtime.connector, runtime.rateLimiter, runtime.circuitBreaker, () => new Date());
      return result !== null;
    },
    {
      concurrency,
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    },
  );
}

/** Wakes up the enrollment worker immediately instead of waiting for the next poll tick. */
export async function notifyEnrollmentSyncQueue() {
  await getQueueDriver().notify(ENROLLMENT_SYNC_QUEUE);
}