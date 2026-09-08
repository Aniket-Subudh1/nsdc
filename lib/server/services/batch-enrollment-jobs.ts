import {
  buildBatchEnrollmentWorkbook,
  parseBatchEnrollmentWorkbook,
  type ParsedBatchEnrollmentRow,
} from "@/lib/batch-enrollment-workbook";
import { resolveBatchSize } from "@/lib/batch-size";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { connectToDatabase } from "@/lib/server/mongodb";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchEnrollmentJobModel } from "@/lib/server/models/batch-enrollment-job";
import { BatchEnrollmentRowModel } from "@/lib/server/models/batch-enrollment-row";
import { BatchModel } from "@/lib/server/models/batch";
import { CandidateModel } from "@/lib/server/models/candidate";
import { CourseModel } from "@/lib/server/models/course";
import { canAccessCenters, canManageBatches, getPermissionsForRoles } from "@/lib/server/rbac";
import { writeAuditLog } from "@/lib/server/services/audit";
import { readWorkbookSheetsFromArrayBuffer } from "@/lib/spreadsheet/node";
import {
  addCandidatesToBatch,
  evaluateCandidateBatchAssignment,
  listConflictingCandidateIdsForBatch,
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

  return batch as BatchAssignmentContext & { sidhBatchId?: string | null };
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

async function stageBatchEnrollmentRows(
  actor: AuthSession,
  batchId: string,
  inputRows: EnrollmentInputRow[],
  requestId?: string,
  source: { fileName?: string; type: "manual" | "workbook" } = { type: "manual" },
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const batch = await loadBatchWithScope(actor, batchId);
  const course = await ensureCourse(batch.courseId);

  if (inputRows.length === 0) {
    throw new ApiError(400, "CANDIDATE_REQUIRED", "Select at least one learner to stage enrollment");
  }

  const candidateIds = inputRows.map((row) => normalizeString(row.candidateId)).filter(Boolean);
  const uniqueCandidateIds = [...new Set(candidateIds)];
  const existingBatchCandidates = (await BatchCandidateModel.find({ batchId: batch.batchId }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  const existingIds = new Set(existingBatchCandidates.map((item) => item.candidateId));
  const batchCapacity = resolveBatchSize(batch.batchSize);
  const remainingCapacity = Math.max(batchCapacity - existingIds.size, 0);
  const conflictingCandidateIds = new Set(await listConflictingCandidateIdsForBatch(batch));
  const evaluationContext = {
    conflictingCandidateIds,
    existingBatchCandidateIds: existingIds,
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
        validationErrors: [{ message: `Batch size must never exceed ${batchCapacity} candidates` }],
      });
      return;
    }

    stagedValidCount += 1;
    validRows += 1;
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

export async function buildBatchEnrollmentTemplate(actor: AuthSession, batchId: string) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);

  const filter: Record<string, unknown> = {};
  const andConditions: Array<Record<string, unknown>> = [];
  const { batch, course } = await applyBatchEnrollmentEligibilityFilters(actor, batchId, filter, andConditions);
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

export async function createBatchEnrollmentJobFromWorkbook(
  actor: AuthSession,
  batchId: string,
  fileName: string,
  workbookBuffer: ArrayBuffer,
  requestId?: string,
) {
  await connectToDatabase();
  ensureCanWriteBatches(actor);
  const batch = await loadBatchWithScope(actor, batchId);

  let workbookSheets: Awaited<ReturnType<typeof readWorkbookSheetsFromArrayBuffer>>;
  try {
    workbookSheets = await readWorkbookSheetsFromArrayBuffer(workbookBuffer, { defaultValue: "" });
  } catch (error) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_UNREADABLE",
      error instanceof Error
        ? `Unable to read the Excel file. Download a fresh learner list and try again. (${error.message})`
        : "Unable to read the Excel file. Download a fresh learner list and try again.",
    );
  }

  const parsed = parseBatchEnrollmentWorkbook(workbookSheets);
  if (!parsed.hasLearnerSheet || !parsed.hasMetadataSheet) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_INVALID",
      'The workbook must contain the original "Learners" and "Metadata" sheets',
    );
  }
  if (parsed.metadata.batchId !== batch.batchId || parsed.metadata.courseId !== batch.courseId) {
    throw new ApiError(
      400,
      "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
      "This learner list was downloaded for a different batch or course. Download a fresh list for the selected batch.",
    );
  }
  if (parsed.selectedRows.length === 0) {
    throw new ApiError(400, "BATCH_ENROLLMENT_SELECTION_REQUIRED", 'Mark at least one learner as "Yes" in the Enroll? column');
  }

  return stageBatchEnrollmentRows(
    actor,
    batchId,
    parsed.selectedRows,
    requestId,
    { fileName, type: "workbook" },
  );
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
    await addCandidatesToBatch(actor, batchId, { candidateIds }, requestId);
    await BatchEnrollmentRowModel.updateMany({ enrollmentJobId, status: "valid" }, { $set: { status: "committed" } });
    job.status = "committed";
    job.committedRows = candidateIds.length;
    job.committedAt = new Date();
    await job.save();

    await writeAuditLog({
      action: "batch.enrollment.committed",
      actorUserId: actor.user.id,
      entityId: enrollmentJobId,
      entityType: "batch_enrollment_job",
      metadata: { batchId, committedRows: candidateIds.length },
      requestId,
    });

    return serializeEnrollmentJob(job);
  } catch (error) {
    job.status = "failed";
    await job.save();
    throw error;
  }
}
