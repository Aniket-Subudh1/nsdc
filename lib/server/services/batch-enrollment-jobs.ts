import {
  BATCH_ENROLLMENT_PURPOSE_MULTI,
  buildBatchEnrollmentWorkbook,
  formatBatchEnrollmentLabel,
  isMultiBatchEnrollmentWorkbook,
  parseBatchEnrollmentWorkbook,
  type ParsedBatchEnrollmentRow,
} from "@/lib/batch-enrollment-workbook";
import { resolveBatchSize } from "@/lib/batch-size";
import { type CompletedCourseListMode } from "@/lib/completed-course-list-filter";
import { applyCompletedCourseEligibility } from "@/lib/server/services/completed-course-learners";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { connectToDatabase } from "@/lib/server/mongodb";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchEnrollmentJobModel } from "@/lib/server/models/batch-enrollment-job";
import { BatchEnrollmentRowModel } from "@/lib/server/models/batch-enrollment-row";
import { BatchModel } from "@/lib/server/models/batch";
import { CandidateModel } from "@/lib/server/models/candidate";
import { CourseModel } from "@/lib/server/models/course";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import { canAccessCenters, canManageBatches, getPermissionsForRoles } from "@/lib/server/rbac";
import { writeAuditLog } from "@/lib/server/services/audit";
import { readWorkbookSheetsFromArrayBuffer } from "@/lib/spreadsheet/node";
import {
  addLearners,
  assertRosterCanChange,
  type ConflictingBatch,
  evaluateCandidateBatchAssignment,
  listConflictingCandidateIdsForBatch,
  loadConflictingBatches,
  loadBatchSidhIdHolders,
  rememberSidhIdHolder,
} from "@/lib/server/services/batches";
import { type AuthSession } from "@/lib/server/services/session";
import { type CreateBatchEnrollmentJobInput } from "@/lib/server/validation";

const UNASSIGNED_CENTER_ID = "unassigned";

type BatchAssignmentContext = {
  allowCandidateOverlap?: boolean;
  batchCode: string;
  batchId: string;
  batchName?: string | null;
  batchSize?: number;
  candidateCount?: number;
  centerId: string;
  courseId: string;
  endDate: Date;
  startDate: Date;
};

type ServiceCandidate = {
  candidateId: string;
  centerId: string;
  centerName?: string | null;
  dateOfBirth: Date | string;
  fullName: string;
  mobileNumber: string;
  programId: string;
  registrationMode: string;
  sidhCandidateId?: string | null;
  syncState?: { status?: string | null } | null;
};

function toIsoDate(value?: Date | null) {
  return value ? value.toISOString() : null;
}

function normalizeString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function ensureCanWriteBatches(actor: AuthSession) {
  if (!canManageBatches(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to manage batches");
  }
}

function ensureCanReadBatches(actor: AuthSession) {
  if (!getPermissionsForRoles(actor.user.roles).includes("batches:read")) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to batches");
  }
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

async function getBatchOrThrow(batchId: string) {
  const batch = await BatchModel.findOne({ batchId });

  if (!batch) {
    throw new ApiError(404, "BATCH_NOT_FOUND", "Batch not found");
  }

  return batch as BatchAssignmentContext & { sidhBatchId?: string | null; status: string };
}

async function loadBatchWithScope(actor: AuthSession, batchId: string) {
  const batch = await getBatchOrThrow(batchId);
  resolveScopedCenterFilter(actor, batch.centerId);
  return batch;
}

async function ensureCourse(courseId: string) {
  const course = await CourseModel.findOne({ courseId }).select({
    courseId: 1,
    courseName: 1,
    minimumAge: 1,
    programIds: 1,
  });

  if (!course) {
    throw new ApiError(404, "COURSE_NOT_FOUND", "Course not found");
  }

  return course as { courseId: string; courseName: string; minimumAge: number; programIds?: string[] };
}

function serializeEnrollmentJob(job: {
  batchId: string;
  committedAt?: Date | null;
  committedRows: number;
  createdAt?: Date;
  createdByUserId?: string | null;
  duplicateRows: number;
  enrollmentJobId: string;
  invalidRows: number;
  status: string;
  totalRows: number;
  updatedAt?: Date;
  validRows: number;
}) {
  return {
    batchId: job.batchId,
    committedAt: toIsoDate(job.committedAt),
    committedRows: job.committedRows,
    createdAt: toIsoDate(job.createdAt),
    createdByUserId: job.createdByUserId ?? null,
    duplicateRows: job.duplicateRows,
    enrollmentJobId: job.enrollmentJobId,
    id: job.enrollmentJobId,
    invalidRows: job.invalidRows,
    status: job.status,
    totalRows: job.totalRows,
    updatedAt: toIsoDate(job.updatedAt),
    validRows: job.validRows,
  };
}

function serializeEnrollmentRow(row: {
  candidateId: string;
  candidateMobileNumber?: string | null;
  candidateName?: string | null;
  enrollmentJobId: string;
  rowId: string;
  rowNumber: number;
  status: string;
  validationErrors?: Array<{ field?: string | null; message: string }>;
}) {
  return {
    candidateId: row.candidateId,
    candidateMobileNumber: row.candidateMobileNumber ?? null,
    candidateName: row.candidateName ?? null,
    enrollmentJobId: row.enrollmentJobId,
    errors: row.validationErrors ?? [],
    rowId: row.rowId,
    rowNumber: row.rowNumber,
    status: row.status,
  };
}

export async function applyBatchEnrollmentEligibilityFilters(
  actor: AuthSession,
  batchId: string,
  filter: Record<string, unknown>,
  andConditions: Array<Record<string, unknown>>,
  options: { userCenterId?: string } = {},
) {
  const batch = await loadBatchWithScope(actor, batchId);
  const course = await ensureCourse(batch.courseId);

  filter.sidhCandidateId = { $exists: true, $ne: null, $nin: [""] };
  andConditions.push({
    $or: [
      { "syncState.status": { $in: ["linked", "synced"] } },
      { "syncState.status": { $exists: false } },
      { "syncState.status": null },
    ],
  });

  const preferredCenterId = options.userCenterId?.trim() || (batch.centerId !== UNASSIGNED_CENTER_ID ? batch.centerId : undefined);
  if (preferredCenterId) {
    const scopedCenterFilter = resolveScopedCenterFilter(actor, preferredCenterId);
    const centerIds = typeof scopedCenterFilter === "string"
      ? [scopedCenterFilter]
      : Array.isArray(scopedCenterFilter)
        ? scopedCenterFilter
        : [preferredCenterId];

    // Include direct-registration learners (synthetic centers) so they can be enrolled into a real TC batch.
    andConditions.push({
      $or: [
        { centerId: { $in: centerIds } },
        { centerId: "candidate_registration" },
        { centerId: { $regex: "^candidate_center_" } },
      ],
    });
  }

  // Do not filter by course.programIds: candidate.programId stores SIDH registration labels
  // (e.g. "NSQF School"), which are a different concept from internal program masters.

  if (course.minimumAge && batch.startDate) {
    const maxDateOfBirth = new Date(batch.startDate);
    maxDateOfBirth.setUTCFullYear(maxDateOfBirth.getUTCFullYear() - course.minimumAge);
    filter.dateOfBirth = { $lte: maxDateOfBirth };
  }

  const excludedCandidateIds = new Set<string>();
  const existingInBatch = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  for (const membership of existingInBatch) {
    excludedCandidateIds.add(membership.candidateId);
  }

  for (const candidateId of await listConflictingCandidateIdsForBatch(batch)) {
    excludedCandidateIds.add(candidateId);
  }

  if (excludedCandidateIds.size > 0) {
    filter.candidateId = { $nin: [...excludedCandidateIds] };
  }

  return { batch, course };
}

type EnrollmentInputRow = ParsedBatchEnrollmentRow;

type EnrollmentSource = {
  fileBatchCode?: string;
  fileName?: string;
  retargetedFromBatchId?: string;
  type: "manual" | "workbook";
};

async function stageBatchEnrollmentRows(
  actor: AuthSession,
  batchId: string,
  inputRows: EnrollmentInputRow[],
  requestId?: string,
  source: EnrollmentSource = { type: "manual" },
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const course = await ensureCourse(batch.courseId);

  if (inputRows.length === 0) {
    throw new ApiError(400, "CANDIDATE_REQUIRED", "Select at least one learner to stage enrollment");
  }

  // Said now, not only when the checked list is saved.
  await assertRosterCanChange(batch, "add");

  const candidateIds = inputRows.map((row) => normalizeString(row.candidateId)).filter(Boolean);
  const uniqueCandidateIds = [...new Set(candidateIds)];
  const existingBatchCandidates = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  const existingIds = new Set(existingBatchCandidates.map((item) => item.candidateId));
  const batchCapacity = resolveBatchSize(batch.batchSize);
  const remainingCapacity = Math.max(batchCapacity - existingIds.size, 0);
  const evaluationContext = {
    conflictingBatches: await loadConflictingBatches(batch),
    existingBatchCandidateIds: existingIds,
    sidhIdHolders: await loadBatchSidhIdHolders(batch.batchId),
  };

  const candidates = (await CandidateModel.find({ candidateId: { $in: uniqueCandidateIds } }).select({
    candidateId: 1,
    centerId: 1,
    dateOfBirth: 1,
    fullName: 1,
    mobileNumber: 1,
    programId: 1,
    registrationMode: 1,
    sidhCandidateId: 1,
    syncState: 1,
  })) as ServiceCandidate[];

  const candidateMap = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));
  const rows: Array<Record<string, unknown>> = [];
  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;
  let stagedValidCount = 0;
  const seenCandidateIds = new Set<string>();

  inputRows.forEach((inputRow) => {
    const rowId = createPrefixedId("benr");
    const rowNumber = inputRow.rowNumber;
    const candidateId = normalizeString(inputRow.candidateId);
    const candidate = candidateMap.get(candidateId);

    if (inputRow.errors.length > 0) {
      invalidRows += 1;
      rows.push({
        rowId,
        rowNumber,
        candidateId,
        candidateName: candidate?.fullName ?? null,
        candidateMobileNumber: candidate?.mobileNumber ?? null,
        status: "invalid",
        validationErrors: inputRow.errors,
      });
      return;
    }

    if (seenCandidateIds.has(candidateId)) {
      duplicateRows += 1;
      rows.push({
        rowId,
        rowNumber,
        candidateId,
        candidateName: candidate?.fullName ?? null,
        candidateMobileNumber: candidate?.mobileNumber ?? null,
        status: "duplicate",
        validationErrors: [{ field: "candidateId", message: "Learner appears more than once in the uploaded selection" }],
      });
      return;
    }
    seenCandidateIds.add(candidateId);

    if (!candidate) {
      invalidRows += 1;
      rows.push({
        rowId,
        rowNumber,
        candidateId,
        candidateName: null,
        candidateMobileNumber: null,
        status: "invalid",
        validationErrors: [{ field: "candidateId", message: "Learner does not exist" }],
      });
      return;
    }

    const evaluation = evaluateCandidateBatchAssignment(batch, course, candidate, evaluationContext);

    if (evaluation.status === "duplicate") {
      duplicateRows += 1;
      rows.push({
        rowId,
        rowNumber,
        candidateId,
        candidateName: candidate.fullName,
        candidateMobileNumber: candidate.mobileNumber,
        status: "duplicate",
        validationErrors: evaluation.errors,
      });
      return;
    }

    if (evaluation.status === "invalid") {
      invalidRows += 1;
      rows.push({
        rowId,
        rowNumber,
        candidateId,
        candidateName: candidate.fullName,
        candidateMobileNumber: candidate.mobileNumber,
        status: "invalid",
        validationErrors: evaluation.errors,
      });
      return;
    }

    if (stagedValidCount >= remainingCapacity) {
      invalidRows += 1;
      rows.push({
        rowId,
        rowNumber,
        candidateId,
        candidateName: candidate.fullName,
        candidateMobileNumber: candidate.mobileNumber,
        status: "invalid",
        validationErrors: [{ message: `No seat left: the batch has ${batchCapacity} seats, ${existingIds.size} taken before and ${stagedValidCount} by learners higher up in this list` }],
      });
      return;
    }

    stagedValidCount += 1;
    validRows += 1;
    // A later row with the same NSDC_SIDH ID is then flagged against this learner.
    rememberSidhIdHolder(evaluationContext.sidhIdHolders, candidate);
    rows.push({
      rowId,
      rowNumber,
      candidateId,
      candidateName: candidate.fullName,
      candidateMobileNumber: candidate.mobileNumber,
      status: "valid",
      validationErrors: [],
    });
  });

  const enrollmentJobId = createPrefixedId("bejob");
  const job = await BatchEnrollmentJobModel.create({
    enrollmentJobId,
    batchId: batch.batchId,
    status: "staged",
    totalRows: inputRows.length,
    validRows,
    invalidRows,
    duplicateRows,
    committedRows: 0,
    createdByUserId: actor.user.id,
  });

  await BatchEnrollmentRowModel.insertMany(
    rows.map((row) => ({
      ...row,
      enrollmentJobId,
    })),
  );

  await writeAuditLog({
    action: "batch.enrollment.staged",
    actorUserId: actor.user.id,
    entityId: enrollmentJobId,
    entityType: "batch_enrollment_job",
    metadata: {
      batchId: batch.batchId,
      totalRows: inputRows.length,
      validRows,
      invalidRows,
      duplicateRows,
      source: source.type,
      fileName: source.fileName ?? null,
      fileBatchCode: source.fileBatchCode ?? null,
      retargetedFromBatchId: source.retargetedFromBatchId ?? null,
    },
    requestId,
  });

  return serializeEnrollmentJob(job);
}

export async function createBatchEnrollmentJob(
  actor: AuthSession,
  batchId: string,
  input: CreateBatchEnrollmentJobInput,
  requestId?: string,
) {
  return stageBatchEnrollmentRows(
    actor,
    batchId,
    input.candidateIds.map((candidateId, index) => ({
      candidateId,
      errors: [],
      rowNumber: index + 1,
    })),
    requestId,
  );
}

const BATCH_ENROLLMENT_EXPORT_MAX_ROWS = 50_000;

export async function buildBatchEnrollmentTemplate(
  actor: AuthSession,
  batchId: string,
  options: { completedCourse?: CompletedCourseListMode } = {},
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const filter: Record<string, unknown> = {};
  const andConditions: Array<Record<string, unknown>> = [];
  const { batch, course } = await applyBatchEnrollmentEligibilityFilters(actor, batchId, filter, andConditions);
  await applyCompletedCourseEligibility(filter, andConditions, options.completedCourse);
  if (andConditions.length > 0) {
    filter.$and = andConditions;
  }

  const total = await CandidateModel.countDocuments(filter);
  if (total > BATCH_ENROLLMENT_EXPORT_MAX_ROWS) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_EXPORT_TOO_LARGE",
      `Eligible learner export is limited to ${BATCH_ENROLLMENT_EXPORT_MAX_ROWS.toLocaleString()} rows`,
    );
  }

  const candidates = (await CandidateModel.find(filter)
    .sort({ fullName: 1, candidateId: 1 })
    .limit(BATCH_ENROLLMENT_EXPORT_MAX_ROWS)
    .lean()) as ServiceCandidate[];
  const batchName = normalizeString(batch.batchName) || batch.batchCode;
  const buffer = await buildBatchEnrollmentWorkbook(
    {
      batchCode: batch.batchCode,
      batchId: batch.batchId,
      batchName,
      courseId: batch.courseId,
      courseName: course.courseName,
    },
    candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      centerName: candidate.centerName,
      fullName: candidate.fullName,
      mobileNumber: candidate.mobileNumber,
      sidhCandidateId: candidate.sidhCandidateId,
    })),
  );

  return {
    buffer,
    fileName: `batch_enrollment_${batch.batchCode.replace(/[^A-Za-z0-9_-]/g, "_")}.xlsx`,
    total,
  };
}

export type CreateBatchEnrollmentJobFromWorkbookOptions = {
  retargetToSelectedBatch?: boolean;
};

function readEnrollmentWorkbookSheets(workbookBuffer: ArrayBuffer) {
  return readWorkbookSheetsFromArrayBuffer(workbookBuffer, { defaultValue: "" }).catch((error) => {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_UNREADABLE",
      error instanceof Error
        ? `Unable to read the Excel file. Download a fresh learner list and try again. (${error.message})`
        : "Unable to read the Excel file. Download a fresh learner list and try again.",
    );
  });
}

function assertEnrollmentWorkbookSheets(parsed: ReturnType<typeof parseBatchEnrollmentWorkbook>) {
  if (!parsed.hasLearnerSheet || !parsed.hasMetadataSheet) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_INVALID",
      'The workbook must contain the original "Learners" and "Metadata" sheets',
    );
  }
}

function assertEnrollmentSelection(parsed: ReturnType<typeof parseBatchEnrollmentWorkbook>) {
  if (parsed.selectedRows.length === 0) {
    throw new ApiError(400, "BATCH_ENROLLMENT_SELECTION_REQUIRED", 'Mark at least one learner as "Yes" in the Enroll? column');
  }
}

function workbookMismatchError(
  file: { batchCode?: string | null; batchId?: string | null; batchName?: string | null },
  selected: { batchCode?: string | null; batchId?: string | null; batchName?: string | null },
  canRetarget: boolean,
) {
  return new ApiError(
    400,
    "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
    `This list was downloaded for ${formatBatchEnrollmentLabel(file)}. You selected ${formatBatchEnrollmentLabel(selected)}. Download a fresh list for the selected batch.`,
    [{ field: "canRetarget", message: canRetarget ? "true" : "false" }],
  );
}

function mergeCandidateIdNin(filter: Record<string, unknown>, extraIds: string[]) {
  if (extraIds.length === 0) {
    return;
  }

  const current = filter.candidateId;
  const existing =
    current && typeof current === "object" && current !== null && "$nin" in current && Array.isArray(current.$nin)
      ? current.$nin.map((value) => String(value))
      : [];
  filter.candidateId = { $nin: [...new Set([...existing, ...extraIds])] };
}

async function loadCenterName(centerId: string) {
  if (!centerId || centerId === UNASSIGNED_CENTER_ID) {
    return centerId || "Unassigned";
  }

  const center = await TrainingCenterModel.findOne({ centerId }).select({ centerName: 1 });
  return ((center as { centerName?: string } | null)?.centerName ?? centerId).trim() || centerId;
}

async function loadBatchesInOrder(actor: AuthSession, batchIds: string[]) {
  const uniqueIds = [...new Set(batchIds.map((batchId) => normalizeString(batchId)).filter(Boolean))];
  if (uniqueIds.length === 0) {
    throw new ApiError(400, "BATCH_REQUIRED", "Select at least one batch");
  }

  const batches = [];
  for (const batchId of uniqueIds) {
    batches.push(await loadBatchWithScope(actor, batchId));
  }
  return batches;
}

function assertSharedCourseAndCenter(batches: BatchAssignmentContext[]) {
  const [first, ...rest] = batches;
  if (!first) {
    throw new ApiError(400, "BATCH_REQUIRED", "Select at least one batch");
  }

  for (const batch of rest) {
    if (batch.courseId !== first.courseId || batch.centerId !== first.centerId) {
      throw new ApiError(
        400,
        "BATCH_ENROLLMENT_DISTRIBUTE_SCOPE",
        "Selected batches must share the same course and training center",
      );
    }
  }
}

export async function createBatchEnrollmentJobFromWorkbook(
  actor: AuthSession,
  batchId: string,
  fileName: string,
  workbookBuffer: ArrayBuffer,
  requestId?: string,
  options: CreateBatchEnrollmentJobFromWorkbookOptions = {},
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);
  const batch = await loadBatchWithScope(actor, batchId);

  const parsed = parseBatchEnrollmentWorkbook(await readEnrollmentWorkbookSheets(workbookBuffer));
  assertEnrollmentWorkbookSheets(parsed);
  if (isMultiBatchEnrollmentWorkbook(parsed.metadata)) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_INVALID",
      "This workbook is for filling multiple batches. Use Fill multiple batches to upload it.",
    );
  }

  const courseMatches = parsed.metadata.courseId === batch.courseId;
  const batchMatches = parsed.metadata.batchId === batch.batchId;
  const canRetarget = courseMatches && Boolean(parsed.metadata.batchId) && !batchMatches;
  if (!batchMatches || !courseMatches) {
    if (!(options.retargetToSelectedBatch && canRetarget)) {
      throw workbookMismatchError(parsed.metadata, batch, canRetarget);
    }
  }
  assertEnrollmentSelection(parsed);

  return stageBatchEnrollmentRows(
    actor,
    batchId,
    parsed.selectedRows,
    requestId,
    {
      fileBatchCode: parsed.metadata.batchCode || undefined,
      fileName,
      retargetedFromBatchId: options.retargetToSelectedBatch && canRetarget ? parsed.metadata.batchId : undefined,
      type: "workbook",
    },
  );
}

export async function buildMultiBatchEnrollmentTemplate(actor: AuthSession, batchIds: string[]) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batches = await loadBatchesInOrder(actor, batchIds);
  assertSharedCourseAndCenter(batches);
  const [firstBatch] = batches;
  if (!firstBatch) {
    throw new ApiError(400, "BATCH_REQUIRED", "Select at least one batch");
  }

  const filter: Record<string, unknown> = {};
  const andConditions: Array<Record<string, unknown>> = [];
  const { course } = await applyBatchEnrollmentEligibilityFilters(actor, firstBatch.batchId, filter, andConditions);
  await applyCompletedCourseEligibility(filter, andConditions);

  const extraExcluded = new Set<string>();
  for (const batch of batches.slice(1)) {
    const memberships = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{
      candidateId: string;
    }>;
    for (const membership of memberships) {
      extraExcluded.add(membership.candidateId);
    }
    for (const candidateId of await listConflictingCandidateIdsForBatch(batch)) {
      extraExcluded.add(candidateId);
    }
  }
  mergeCandidateIdNin(filter, [...extraExcluded]);
  if (andConditions.length > 0) {
    filter.$and = andConditions;
  }

  const total = await CandidateModel.countDocuments(filter);
  if (total > BATCH_ENROLLMENT_EXPORT_MAX_ROWS) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_EXPORT_TOO_LARGE",
      `Eligible learner export is limited to ${BATCH_ENROLLMENT_EXPORT_MAX_ROWS.toLocaleString()} rows`,
    );
  }

  const candidates = (await CandidateModel.find(filter)
    .sort({ fullName: 1, candidateId: 1 })
    .limit(BATCH_ENROLLMENT_EXPORT_MAX_ROWS)
    .lean()) as ServiceCandidate[];
  const centerName = await loadCenterName(firstBatch.centerId);
  const buffer = await buildBatchEnrollmentWorkbook(
    {
      batchCode: "MULTI",
      batchId: "",
      batchName: "Multiple batches",
      centerId: firstBatch.centerId,
      centerName,
      courseId: firstBatch.courseId,
      courseName: course.courseName,
      purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
    },
    candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      centerName: candidate.centerName,
      fullName: candidate.fullName,
      mobileNumber: candidate.mobileNumber,
      sidhCandidateId: candidate.sidhCandidateId,
    })),
  );

  const courseSlug = course.courseName.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || firstBatch.courseId;
  return {
    buffer,
    fileName: `batch_enrollment_${courseSlug}_multi.xlsx`,
    total,
  };
}

export async function createMultiBatchEnrollmentJobsFromWorkbook(
  actor: AuthSession,
  batchIds: string[],
  fileName: string,
  workbookBuffer: ArrayBuffer,
  requestId?: string,
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batches = await loadBatchesInOrder(actor, batchIds);
  assertSharedCourseAndCenter(batches);
  const [firstBatch] = batches;
  if (!firstBatch) {
    throw new ApiError(400, "BATCH_REQUIRED", "Select at least one batch");
  }

  const parsed = parseBatchEnrollmentWorkbook(await readEnrollmentWorkbookSheets(workbookBuffer));
  assertEnrollmentWorkbookSheets(parsed);
  if (!isMultiBatchEnrollmentWorkbook(parsed.metadata)) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_INVALID",
      'Upload a "Fill multiple batches" workbook. Single-batch lists must use Bulk upload.',
    );
  }
  if (parsed.metadata.courseId !== firstBatch.courseId || parsed.metadata.centerId !== firstBatch.centerId) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
      "This learner list was downloaded for a different course or training center. Download a fresh list for the selected batches.",
    );
  }
  assertEnrollmentSelection(parsed);

  for (const batch of batches) {
    try {
      await assertRosterCanChange(batch, "add");
    } catch (error) {
      if (error instanceof ApiError) {
        throw new ApiError(error.status, error.errorCode, `${batch.batchName?.trim() || batch.batchCode}: ${error.message} Take this batch out of the selection to fill the others.`);
      }
      throw error;
    }
  }

  /** Learners who got no seat, each with the reason. */
  const leftovers: Array<{ candidateId: string; candidateName: string | null; reason: string; rowNumber: number }> = [];
  const uniqueRows: ParsedBatchEnrollmentRow[] = [];
  const seenCandidateIds = new Set<string>();
  for (const row of parsed.selectedRows) {
    const candidateId = normalizeString(row.candidateId);
    if (!candidateId || row.errors.length > 0 || seenCandidateIds.has(candidateId)) {
      const reason = row.errors.map((error) => error.message).join("; ") || (candidateId ? "Learner appears more than once in the file" : "Candidate ID is missing in this row");
      leftovers.push({ candidateId, candidateName: null, reason, rowNumber: row.rowNumber });
      continue;
    }
    seenCandidateIds.add(candidateId);
    uniqueRows.push(row);
  }

  const course = await ensureCourse(firstBatch.courseId);
  const candidates = (await CandidateModel.find({
    candidateId: { $in: uniqueRows.map((row) => normalizeString(row.candidateId)) },
  }).select({
    candidateId: 1,
    centerId: 1,
    dateOfBirth: 1,
    fullName: 1,
    mobileNumber: 1,
    programId: 1,
    registrationMode: 1,
    sidhCandidateId: 1,
    syncState: 1,
  })) as ServiceCandidate[];
  const candidateMap = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));

  const remainingByBatch = new Map<string, number>();
  const evaluationContextByBatch = new Map<
    string,
    {
      conflictingBatches: Map<string, ConflictingBatch>;
      existingBatchCandidateIds: Set<string>;
      sidhIdHolders: Awaited<ReturnType<typeof loadBatchSidhIdHolders>>;
    }
  >();
  for (const batch of batches) {
    const existing = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{
      candidateId: string;
    }>;
    const existingIds = new Set(existing.map((item) => item.candidateId));
    remainingByBatch.set(batch.batchId, Math.max(resolveBatchSize(batch.batchSize) - existingIds.size, 0));
    evaluationContextByBatch.set(batch.batchId, {
      conflictingBatches: await loadConflictingBatches(batch),
      existingBatchCandidateIds: existingIds,
      sidhIdHolders: await loadBatchSidhIdHolders(batch.batchId),
    });
  }

  const rowsByBatch = new Map<string, ParsedBatchEnrollmentRow[]>();
  for (const row of uniqueRows) {
    const candidateId = normalizeString(row.candidateId);
    const candidate = candidateMap.get(candidateId);
    if (!candidate) {
      leftovers.push({ candidateId, candidateName: null, reason: "Learner does not exist", rowNumber: row.rowNumber });
      continue;
    }

    // Every batch is asked, also the full ones, to tell "no seat left" from "may not join".
    const answers = batches.map((batch) => ({
      batch,
      evaluation: evaluateCandidateBatchAssignment(batch, course, candidate, evaluationContextByBatch.get(batch.batchId)!),
      hasSeat: (remainingByBatch.get(batch.batchId) ?? 0) > 0,
    }));
    const target = answers.find(({ evaluation, hasSeat }) => hasSeat && evaluation.status === "valid")?.batch;

    if (!target) {
      const fitsSomewhere = answers.some(({ evaluation }) => evaluation.status === "valid");
      const reasons = [...new Set(answers.flatMap(({ evaluation }) => evaluation.errors.map((error) => error.message)))];
      leftovers.push({
        candidateId,
        candidateName: candidate.fullName,
        reason: fitsSomewhere ? "No seat left in the selected batches" : reasons.join("; "),
        rowNumber: row.rowNumber,
      });
      continue;
    }

    remainingByBatch.set(target.batchId, (remainingByBatch.get(target.batchId) ?? 0) - 1);
    rememberSidhIdHolder(evaluationContextByBatch.get(target.batchId)?.sidhIdHolders, candidate);
    const current = rowsByBatch.get(target.batchId) ?? [];
    current.push(row);
    rowsByBatch.set(target.batchId, current);
  }

  const createdJobIds: string[] = [];
  try {
    const allocations = [];
    for (const batch of batches) {
      const rows = rowsByBatch.get(batch.batchId) ?? [];
      if (rows.length === 0) {
        allocations.push({
          batchCode: batch.batchCode,
          batchId: batch.batchId,
          batchName: batch.batchName ?? null,
          job: null,
          selectedRows: 0,
        });
        continue;
      }

      const job = await stageBatchEnrollmentRows(actor, batch.batchId, rows, requestId, {
        fileName,
        type: "workbook",
      });
      createdJobIds.push(job.enrollmentJobId);
      allocations.push({
        batchCode: batch.batchCode,
        batchId: batch.batchId,
        batchName: batch.batchName ?? null,
        job,
        selectedRows: rows.length,
      });
    }

    return {
      allocations,
      leftoverCandidateIds: leftovers.map((leftover) => leftover.candidateId),
      leftoverCount: leftovers.length,
      leftovers: leftovers.sort((left, right) => left.rowNumber - right.rowNumber),
      purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
    };
  } catch (error) {
    if (createdJobIds.length > 0) {
      await BatchEnrollmentRowModel.deleteMany({ enrollmentJobId: { $in: createdJobIds } });
      await BatchEnrollmentJobModel.deleteMany({ enrollmentJobId: { $in: createdJobIds } });
    }
    throw error;
  }
}

export async function commitMultiBatchEnrollmentJobs(
  actor: AuthSession,
  jobs: Array<{ batchId: string; enrollmentJobId: string }>,
  requestId?: string,
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const committed = [];
  const failed: Array<{ batchId: string; enrollmentJobId: string; message: string }> = [];
  for (const job of jobs) {
    try {
      committed.push(await commitBatchEnrollmentJob(actor, job.batchId, job.enrollmentJobId, requestId));
    } catch (error) {
      failed.push({
        batchId: job.batchId,
        enrollmentJobId: job.enrollmentJobId,
        message:
          error instanceof ApiError || error instanceof Error ? error.message : "Unable to commit batch enrollment",
      });
    }
  }
  return { failed, jobs: committed };
}

export async function getBatchEnrollmentJob(actor: AuthSession, batchId: string, enrollmentJobId: string) {
  await connectToDatabase();
  ensureCanReadBatches(actor);
  await loadBatchWithScope(actor, batchId);

  const job = await BatchEnrollmentJobModel.findOne({ enrollmentJobId, batchId });

  if (!job) {
    throw new ApiError(404, "ENROLLMENT_JOB_NOT_FOUND", "Batch enrollment job not found");
  }

  return serializeEnrollmentJob(job);
}

export async function listBatchEnrollmentRows(
  actor: AuthSession,
  batchId: string,
  enrollmentJobId: string,
  page: number,
  pageSize: number,
  status?: string,
) {
  await connectToDatabase();
  ensureCanReadBatches(actor);
  await loadBatchWithScope(actor, batchId);

  const job = await BatchEnrollmentJobModel.findOne({ enrollmentJobId, batchId });

  if (!job) {
    throw new ApiError(404, "ENROLLMENT_JOB_NOT_FOUND", "Batch enrollment job not found");
  }

  const filter: Record<string, unknown> = { enrollmentJobId };
  if (status) {
    filter.status = status;
  }

  const skip = (page - 1) * pageSize;
  const [items, total] = await Promise.all([
    BatchEnrollmentRowModel.find(filter).sort({ rowNumber: 1 }).skip(skip).limit(pageSize).lean(),
    BatchEnrollmentRowModel.countDocuments(filter),
  ]);

  return {
    items: items.map((row) => serializeEnrollmentRow(row as Record<string, unknown> & typeof items[number])),
    page,
    pageSize,
    total,
  };
}

export async function commitBatchEnrollmentJob(actor: AuthSession, batchId: string, enrollmentJobId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);
  await loadBatchWithScope(actor, batchId);

  const job = await BatchEnrollmentJobModel.findOne({ enrollmentJobId, batchId });

  if (!job) {
    throw new ApiError(404, "ENROLLMENT_JOB_NOT_FOUND", "Batch enrollment job not found");
  }

  if (job.status === "committed") {
    throw new ApiError(409, "ENROLLMENT_ALREADY_COMMITTED", "This enrollment job has already been committed");
  }

  const validRows = await BatchEnrollmentRowModel.find({ enrollmentJobId, status: "valid" }).sort({ rowNumber: 1 }).lean();
  const candidateIds = validRows.map((row) => row.candidateId as string);

  if (candidateIds.length === 0) {
    throw new ApiError(400, "ENROLLMENT_ROWS_REQUIRED", "No valid learners are ready to enroll");
  }

  try {
    const { addedIds } = await addLearners(actor, batchId, { candidateIds }, requestId);
    if (addedIds.length === 0) {
      throw new ApiError(409, "ENROLLMENT_NOTHING_TO_ADD", "All of these learners are already in this batch");
    }
    await BatchEnrollmentRowModel.updateMany({ candidateId: { $in: addedIds }, enrollmentJobId, status: "valid" }, { $set: { status: "committed" } });
    // Someone else added these to the batch after the list was checked.
    await BatchEnrollmentRowModel.updateMany(
      { enrollmentJobId, status: "valid" },
      { $set: { status: "duplicate", validationErrors: [{ message: "Learner was already in this batch when the list was saved" }] } },
    );
    job.status = "committed";
    job.committedRows = addedIds.length;
    job.duplicateRows += candidateIds.length - addedIds.length;
    job.committedAt = new Date();
    await job.save();

    await writeAuditLog({
      action: "batch.enrollment.committed",
      actorUserId: actor.user.id,
      entityId: enrollmentJobId,
      entityType: "batch_enrollment_job",
      metadata: { batchId, committedRows: addedIds.length },
      requestId,
    });

    return serializeEnrollmentJob(job);
  } catch (error) {
    // Never over a save that went through in the meantime, for example after a double click.
    await BatchEnrollmentJobModel.updateOne({ enrollmentJobId, status: { $ne: "committed" } }, { $set: { status: "failed" } });
    throw error;
  }
}
