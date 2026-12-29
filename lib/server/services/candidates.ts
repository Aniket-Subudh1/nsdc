import { createHash } from "node:crypto";

import { z } from "zod";

import {
  buildCandidateProgramError,
  getCandidateProgramLabel,
  matchLearnerProgram,
  normalizeCandidateGender,
  normalizeCandidateNamePrefix,
  normalizeCandidateProgram,
} from "@/lib/candidate-field-options";
import { bustDashboardCaches } from "@/lib/server/cache/invalidation";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { connectToDatabase } from "@/lib/server/mongodb";
import { readWorkbookSheetsFromArrayBuffer } from "@/lib/spreadsheet/node";
import { excelRowNumber } from "@/lib/spreadsheet/shared";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { CandidateModel } from "@/lib/server/models/candidate";
import { CourseModel } from "@/lib/server/models/course";
import { CandidateImportRowModel } from "@/lib/server/models/candidate-import-row";
import { ImportJobModel } from "@/lib/server/models/import-job";
import { OutboxEventModel } from "@/lib/server/models/outbox-event";
import { ProgramModel } from "@/lib/server/models/program";
import { SectorModel } from "@/lib/server/models/sector";
import { SidhApiTransactionModel } from "@/lib/server/models/sidh-api-transaction";
import { SyncJobModel } from "@/lib/server/models/sync-job";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import {
  canAccessCenters,
  canManageCandidates,
  canManageSync,
  getPermissionsForRoles,
} from "@/lib/server/rbac";
import { writeAuditLog } from "@/lib/server/services/audit";
import { applyBatchEnrollmentEligibilityFilters } from "@/lib/server/services/batch-enrollment-jobs";
import { applyCompletedCourseEligibility, listCompletedCourseCandidateIds } from "@/lib/server/services/completed-course-learners";
import { buildTrainingProgressCondition, loadTrainingProgressIds } from "@/lib/server/services/training-progress";
import { applyCandidateSyncStatusFilter } from "@/lib/candidate-sync-groups";
import { notifyCandidateSyncQueue } from "@/lib/server/services/candidate-sync-worker";
import { listLearnerProgramNames } from "@/lib/server/services/learner-programs";
import { writeSyncEvent } from "@/lib/server/services/sync-events";
import { type AuthSession } from "@/lib/server/services/session";
import { parseUserDateInput } from "@/lib/server/sidh-payload";
import { buildCandidateExportWorkbook } from "@/lib/server/candidate-export";
import { listCandidateImportTemplateOptions } from "@/lib/server/candidate-import-template";
import {
  bulkQueueCandidateSyncSchema,
  createCandidateSchema,
  createCandidateRegistrationSchema,
  type CandidateImportInput,
  type CandidateExportQuery,
  type CandidateListQuery,
  type BulkQueueCandidateSyncInput,
  type CreateCandidateInput,
  type CreateCandidateRegistrationInput,
  type SyncJobsQuery,
  type UpdateCandidateInput,
} from "@/lib/server/validation";

type PagedList<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
};

type CandidateCreateOptions = {
  queueSync?: boolean;
  referenceCourseId?: string | null;
  referenceCourseName?: string | null;
  referenceSectorName?: string | null;
  registrationField?: "phone" | "mobileNumber";
  requestId?: string;
  skipAudit?: boolean;
  /** For saving many learners at once; the caller then clears the caches after the last one. */
  skipCacheBust?: boolean;
  sourceImportJobId?: string;
};

type AddressLike = {
  address?: string | null;
  city?: string | null;
  constituency?: string | null;
  district?: string | null;
  pinCode?: string | null;
  state?: string | null;
  tehsil?: string | null;
};

type CommunicationAddressLike = AddressLike & {
  sameAsPermanent?: boolean | null;
};

type CandidateLike = {
  candidateId: string;
  centerId: string;
  centerName?: string | null;
  communicationAddress: CommunicationAddressLike;
  countryCode?: string | null;
  createdAt?: Date;
  dateOfBirth: Date | string;
  disability: boolean;
  domicileDistrict?: string | null;
  domicileState?: string | null;
  duplicateHash: string;
  educationLevel?: string | null;
  email?: string | null;
  employmentDetails?: string | null;
  employmentStatus?: string | null;
  employed?: string | null;
  fathersName?: string | null;
  fullName: string;
  gender?: string | null;
  guardiansName?: string | null;
  heardAboutUs?: string | null;
  idNumber?: string | null;
  idType: string;
  maritalStatus?: string | null;
  mobileNumber: string;
  mothersName?: string | null;
  monthsOfPreviousExperience?: number | null;
  permanentAddress: AddressLike;
  previousExperienceSector?: string | null;
  programId: string;
  referenceCourseId?: string | null;
  referenceCourseName?: string | null;
  referenceSectorName?: string | null;
  registrationMode: "internal_registration" | "existing_sidh_link";
  religion?: string | null;
  salutation?: string | null;
  sidhCandidateId?: string | null;
  syncState?: Record<string, unknown> | null;
  trainingStatus?: string | null;
  typeOfAlternateId?: string | null;
  typeOfDisability?: string | null;
  updatedAt?: Date;
  aadhaarReferenceNo?: string | null;
  category?: string | null;
};

type ImportJobLike = {
  centerId: string;
  committedAt?: Date | null;
  committedRows: number;
  createdAt?: Date;
  duplicateRows: number;
  fileName: string;
  importJobId: string;
  invalidRows: number;
  programId: string;
  registrationMode: string;
  skippedRows?: number | null;
  status: string;
  totalRows: number;
  updatedAt?: Date;
  validRows: number;
};

type SyncJobLike = {
  attempts?: Iterable<unknown> | null;
  candidateId: string;
  createdAt?: Date;
  entityId: string;
  entityType: string;
  latestRemoteCandidateId?: string | null;
  nextRunAt?: Date;
  payloadSnapshot?: Record<string, unknown>;
  retryCount: number;
  status: string;
  syncJobId: string;
  updatedAt?: Date;
};

type SerializedCandidate = ReturnType<typeof serializeCandidate>;

function ensureCanReadCandidates(actor: AuthSession) {
  if (!getPermissionsForRoles(actor.user.roles).includes("candidates:read")) {
    throw new ApiError(403, "FORBIDDEN", "You are not allowed to see learners");
  }
}

export function ensureCanWriteCandidates(actor: AuthSession) {
  if (!canManageCandidates(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You are not allowed to change learners");
  }
}

function ensureCanReadSyncJobs(actor: AuthSession) {
  if (!getPermissionsForRoles(actor.user.roles).includes("sync:read")) {
    throw new ApiError(403, "FORBIDDEN", "You are not allowed to see what was sent to SIDH");
  }
}

function ensureCanWriteSyncJobs(actor: AuthSession) {
  if (!canManageSync(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You are not allowed to send learners to SIDH");
  }
}

export function normalizeWhitespace(value?: string | null) {
  return value?.trim().replace(/\s+/g, " ") ?? "";
}

export function normalizeFullName(value: string) {
  return normalizeWhitespace(value).toLowerCase();
}

export function normalizeIdValue(value?: string | null) {
  return value ? value.replace(/\s+/g, "").toUpperCase() : "";
}

function normalizeYesNo(value: unknown): "Yes" | "No" | "" {
  const normalized = normalizeWhitespace(String(value ?? "")).toLowerCase();

  if (normalized === "yes") {
    return "Yes";
  }

  if (normalized === "no") {
    return "No";
  }

  return "";
}

function toIsoDate(value?: Date | string | null) {
  if (!value) {
    return null;
  }

  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function parseDate(value: string) {
  const normalized = parseUserDateInput(value);

  if (!normalized) {
    throw new ApiError(400, "INVALID_DATE", "Invalid date provided");
  }

  return new Date(`${normalized}T00:00:00.000Z`);
}

function parseTemplateDate(value: unknown) {
  return parseUserDateInput(value);
}

export function normalizeMobileNumber(value: string) {
  return value.replace(/\D/g, "");
}

export function createDuplicateHash(input: {
  dateOfBirth: string;
  fullName: string;
  idNumber: string;
  idType: string;
  mobileNumber: string;
}) {
  return createHash("sha256")
    .update(
      [
        normalizeFullName(input.fullName),
        input.dateOfBirth,
        normalizeMobileNumber(input.mobileNumber),
        normalizeWhitespace(input.idType).toUpperCase(),
        normalizeIdValue(input.idNumber),
      ].join("|"),
    )
    .digest("hex");
}

async function findCandidateByMobileNumber(mobileNumber: string, excludeCandidateId?: string) {
  const normalizedMobileNumber = normalizeMobileNumber(mobileNumber);
  if (!normalizedMobileNumber) {
    return null;
  }

  return CandidateModel.findOne({
    mobileNumber: normalizedMobileNumber,
    ...(excludeCandidateId ? { candidateId: { $ne: excludeCandidateId } } : {}),
  }).select({ candidateId: 1, fullName: 1 });
}

function createSearchRegex(search?: string) {
  if (!search?.trim()) {
    return undefined;
  }

  const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "i");
}

export function resolveScopedCenterFilter(actor: AuthSession, centerId?: string) {
  const isPlatformAdmin = actor.user.roles.includes("platform_admin");

  if (centerId) {
    if (!isPlatformAdmin && !canAccessCenters(actor.user.roles, actor.user.centerIds, [centerId])) {
      throw new ApiError(403, "FORBIDDEN", "You are not allowed to use this training center");
    }

    return centerId;
  }

  if (isPlatformAdmin) {
    return undefined;
  }

  return actor.user.centerIds;
}

export async function ensureProgramExists(programId: string) {
  const program = await ProgramModel.findOne({ programId }).select({ programId: 1, name: 1, status: 1 });

  if (!program) {
    throw new ApiError(404, "PROGRAM_NOT_FOUND", "Program not found");
  }

  return program;
}

export async function ensureTrainingCenterExists(centerId: string) {
  const center = await TrainingCenterModel.findOne({ centerId }).select({ centerId: 1, centerName: 1, status: 1 });

  if (!center) {
    throw new ApiError(404, "CENTER_NOT_FOUND", "Training center not found");
  }

  return center;
}

function createTechnicalCenterId(centerName?: string | null) {
  const normalizedCenterName = normalizeWhitespace(centerName).toLowerCase();

  if (!normalizedCenterName) {
    return "candidate_registration";
  }

  return `candidate_center_${createHash("sha256").update(normalizedCenterName).digest("hex").slice(0, 12)}`;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function resolveCandidateRegistrationContext(
  actor: AuthSession,
  overrides?: Partial<CandidateImportInput> & { centerName?: string },
) {
  const centerIdOverride = overrides?.centerId?.trim();

  if (centerIdOverride) {
    const center = await ensureTrainingCenterExists(centerIdOverride);
    resolveScopedCenterFilter(actor, center.centerId);

    return {
      centerId: center.centerId,
      programId: overrides?.programId ?? "candidate_registration",
      registrationMode: overrides?.registrationMode ?? "internal_registration",
    } as const;
  }

  const centerName = normalizeWhitespace(overrides?.centerName);

  if (centerName) {
    const center = await TrainingCenterModel.findOne({
      centerName: { $regex: new RegExp(`^${escapeRegExp(centerName)}$`, "i") },
      status: "active",
    }).select({ centerId: 1, centerName: 1, status: 1 });

    if (center) {
      resolveScopedCenterFilter(actor, center.centerId);

      return {
        centerId: center.centerId,
        programId: overrides?.programId ?? "candidate_registration",
        registrationMode: overrides?.registrationMode ?? "internal_registration",
      } as const;
    }
  }

  if (actor.user.centerIds[0]) {
    return {
      centerId: actor.user.centerIds[0],
      programId: overrides?.programId ?? "candidate_registration",
      registrationMode: overrides?.registrationMode ?? "internal_registration",
    } as const;
  }

  return {
    centerId: createTechnicalCenterId(centerName),
    programId: overrides?.programId ?? "candidate_registration",
    registrationMode: overrides?.registrationMode ?? "internal_registration",
  } as const;
}

function assertLearnerMutableBeforeSidh(candidate: CandidateLike) {
  if (candidate.registrationMode === "existing_sidh_link") {
    throw new ApiError(409, "CANDIDATE_NOT_MUTABLE", "This learner was already on SIDH and cannot be changed here");
  }

  if (candidate.sidhCandidateId) {
    throw new ApiError(409, "CANDIDATE_ALREADY_SYNCED", "This learner is already on SIDH");
  }

  const status = String(candidate.syncState?.status ?? "not_queued");

  if (status === "queued" || status === "processing") {
    throw new ApiError(409, "CANDIDATE_SYNC_IN_PROGRESS", "This learner is already waiting to be sent");
  }

  // Only treat as fully synced when we actually stored a SIDH candidate ID.
  if ((status === "synced" || status === "succeeded") && candidate.sidhCandidateId) {
    throw new ApiError(409, "CANDIDATE_ALREADY_SYNCED", "This learner is already on SIDH");
  }
}

async function resolveReferenceCourseDetails(
  referenceDetails?: { courseId?: string; courseName?: string; sectorName?: string } | null,
) {
  if (referenceDetails === null) {
    return { courseId: null, courseName: null, sectorName: null };
  }

  if (!referenceDetails) {
    return { courseId: null, courseName: null, sectorName: null };
  }

  const courseId = normalizeWhitespace(referenceDetails.courseId);
  const courseNameInput = normalizeWhitespace(referenceDetails.courseName);
  const sectorNameInput = normalizeWhitespace(referenceDetails.sectorName);

  if (!courseId && !courseNameInput) {
    return { courseId: null, courseName: null, sectorName: null };
  }

  const referenceCourseSelect = {
    courseId: 1,
    courseName: 1,
    sectorId: 1,
    status: 1,
    approvalStatus: 1,
  } as const;

  function assertReferenceCourseEligible(course: {
    courseId: string;
    courseName: string;
    status?: string;
    approvalStatus?: string;
  }) {
    if (course.status !== "active" || course.approvalStatus !== "approved") {
      throw new ApiError(
        400,
        "INVALID_REFERENCE_COURSE",
        `The course "${course.courseName}" (${course.courseId}) is not approved or not in use`,
      );
    }

    return {
      courseId: course.courseId,
      courseName: course.courseName,
    };
  }

  async function resolveSectorNameForCourse(courseSectorId?: string | null, preferredSectorName?: string) {
    if (preferredSectorName) {
      return preferredSectorName;
    }

    const sectorId = normalizeWhitespace(courseSectorId);
    if (!sectorId) {
      return null;
    }

    const sector = await SectorModel.findOne({ sectorId }).select({ name: 1 });
    return normalizeWhitespace(sector?.name) || null;
  }

  let sectorIdFilter: string | undefined;
  let resolvedSectorName: string | null = sectorNameInput || null;
  if (sectorNameInput) {
    const sector = await SectorModel.findOne({
      name: { $regex: new RegExp(`^${escapeRegExp(sectorNameInput)}$`, "i") },
      status: "active",
    }).select({ sectorId: 1, name: 1 });

    if (!sector) {
      throw new ApiError(400, "INVALID_REFERENCE_SECTOR", `The sector "${sectorNameInput}" is not known. Choose it from the list`);
    }

    sectorIdFilter = sector.sectorId;
    resolvedSectorName = normalizeWhitespace(sector.name) || sectorNameInput;
  }

  if (courseId) {
    const course = await CourseModel.findOne({
      courseId,
      ...(sectorIdFilter ? { sectorId: sectorIdFilter } : {}),
    }).select(referenceCourseSelect);

    if (!course) {
      throw new ApiError(
        400,
        "INVALID_REFERENCE_COURSE",
        sectorIdFilter
          ? `The course "${courseId}" is not in the sector "${sectorNameInput}". Choose it from the list`
          : `The course "${courseId}" is not known. Choose it from the list`,
      );
    }

    return {
      ...assertReferenceCourseEligible(course),
      sectorName: await resolveSectorNameForCourse(course.sectorId, resolvedSectorName ?? undefined),
    };
  }

  const matchingCourses = await CourseModel.find({
    courseName: { $regex: new RegExp(`^${escapeRegExp(courseNameInput)}$`, "i") },
    status: "active",
    approvalStatus: "approved",
    ...(sectorIdFilter ? { sectorId: sectorIdFilter } : {}),
  })
    .select(referenceCourseSelect)
    .sort({ courseName: 1, courseId: 1 });

  if (matchingCourses.length === 0) {
    throw new ApiError(
      400,
      "INVALID_REFERENCE_COURSE",
      sectorIdFilter
        ? `The course "${courseNameInput}" is not in the sector "${sectorNameInput}". Choose it from the list`
        : `The course "${courseNameInput}" is not known. Choose it from the list`,
    );
  }

  if (matchingCourses.length > 1) {
    throw new ApiError(
      400,
      "AMBIGUOUS_REFERENCE_COURSE",
      `More than one course has the name "${courseNameInput}". Choose the sector too.`,
      [
        {
          field: "referenceDetails.courseName",
          message: `Matched ${matchingCourses.map((course) => course.courseId).join(", ")}`,
        },
      ],
    );
  }

  return {
    ...assertReferenceCourseEligible(matchingCourses[0]),
    sectorName: await resolveSectorNameForCourse(matchingCourses[0].sectorId, resolvedSectorName ?? undefined),
  };
}

function expandCandidateRegistrationInput(
  registrationInput: CreateCandidateRegistrationInput,
  context: { centerId: string; programId: string; registrationMode: "internal_registration" | "existing_sidh_link" },
): CreateCandidateInput {
  return {
    programId: registrationInput.program || context.programId,
    centerId: context.centerId,
    registrationMode: context.registrationMode,
    personalDetails: {
      salutation: registrationInput.personalDetails.namePrefix,
      fullName: registrationInput.personalDetails.firstName,
      gender: registrationInput.personalDetails.gender,
      dateOfBirth: registrationInput.personalDetails.dob,
      maritalStatus: "",
      fathersName: registrationInput.personalDetails.fatherName,
      mothersName: "",
      guardiansName: registrationInput.personalDetails.guardianName,
      religion: "",
      category: "",
      disability: false,
      typeOfDisability: "",
      educationLevel: "",
    },
    contactDetails: {
      email: registrationInput.contactDetails.email,
      countryCode: registrationInput.contactDetails.countryCode,
      mobileNumber: registrationInput.contactDetails.phone,
    },
    locationDetails: {
      state: registrationInput.locationDetails?.state ?? "",
      district: registrationInput.locationDetails?.district ?? "",
      centerName: registrationInput.locationDetails?.centerName ?? "",
    },
    identity: {
      idType: "UNSPECIFIED",
      typeOfAlternateId: "",
      aadhaarReferenceNo: "",
      idNumber: "",
    },
    domicile: {
      state: registrationInput.locationDetails?.state ?? "",
      district: registrationInput.locationDetails?.district ?? "",
    },
    permanentAddress: {
      address: "",
      state: registrationInput.locationDetails?.state ?? "",
      district: registrationInput.locationDetails?.district ?? "",
      pinCode: "",
      city: registrationInput.locationDetails?.district ?? "",
      tehsil: "",
      constituency: "",
    },
    communicationAddress: {
      sameAsPermanent: true,
      address: "",
      state: "",
      district: "",
      pinCode: "",
      city: "",
      tehsil: "",
      constituency: "",
    },
    experience: {
      trainingStatus: "Fresher",
      previousExperienceSector: "",
      monthsOfPreviousExperience: null,
      employed: "",
      employmentStatus: "",
      employmentDetails: "",
      heardAboutUs: "",
    },
  };
}

/** Validates a registration and its program together, so every problem is reported at once. */
function parseCandidateRegistration(input: unknown, programs: readonly string[]): CreateCandidateRegistrationInput {
  const result = createCandidateRegistrationSchema.safeParse(input);
  const issues = result.success ? [] : [...result.error.issues];
  const rawProgram = input && typeof input === "object" && "program" in input ? input.program : undefined;
  const program = matchLearnerProgram(rawProgram, programs);

  if (!program && !issues.some((issue) => issue.path[0] === "program")) {
    issues.unshift({ code: "custom", input: rawProgram, message: buildCandidateProgramError(programs), path: ["program"] });
  }

  if (!result.success || !program) {
    throw new z.ZodError(issues);
  }

  return { ...result.data, program };
}

function normalizeImportedRowToCandidateInput(
  row: Record<string, unknown>,
  context: { centerId: string; programId: string; registrationMode: "internal_registration" | "existing_sidh_link" },
  programs: readonly string[],
) {
  const contactDetails =
    row.contactDetails && typeof row.contactDetails === "object"
      ? (row.contactDetails as Record<string, unknown>)
      : null;

  if (contactDetails && (typeof contactDetails.phone === "string" || typeof contactDetails.phone === "number")) {
    return expandCandidateRegistrationInput(parseCandidateRegistration(row, programs), context);
  }

  return createCandidateSchema.parse(row);
}

export function serializeCandidate(candidate: CandidateLike) {
  return {
    id: candidate.candidateId,
    candidateId: candidate.candidateId,
    programId: candidate.programId,
    program: getCandidateProgramLabel(candidate.programId) || null,
    centerId: candidate.centerId,
    registrationMode: candidate.registrationMode,
    personalDetails: {
      salutation: candidate.salutation ?? null,
      fullName: candidate.fullName,
      gender: candidate.gender ?? null,
      dateOfBirth: toIsoDate(candidate.dateOfBirth)?.slice(0, 10) ?? null,
      maritalStatus: candidate.maritalStatus ?? null,
      fathersName: candidate.fathersName ?? null,
      mothersName: candidate.mothersName ?? null,
      guardiansName: candidate.guardiansName ?? null,
      religion: candidate.religion ?? null,
      disability: candidate.disability,
      typeOfDisability: candidate.typeOfDisability ?? null,
      category: candidate.category ?? null,
      educationLevel: candidate.educationLevel ?? null,
    },
    contactDetails: {
      email: candidate.email ?? null,
      mobileNumber: candidate.mobileNumber,
    },
    locationDetails: {
      state: candidate.permanentAddress?.state ?? null,
      district: candidate.permanentAddress?.district ?? candidate.domicileDistrict ?? null,
      centerName: candidate.centerName ?? null,
    },
    referenceDetails: {
      courseId: candidate.referenceCourseId ?? null,
      courseName: candidate.referenceCourseName ?? null,
      sectorName: candidate.referenceSectorName ?? null,
    },
    domicile: {
      state: candidate.domicileState ?? null,
      district: candidate.domicileDistrict ?? null,
    },
    identity: {
      idType: candidate.idType,
      typeOfAlternateId: candidate.typeOfAlternateId ?? null,
      idNumber: candidate.idNumber ?? null,
    },
    permanentAddress: candidate.permanentAddress,
    communicationAddress: candidate.communicationAddress,
    experience: {
      trainingStatus: candidate.trainingStatus ?? null,
      previousExperienceSector: candidate.previousExperienceSector ?? null,
      monthsOfPreviousExperience: candidate.monthsOfPreviousExperience ?? null,
      employed: candidate.employed ?? null,
      employmentStatus: candidate.employmentStatus ?? null,
      employmentDetails: candidate.employmentDetails ?? null,
      heardAboutUs: candidate.heardAboutUs ?? null,
    },
    sidhCandidateId: candidate.sidhCandidateId ?? null,
    syncState: candidate.syncState ?? null,
    duplicateHash: candidate.duplicateHash,
    createdAt: toIsoDate(candidate.createdAt),
    updatedAt: toIsoDate(candidate.updatedAt),
  };
}

function serializeImportJob(job: ImportJobLike) {
  return {
    id: job.importJobId,
    importJobId: job.importJobId,
    fileName: job.fileName,
    status: job.status,
    programId: job.programId,
    centerId: job.centerId,
    registrationMode: job.registrationMode,
    totalRows: job.totalRows,
    validRows: job.validRows,
    invalidRows: job.invalidRows,
    duplicateRows: job.duplicateRows,
    committedRows: job.committedRows,
    /** Rows that were ready but could not be saved; each has its reason. */
    skippedRows: job.skippedRows ?? 0,
    committedAt: toIsoDate(job.committedAt),
    createdAt: toIsoDate(job.createdAt),
    updatedAt: toIsoDate(job.updatedAt),
  };
}

function readImportRowValidationErrors(row: Record<string, unknown>) {
  const validationErrors = row.validationErrors;
  if (Array.isArray(validationErrors)) {
    return validationErrors;
  }

  const legacyErrors = row.errors;
  return Array.isArray(legacyErrors) ? legacyErrors : [];
}

function serializeImportRow(row: Record<string, unknown>) {
  return {
    rowId: row.rowId,
    rowNumber: row.rowNumber,
    status: row.status,
    errors: readImportRowValidationErrors(row),
    duplicateOfCandidateId: row.duplicateOfCandidateId ?? null,
    candidateId: row.candidateId ?? null,
    normalized: row.normalized ?? {},
  };
}

type RowProblem = { field?: string | null; message: string };

const isDuplicateKeyError = (error: unknown) => (error as { code?: number } | null)?.code === 11000;

/** For a write that found, a moment after the check, that someone else has just saved the same learner. */
function rethrowDuplicate(error: unknown): never {
  if (isDuplicateKeyError(error)) {
    throw new ApiError(409, "DUPLICATE_MOBILE_NUMBER", "A learner with this mobile number is already saved");
  }
  throw error;
}

/**
 * Why a row cannot be used, in words, so the person can correct it. Returns null for anything that is
 * not about the row itself, such as a lost database connection: that must stop the upload instead.
 */
function describeRowProblems(error: unknown): RowProblem[] | null {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => ({ field: issue.path.join(".") || null, message: issue.message }));
  }
  if (error instanceof ApiError) {
    return [{ message: error.message }, ...error.errors.map((detail) => ({ field: detail.field ?? null, message: detail.message }))];
  }
  return null;
}

/** Finds the training center a row names. A name that matches none is a mistake to correct, not to ignore. */
async function loadImportCenterResolver(actor: AuthSession) {
  const centers = (await TrainingCenterModel.find({ status: "active" }).select({ centerId: 1, centerName: 1 }).lean()) as Array<{ centerId: string; centerName: string }>;
  const byName = new Map(centers.map((center) => [normalizeWhitespace(center.centerName).toLowerCase(), center]));

  return (typedName?: string | null): { centerId?: string; problem?: RowProblem } => {
    const name = normalizeWhitespace(typedName);
    if (!name) {
      return {};
    }
    const center = byName.get(name.toLowerCase());
    if (!center) {
      return { problem: { field: "locationDetails.centerName", message: `The training center "${name}" is not known. Choose it from the list in the Excel form, or leave it empty` } };
    }
    if (!actor.user.roles.includes("platform_admin") && !canAccessCenters(actor.user.roles, actor.user.centerIds, [center.centerId])) {
      return { problem: { field: "locationDetails.centerName", message: `You are not allowed to use the training center "${center.centerName}"` } };
    }
    return { centerId: center.centerId };
  };
}

type ImportRowReferenceFilters = {
  courseName?: string;
  sectorName?: string;
};

function getImportRowReference(row: Record<string, unknown>) {
  const normalized =
    row.normalized && typeof row.normalized === "object" ? (row.normalized as Record<string, unknown>) : {};
  const reference =
    normalized.referenceDetails && typeof normalized.referenceDetails === "object"
      ? (normalized.referenceDetails as Record<string, unknown>)
      : {};

  return {
    courseName: normalizeWhitespace(typeof reference.courseName === "string" ? reference.courseName : String(reference.courseName ?? "")),
    sectorName: normalizeWhitespace(typeof reference.sectorName === "string" ? reference.sectorName : String(reference.sectorName ?? "")),
  };
}

function importRowMatchesReferenceFilters(row: Record<string, unknown>, filters: ImportRowReferenceFilters = {}) {
  const reference = getImportRowReference(row);
  const sectorFilter = normalizeWhitespace(filters.sectorName);
  const courseFilter = normalizeWhitespace(filters.courseName);

  if (sectorFilter && reference.sectorName.toLowerCase() !== sectorFilter.toLowerCase()) {
    return false;
  }

  if (courseFilter && reference.courseName.toLowerCase() !== courseFilter.toLowerCase()) {
    return false;
  }

  return true;
}

function buildImportRowReferenceFilterOptions(rows: Array<Record<string, unknown>>) {
  const coursesBySector: Record<string, string[]> = {};
  const sectorNames = new Set<string>();

  for (const row of rows) {
    const reference = getImportRowReference(row);
    if (!reference.sectorName) {
      continue;
    }

    sectorNames.add(reference.sectorName);
    if (!reference.courseName) {
      continue;
    }

    const existing = coursesBySector[reference.sectorName] ?? [];
    if (!existing.some((courseName) => courseName.toLowerCase() === reference.courseName.toLowerCase())) {
      existing.push(reference.courseName);
      coursesBySector[reference.sectorName] = existing;
    }
  }

  for (const sectorName of Object.keys(coursesBySector)) {
    coursesBySector[sectorName] = coursesBySector[sectorName].sort((left, right) => left.localeCompare(right));
  }

  return {
    sectorNames: [...sectorNames].sort((left, right) => left.localeCompare(right)),
    coursesBySector,
  };
}

const IMPORT_ROW_BATCH_SIZE = 1000;

async function persistImportRows(importJobId: string, rows: Array<Record<string, unknown>>) {
  for (let index = 0; index < rows.length; index += IMPORT_ROW_BATCH_SIZE) {
    const chunk = rows.slice(index, index + IMPORT_ROW_BATCH_SIZE).map((row) => ({
      importJobId,
      rowId: row.rowId,
      rowNumber: row.rowNumber,
      raw: row.raw ?? {},
      normalized: row.normalized ?? {},
      status: row.status,
      validationErrors: readImportRowValidationErrors(row),
      duplicateOfCandidateId: row.duplicateOfCandidateId ?? null,
      candidateId: row.candidateId ?? null,
    }));

    await CandidateImportRowModel.insertMany(chunk, { ordered: false });
  }
}

async function importJobUsesExternalRows(importJobId: string) {
  return Boolean(await CandidateImportRowModel.exists({ importJobId }));
}

function listEmbeddedImportRows(
  job: { rows?: unknown },
  page: number,
  pageSize: number,
  status?: string,
  referenceFilters: ImportRowReferenceFilters = {},
) {
  let rows = Array.from(job.rows as unknown as Array<Record<string, unknown>>);

  if (status) {
    rows = rows.filter((row) => row.status === status);
  }

  if (referenceFilters.sectorName || referenceFilters.courseName) {
    rows = rows.filter((row) => importRowMatchesReferenceFilters(row, referenceFilters));
  }

  const start = (page - 1) * pageSize;
  const items = rows.slice(start, start + pageSize).map((row) => serializeImportRow(row));

  return {
    items,
    page,
    pageSize,
    total: rows.length,
    filterOptions: buildImportRowReferenceFilterOptions(Array.from(job.rows as unknown as Array<Record<string, unknown>>)),
  };
}

function serializeSyncJob(job: SyncJobLike) {
  return {
    id: job.syncJobId,
    syncJobId: job.syncJobId,
    entityType: job.entityType,
    entityId: job.entityId,
    candidateId: job.candidateId,
    status: job.status,
    retryCount: job.retryCount,
    latestRemoteCandidateId: job.latestRemoteCandidateId ?? null,
    payloadSnapshot: job.payloadSnapshot ?? {},
    attempts: Array.from(job.attempts ?? []).map((stored) => {
      // Spreading a database document gives its machinery, not its values: the status and the reason would be lost.
      const document = stored as { toObject?: () => Record<string, unknown> };
      const attempt = (document.toObject?.() ?? stored) as Record<string, unknown> & { finishedAt?: Date | string | null; startedAt?: Date | string | null };
      return { ...attempt, startedAt: toIsoDate(attempt.startedAt), finishedAt: toIsoDate(attempt.finishedAt) };
    }),
    nextRunAt: toIsoDate(job.nextRunAt),
    createdAt: toIsoDate(job.createdAt),
    updatedAt: toIsoDate(job.updatedAt),
  };
}

function buildCandidateInputFromDocument(candidate: CandidateLike): CreateCandidateInput {
  return {
    programId: candidate.programId,
    centerId: candidate.centerId,
    registrationMode: candidate.registrationMode,
    personalDetails: {
      salutation: candidate.salutation ?? "",
      fullName: candidate.fullName,
      gender: candidate.gender ?? "Unknown",
      dateOfBirth: toIsoDate(candidate.dateOfBirth)?.slice(0, 10) ?? "",
      maritalStatus: candidate.maritalStatus ?? "",
      fathersName: candidate.fathersName ?? "",
      mothersName: candidate.mothersName ?? "",
      guardiansName: candidate.guardiansName ?? "",
      religion: candidate.religion ?? "",
      category: candidate.category ?? "",
      disability: candidate.disability ?? false,
      typeOfDisability: candidate.typeOfDisability ?? "",
      educationLevel: candidate.educationLevel ?? "",
    },
    contactDetails: {
      email: candidate.email ?? "",
      countryCode: candidate.countryCode ?? "91",
      mobileNumber: candidate.mobileNumber,
    },
    locationDetails: {
      state: candidate.permanentAddress?.state ?? "",
      district: candidate.permanentAddress?.district ?? candidate.domicileDistrict ?? "",
      centerName: candidate.centerName ?? "",
    },
    identity: {
      idType: candidate.idType,
      typeOfAlternateId: candidate.typeOfAlternateId ?? "",
      aadhaarReferenceNo: candidate.aadhaarReferenceNo ?? "",
      idNumber: candidate.idNumber ?? "",
    },
    domicile: {
      state: candidate.domicileState ?? "",
      district: candidate.domicileDistrict ?? "",
    },
    permanentAddress: {
      address: candidate.permanentAddress?.address ?? "",
      state: candidate.permanentAddress?.state ?? "",
      district: candidate.permanentAddress?.district ?? "",
      pinCode: candidate.permanentAddress?.pinCode ?? "",
      city: candidate.permanentAddress?.city ?? "",
      tehsil: candidate.permanentAddress?.tehsil ?? "",
      constituency: candidate.permanentAddress?.constituency ?? "",
    },
    communicationAddress: {
      sameAsPermanent: candidate.communicationAddress?.sameAsPermanent ?? true,
      address: candidate.communicationAddress?.address ?? "",
      state: candidate.communicationAddress?.state ?? "",
      district: candidate.communicationAddress?.district ?? "",
      pinCode: candidate.communicationAddress?.pinCode ?? "",
      city: candidate.communicationAddress?.city ?? "",
      tehsil: candidate.communicationAddress?.tehsil ?? "",
      constituency: candidate.communicationAddress?.constituency ?? "",
    },
    experience: {
      trainingStatus: candidate.trainingStatus ?? "Fresher",
      previousExperienceSector: candidate.previousExperienceSector ?? "",
      monthsOfPreviousExperience: candidate.monthsOfPreviousExperience ?? null,
      employed: normalizeYesNo(candidate.employed),
      employmentStatus: candidate.employmentStatus ?? "",
      employmentDetails: candidate.employmentDetails ?? "",
      heardAboutUs: candidate.heardAboutUs ?? "",
    },
  };
}

function mergeCandidateInput(base: CreateCandidateInput, patch: UpdateCandidateInput): CreateCandidateInput {
  return {
    ...base,
    programId: patch.programId ?? base.programId,
    centerId: patch.centerId ?? base.centerId,
    registrationMode: patch.registrationMode ?? base.registrationMode,
    personalDetails: {
      ...base.personalDetails,
      ...(patch.personalDetails ?? {}),
    },
    contactDetails: {
      ...base.contactDetails,
      ...(patch.contactDetails ?? {}),
    },
    locationDetails: {
      ...base.locationDetails,
      ...(patch.locationDetails ?? {}),
    },
    identity: {
      ...base.identity,
      ...(patch.identity ?? {}),
    },
    domicile: {
      ...base.domicile,
      ...(patch.domicile ?? {}),
    },
    permanentAddress: {
      ...base.permanentAddress,
      ...(patch.permanentAddress ?? {}),
    },
    communicationAddress: {
      ...base.communicationAddress,
      ...(patch.communicationAddress ?? {}),
    },
    experience: {
      ...base.experience,
      ...(patch.experience ?? {}),
    },
  };
}

function buildCandidateRecord(input: CreateCandidateInput) {
  const duplicateIdentityValue = input.identity.idNumber || input.identity.aadhaarReferenceNo || input.contactDetails.mobileNumber;
  const duplicateHash = createDuplicateHash({
    dateOfBirth: input.personalDetails.dateOfBirth,
    fullName: input.personalDetails.fullName,
    idNumber: duplicateIdentityValue,
    idType: input.identity.idType,
    mobileNumber: input.contactDetails.mobileNumber,
  });
  const permanentAddress = {
    address: normalizeWhitespace(input.permanentAddress.address) || null,
    state: normalizeWhitespace(input.permanentAddress.state || input.locationDetails?.state) || null,
    district: normalizeWhitespace(input.permanentAddress.district || input.locationDetails?.district) || null,
    pinCode: normalizeWhitespace(input.permanentAddress.pinCode) || null,
    city: normalizeWhitespace(input.permanentAddress.city || input.locationDetails?.district) || null,
    tehsil: normalizeWhitespace(input.permanentAddress.tehsil) || null,
    constituency: normalizeWhitespace(input.permanentAddress.constituency) || null,
  };
  const communicationAddress = input.communicationAddress.sameAsPermanent
    ? {
        sameAsPermanent: true,
        ...permanentAddress,
      }
    : {
        sameAsPermanent: false,
        address: normalizeWhitespace(input.communicationAddress.address) || null,
        state: normalizeWhitespace(input.communicationAddress.state) || null,
        district: normalizeWhitespace(input.communicationAddress.district) || null,
        pinCode: normalizeWhitespace(input.communicationAddress.pinCode) || null,
        city: normalizeWhitespace(input.communicationAddress.city) || null,
        tehsil: normalizeWhitespace(input.communicationAddress.tehsil) || null,
        constituency: normalizeWhitespace(input.communicationAddress.constituency) || null,
      };

  return {
    registrationMode: input.registrationMode,
    fullName: normalizeWhitespace(input.personalDetails.fullName),
    normalizedFullName: normalizeFullName(input.personalDetails.fullName),
    salutation: normalizeWhitespace(input.personalDetails.salutation) || null,
    gender: normalizeWhitespace(input.personalDetails.gender) || null,
    dateOfBirth: parseDate(input.personalDetails.dateOfBirth),
    email: normalizeWhitespace(input.contactDetails.email).toLowerCase() || null,
    maritalStatus: normalizeWhitespace(input.personalDetails.maritalStatus) || null,
    fathersName: normalizeWhitespace(input.personalDetails.fathersName) || null,
    mothersName: normalizeWhitespace(input.personalDetails.mothersName) || null,
    guardiansName: normalizeWhitespace(input.personalDetails.guardiansName) || null,
    religion: normalizeWhitespace(input.personalDetails.religion) || null,
    category: normalizeWhitespace(input.personalDetails.category) || null,
    disability: input.personalDetails.disability,
    typeOfDisability: normalizeWhitespace(input.personalDetails.typeOfDisability) || null,
    domicileState: normalizeWhitespace(input.domicile.state || input.locationDetails?.state) || null,
    domicileDistrict: normalizeWhitespace(input.domicile.district || input.locationDetails?.district) || null,
    idType: normalizeWhitespace(input.identity.idType),
    typeOfAlternateId: normalizeWhitespace(input.identity.typeOfAlternateId) || null,
    aadhaarReferenceNo: normalizeWhitespace(input.identity.aadhaarReferenceNo) || null,
    idNumber: normalizeWhitespace(input.identity.idNumber) || null,
    normalizedIdNumber: normalizeIdValue(input.identity.idNumber || input.identity.aadhaarReferenceNo || duplicateIdentityValue),
    countryCode: normalizeWhitespace(input.contactDetails.countryCode) || "91",
    mobileNumber: normalizeMobileNumber(input.contactDetails.mobileNumber),
    educationLevel: normalizeWhitespace(input.personalDetails.educationLevel) || null,
    permanentAddress,
    communicationAddress,
    trainingStatus: normalizeWhitespace(input.experience.trainingStatus) || null,
    previousExperienceSector: normalizeWhitespace(input.experience.previousExperienceSector) || null,
    monthsOfPreviousExperience: input.experience.monthsOfPreviousExperience ?? null,
    employed: normalizeWhitespace(input.experience.employed) || null,
    employmentStatus: normalizeWhitespace(input.experience.employmentStatus) || null,
    employmentDetails: normalizeWhitespace(input.experience.employmentDetails) || null,
    heardAboutUs: normalizeWhitespace(input.experience.heardAboutUs) || null,
    programId: input.programId,
    centerId: input.centerId,
    centerName: normalizeWhitespace(input.locationDetails?.centerName) || null,
    duplicateHash,
  };
}

async function ensureUniqueMobileNumber(
  mobileNumber: string,
  options: { excludeCandidateId?: string; registrationField?: "phone" | "mobileNumber" } = {},
) {
  const existing = await findCandidateByMobileNumber(mobileNumber, options.excludeCandidateId);

  if (existing) {
    const field =
      options.registrationField === "phone" ? "contactDetails.phone" : "contactDetails.mobileNumber";

    throw new ApiError(409, "DUPLICATE_MOBILE_NUMBER", "A learner with this mobile number is already saved", [
      {
        field,
        message: `Mobile number already used by ${existing.candidateId}`,
      },
    ]);
  }
}

function buildCandidateSyncIdempotencyKey(candidate: SerializedCandidate) {
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        candidateId: candidate.candidateId,
        dateOfBirth: candidate.personalDetails?.dateOfBirth ?? null,
        fullName: candidate.personalDetails?.fullName ?? null,
        mobileNumber: candidate.contactDetails?.mobileNumber ?? null,
        programId: candidate.programId,
      }),
    )
    .digest("hex")
    .slice(0, 24);

  return `${candidate.candidateId}:${fingerprint}`;
}

async function createQueuedSyncJob(actor: AuthSession, candidate: SerializedCandidate, requestId?: string) {
  if (candidate.sidhCandidateId) {
    throw new ApiError(409, "SYNC_NOT_REQUIRED", "This learner is already on SIDH");
  }

  const existingQueuedJob = await SyncJobModel.findOne({
    candidateId: candidate.candidateId,
    status: { $in: ["queued", "processing"] },
  }).select({ syncJobId: 1 });

  if (existingQueuedJob) {
    throw new ApiError(409, "SYNC_ALREADY_QUEUED", "This learner is already waiting to be sent");
  }

  const syncJobId = createPrefixedId("sync");
  const idempotencyKey = buildCandidateSyncIdempotencyKey(candidate);
  let syncJob;

  try {
    syncJob = await SyncJobModel.create({
      syncJobId,
      entityType: "candidate",
      entityId: candidate.candidateId,
      candidateId: candidate.candidateId,
      idempotencyKey,
      maxAttempts: 6,
      status: "queued",
      payloadSnapshot: candidate,
      createdByUserId: actor.user.id,
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      throw new ApiError(409, "SYNC_ALREADY_QUEUED", "This learner is already waiting to be sent");
    }

    throw error;
  }

  await OutboxEventModel.create({
    outboxEventId: createPrefixedId("evt"),
    eventType: "candidate.sync.queued",
    entityType: "candidate",
    entityId: candidate.candidateId,
    payload: {
      candidateId: candidate.candidateId,
      syncJobId,
    },
  });

  await CandidateModel.updateOne(
    { candidateId: candidate.candidateId },
    {
      $set: {
        syncState: {
          status: "queued",
          lastJobId: syncJobId,
          lastAttemptAt: null,
          lastSuccessAt: candidate.syncState?.lastSuccessAt ?? null,
          lastFailureCode: null,
          lastFailureMessage: null,
          retryCount: candidate.syncState?.retryCount ?? 0,
        },
        updatedByUserId: actor.user.id,
      },
    },
  );

  await writeAuditLog({
    action: "candidate.sync.queued",
    actorUserId: actor.user.id,
    entityType: "candidate",
    entityId: candidate.candidateId,
    metadata: { syncJobId, idempotencyKey },
    requestId,
  });

  await writeSyncEvent({
    entityId: candidate.candidateId,
    entityType: "candidate",
    eventType: "queued",
    metadata: { idempotencyKey },
    requestId,
    syncJobId,
  });

  await notifyCandidateSyncQueue();

  return serializeSyncJob(syncJob);
}

async function createCandidateRecord(actor: AuthSession, input: CreateCandidateInput, options: CandidateCreateOptions = {}) {
  ensureCanWriteCandidates(actor);

  const normalized = buildCandidateRecord(createCandidateSchema.parse(input));
  await ensureUniqueMobileNumber(normalized.mobileNumber, {
    registrationField: options.registrationField,
  });

  const created = await CandidateModel.create({
    candidateId: createPrefixedId("cand"),
    ...normalized,
    referenceCourseId: options.referenceCourseId?.trim() || null,
    referenceCourseName: options.referenceCourseName?.trim() || null,
    referenceSectorName: options.referenceSectorName?.trim() || null,
    sidhCandidateId: null,
    syncState: {
      status: "not_queued",
      lastJobId: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastFailureCode: null,
      lastFailureMessage: null,
      retryCount: 0,
    },
    sourceImportJobId: options.sourceImportJobId ?? null,
    createdByUserId: actor.user.id,
    updatedByUserId: actor.user.id,
  }).catch(rethrowDuplicate);

  const serialized = serializeCandidate(created);

  if (!options.skipAudit) {
    await writeAuditLog({
      action: "candidate.created",
      actorUserId: actor.user.id,
      entityType: "candidate",
      entityId: created.candidateId,
      metadata: {
        centerId: input.centerId,
        programId: input.programId,
        referenceCourseId: options.referenceCourseId ?? null,
        referenceCourseName: options.referenceCourseName ?? null,
        referenceSectorName: options.referenceSectorName ?? null,
        sourceImportJobId: options.sourceImportJobId ?? null,
        createdByUserId: actor.user.id,
      },
      requestId: options.requestId,
    });
  }

  if (!options.skipCacheBust) {
    await bustDashboardCaches();
  }

  if (options.queueSync && input.registrationMode === "internal_registration") {
    const syncJob = await createQueuedSyncJob(actor, serialized, options.requestId);
    return {
      ...serialized,
      syncState: {
        ...(serialized.syncState ?? {}),
        status: "queued",
        lastJobId: syncJob.syncJobId,
      },
    };
  }

  return serialized;
}

export function normalizeImportHeader(header: string) {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function coerceImportCellValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return "";
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value instanceof Date) {
    return value;
  }

  if (typeof value === "object" && value !== null && "text" in value) {
    return String((value as { text?: unknown }).text ?? "");
  }

  return String(value);
}

export function getCellValue(row: Record<string, unknown>, keys: string[]) {
  const keyMap = new Map(Object.keys(row).map((key) => [normalizeImportHeader(key), row[key]]));

  for (const key of keys) {
    const value = keyMap.get(normalizeImportHeader(key));
    if (value !== undefined && value !== null && value !== "") {
      return coerceImportCellValue(value);
    }
  }

  return "";
}

const CANDIDATE_IMPORT_SHEET_ALIASES = new Set(["candidates", "candidate import template"]);
const CANDIDATE_IMPORT_SKIP_SHEETS = new Set(["lists", "districts"]);
const CANDIDATE_IMPORT_HEADER_HINTS = ["fullname", "phone", "program", "gender", "dob"];

function sheetHasCandidateImportHeaders(sheet: { rows: Array<Record<string, unknown>> }) {
  const firstRow = sheet.rows[0];
  if (!firstRow) {
    return false;
  }

  const headers = new Set(Object.keys(firstRow).map((key) => normalizeImportHeader(key)));
  return CANDIDATE_IMPORT_HEADER_HINTS.filter((hint) => headers.has(hint)).length >= 3;
}

function selectCandidateImportSheet<T extends { name: string; rows: Array<Record<string, unknown>> }>(sheets: T[]) {
  const namedSheet = sheets.find((sheet) => CANDIDATE_IMPORT_SHEET_ALIASES.has(normalizeWhitespace(sheet.name).toLowerCase()));
  if (namedSheet) {
    return namedSheet;
  }

  const headerMatchedSheet = sheets.find((sheet) => {
    const sheetName = normalizeWhitespace(sheet.name).toLowerCase();
    return !CANDIDATE_IMPORT_SKIP_SHEETS.has(sheetName) && sheetHasCandidateImportHeaders(sheet);
  });
  if (headerMatchedSheet) {
    return headerMatchedSheet;
  }

  return sheets.find((sheet) => !CANDIDATE_IMPORT_SKIP_SHEETS.has(normalizeWhitespace(sheet.name).toLowerCase())) ?? sheets[0];
}

function mapImportRowToCandidateInput(row: Record<string, unknown>): CreateCandidateRegistrationInput {
  const courseName = String(
    getCellValue(row, [
      "Course (reference only)",
      "Course",
      "Course Name",
      "CourseName",
      "Reference Course",
    ]),
  ).trim();
  const sectorName = String(
    getCellValue(row, ["Sector (reference only)", "Sector", "Sector Name", "SectorName", "Reference Sector"]),
  ).trim();

  return {
    program: normalizeCandidateProgram(getCellValue(row, ["Program"])),
    personalDetails: {
      namePrefix: normalizeCandidateNamePrefix(
        getCellValue(row, ["Name Prefix", "NamePrefix", "Salutation"]),
      ) as CreateCandidateRegistrationInput["personalDetails"]["namePrefix"],
      firstName: String(getCellValue(row, ["Full Name", "FullName", "First Name", "FirstName"])),
      gender: normalizeCandidateGender(getCellValue(row, ["Gender"])) as CreateCandidateRegistrationInput["personalDetails"]["gender"],
      dob: parseTemplateDate(getCellValue(row, ["DOB", "DateofBirth", "Date of Birth"])),
      fatherName: String(getCellValue(row, ["Father's Name", "FathersName", "Father Name", "FatherName"])),
      guardianName: String(getCellValue(row, ["Guardian Name", "GuardianName", "Guardian's Name"])),
    },
    contactDetails: {
      email: String(getCellValue(row, ["Email", "EmailID", "Email Id"])),
      countryCode: String(getCellValue(row, ["Country Code", "CountryCode"])) || "91",
      phone: String(getCellValue(row, ["Phone", "MobileNo", "Mobile Number"])),
    },
    locationDetails: {
      state: String(getCellValue(row, ["State"])),
      district: String(getCellValue(row, ["District", "City", "DomicileDistrict", "PermanentAddressDistrict"])),
      centerName: String(getCellValue(row, ["Center Name", "Centre Name", "CenterName", "CentreName"])),
    },
    ...(courseName
      ? {
          referenceDetails: {
            courseName,
            ...(sectorName ? { sectorName } : {}),
          },
        }
      : {}),
  };
}

export async function createCandidate(actor: AuthSession, input: CreateCandidateRegistrationInput, options?: CandidateCreateOptions) {
  await connectToDatabase();
  const registrationInput = parseCandidateRegistration(input, await listLearnerProgramNames());
  const context = await resolveCandidateRegistrationContext(actor, {
    centerId: registrationInput.locationDetails?.centerId,
    centerName: registrationInput.locationDetails?.centerName,
  });
  const referenceCourse = await resolveReferenceCourseDetails(registrationInput.referenceDetails ?? null);

  return createCandidateRecord(actor, expandCandidateRegistrationInput(registrationInput, context), {
    ...options,
    referenceCourseId: referenceCourse.courseId,
    referenceCourseName: referenceCourse.courseName,
    referenceSectorName: referenceCourse.sectorName,
    registrationField: "phone",
  });
}

export async function updateCandidate(actor: AuthSession, candidateId: string, patch: UpdateCandidateInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);

  const candidate = await CandidateModel.findOne({ candidateId });

  if (!candidate) {
    throw new ApiError(404, "CANDIDATE_NOT_FOUND", "This learner is not here any more");
  }

  resolveScopedCenterFilter(actor, candidate.centerId);
  assertLearnerMutableBeforeSidh(candidate as never);

  const mergedInput = createCandidateSchema.parse(mergeCandidateInput(buildCandidateInputFromDocument(candidate as never), patch));
  const learnerProgram = matchLearnerProgram(mergedInput.programId, await listLearnerProgramNames());
  mergedInput.programId = learnerProgram ?? mergedInput.programId;
  const normalized = buildCandidateRecord(mergedInput);
  const referenceCourse =
    patch.referenceDetails !== undefined
      ? await resolveReferenceCourseDetails(patch.referenceDetails)
      : {
          courseId: candidate.referenceCourseId ?? null,
          courseName: candidate.referenceCourseName ?? null,
          sectorName: candidate.referenceSectorName ?? null,
        };

  if (!learnerProgram) {
    await ensureProgramExists(mergedInput.programId);
  }
  if (mergedInput.centerId !== candidate.centerId) {
    // Moving a learner needs access to where they go, not only to where they are.
    resolveScopedCenterFilter(actor, mergedInput.centerId);
    normalized.centerName = (await ensureTrainingCenterExists(mergedInput.centerId)).centerName;
  }
  await ensureUniqueMobileNumber(normalized.mobileNumber, { excludeCandidateId: candidateId });

  Object.assign(candidate, normalized, {
    referenceCourseId: referenceCourse.courseId,
    referenceCourseName: referenceCourse.courseName,
    referenceSectorName: referenceCourse.sectorName,
    updatedByUserId: actor.user.id,
  });
  await candidate.save().catch(rethrowDuplicate);

  await writeAuditLog({
    action: "candidate.updated",
    actorUserId: actor.user.id,
    entityType: "candidate",
    entityId: candidateId,
    metadata: {
      programId: candidate.programId,
      centerId: candidate.centerId,
      referenceCourseId: candidate.referenceCourseId,
      referenceCourseName: candidate.referenceCourseName,
      referenceSectorName: candidate.referenceSectorName,
      updatedByUserId: actor.user.id,
    },
    requestId,
  });

  await bustDashboardCaches();
  return serializeCandidate(candidate);
}

export async function deleteCandidate(actor: AuthSession, candidateId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);

  const candidate = await CandidateModel.findOne({ candidateId });

  if (!candidate) {
    throw new ApiError(404, "CANDIDATE_NOT_FOUND", "This learner is not here any more");
  }

  resolveScopedCenterFilter(actor, candidate.centerId);
  assertLearnerMutableBeforeSidh(candidate as never);

  await Promise.all([
    SyncJobModel.deleteMany({ candidateId }),
    candidate.deleteOne(),
  ]);

  await writeAuditLog({
    action: "candidate.deleted",
    actorUserId: actor.user.id,
    entityType: "candidate",
    entityId: candidateId,
    metadata: {
      centerId: candidate.centerId,
      programId: candidate.programId,
      fullName: candidate.fullName,
    },
    requestId,
  });

  await bustDashboardCaches();
  return { candidateId, deleted: true };
}

export async function getCandidate(actor: AuthSession, candidateId: string) {
  await connectToDatabase();
  ensureCanReadCandidates(actor);

  const candidate = await CandidateModel.findOne({ candidateId });

  if (!candidate) {
    throw new ApiError(404, "CANDIDATE_NOT_FOUND", "This learner is not here any more");
  }

  resolveScopedCenterFilter(actor, candidate.centerId);

  // Backfill sector for older records that only stored a reference course.
  if (!candidate.referenceSectorName && candidate.referenceCourseId) {
    const course = await CourseModel.findOne({ courseId: candidate.referenceCourseId }).select({ sectorId: 1 });
    if (course?.sectorId) {
      const sector = await SectorModel.findOne({ sectorId: course.sectorId }).select({ name: 1 });
      if (sector?.name) {
        candidate.referenceSectorName = sector.name;
      }
    }
  }

  return serializeCandidate(candidate);
}

function createExactMatchRegex(value?: string) {
  const trimmed = normalizeWhitespace(value);

  if (!trimmed) {
    return null;
  }

  return new RegExp(`^${escapeRegExp(trimmed)}$`, "i");
}

function appendFilterCondition(conditions: Array<Record<string, unknown>>, condition: Record<string, unknown>) {
  conditions.push(condition);
}

function appendRegisteredDateFilter(
  filter: Record<string, unknown>,
  registeredFrom?: string,
  registeredTo?: string,
) {
  if (!registeredFrom && !registeredTo) {
    return;
  }

  const createdAt: Record<string, Date> = {};

  if (registeredFrom) {
    createdAt.$gte = new Date(`${registeredFrom}T00:00:00.000+05:30`);
  }

  if (registeredTo) {
    createdAt.$lte = new Date(`${registeredTo}T23:59:59.999+05:30`);
  }

  filter.createdAt = createdAt;
}

const CANDIDATE_EXPORT_MAX_ROWS = 50_000;

async function buildCandidateListFilter(actor: AuthSession, query: CandidateExportQuery) {
  const filter: Record<string, unknown> = {};
  const andConditions: Array<Record<string, unknown>> = [];
  const scopedCenterFilter = query.eligibleForBatchId ? undefined : resolveScopedCenterFilter(actor, query.centerId);
  const searchRegex = createSearchRegex(query.search);
  const stateRegex = createExactMatchRegex(query.state);
  const districtRegex = createExactMatchRegex(query.district);

  if (Array.isArray(scopedCenterFilter)) {
    filter.centerId = { $in: scopedCenterFilter };
  } else if (scopedCenterFilter) {
    filter.centerId = scopedCenterFilter;
  }

  if (query.programId) {
    filter.programId = query.programId;
  }

  if (query.registrationMode) {
    filter.registrationMode = query.registrationMode;
  }

  if (query.syncStatus) {
    applyCandidateSyncStatusFilter(filter, andConditions, query.syncStatus);
  }

  if (query.trainingStatus) {
    andConditions.push(buildTrainingProgressCondition(query.trainingStatus, await loadTrainingProgressIds()));
  }

  if (query.duplicateSidhId === "only") {
    andConditions.push({ sidhCandidateId: { $in: await listSharedSidhCandidateIds(actor) } });
  }

  if (query.referenceCourseId) {
    filter.referenceCourseId = query.referenceCourseId;
  }

  if (query.referenceSectorName) {
    const sectorNameRegex = createExactMatchRegex(query.referenceSectorName);
    const sector = await SectorModel.findOne({
      name: sectorNameRegex ?? query.referenceSectorName,
      status: "active",
    }).select({ sectorId: 1, name: 1 });

    const sectorCourseIds = sector
      ? (
          (await CourseModel.find({ sectorId: sector.sectorId }).select({ courseId: 1 })) as Array<{ courseId: string }>
        ).map((course) => course.courseId)
      : [];

    appendFilterCondition(andConditions, {
      $or: [
        ...(sectorNameRegex ? [{ referenceSectorName: sectorNameRegex }] : [{ referenceSectorName: query.referenceSectorName }]),
        ...(sectorCourseIds.length > 0 ? [{ referenceCourseId: { $in: sectorCourseIds } }] : []),
      ],
    });
  }

  if (query.gender) {
    filter.gender = query.gender;
  }

  if (searchRegex) {
    appendFilterCondition(andConditions, {
      $or: [
        { fullName: searchRegex },
        { mobileNumber: searchRegex },
        { sidhCandidateId: searchRegex },
        { candidateId: searchRegex },
        { email: searchRegex },
      ],
    });
  }

  if (stateRegex) {
    appendFilterCondition(andConditions, {
      $or: [{ "permanentAddress.state": stateRegex }, { domicileState: stateRegex }],
    });
  }

  if (districtRegex) {
    appendFilterCondition(andConditions, {
      $or: [
        { "permanentAddress.district": districtRegex },
        { "permanentAddress.city": districtRegex },
        { domicileDistrict: districtRegex },
      ],
    });
  }

  if (query.eligibleForBatchId) {
    await applyBatchEnrollmentEligibilityFilters(actor, query.eligibleForBatchId, filter, andConditions, {
      userCenterId: query.centerId,
    });
  }

  await applyCompletedCourseEligibility(filter, andConditions, query.completedCourse);

  appendRegisteredDateFilter(filter, query.registeredFrom, query.registeredTo);

  if (andConditions.length > 0) {
    filter.$and = andConditions;
  }

  return filter;
}

/** Mongo filter for the learners this person may see. */
function buildVisibleCandidateScope(actor: AuthSession): Record<string, unknown> {
  const scopedCenterFilter = resolveScopedCenterFilter(actor);
  if (Array.isArray(scopedCenterFilter)) {
    return { centerId: { $in: scopedCenterFilter } };
  }
  return scopedCenterFilter ? { centerId: scopedCenterFilter } : {};
}

/**
 * NSDC_SIDH IDs held by more than one visible learner record. NSDC_SIDH treats each such ID as
 * one person, so the records clash in any batch they share.
 */
export async function listSharedSidhCandidateIds(actor: AuthSession) {
  const rows = (await CandidateModel.aggregate<{ _id: string }>([
    { $match: { ...buildVisibleCandidateScope(actor), sidhCandidateId: { $nin: [null, ""] } } },
    { $group: { _id: "$sidhCandidateId", count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $project: { _id: 1 } },
  ])) as Array<{ _id: string }> | undefined;

  return (rows ?? []).map((row) => row._id).filter(Boolean);
}

/** For each NSDC_SIDH ID on the page, the other visible learners who hold it too. */
async function loadOtherSidhIdHolders(actor: AuthSession, items: Array<{ candidateId: string; sidhCandidateId?: string | null }>) {
  const ids = [...new Set(items.map((item) => item.sidhCandidateId?.trim()).filter((id): id is string => Boolean(id)))];
  const holdersById = new Map<string, Array<{ candidateId: string; fullName: string; mobileNumber: string | null }>>();
  if (ids.length === 0) {
    return holdersById;
  }

  const holders = (await CandidateModel.find(
    { ...buildVisibleCandidateScope(actor), sidhCandidateId: { $in: ids } },
    { candidateId: 1, fullName: 1, mobileNumber: 1, sidhCandidateId: 1 },
  ).lean()) as Array<{ candidateId: string; fullName: string; mobileNumber?: string | null; sidhCandidateId: string }>;

  for (const holder of holders ?? []) {
    const group = holdersById.get(holder.sidhCandidateId) ?? [];
    group.push({ candidateId: holder.candidateId, fullName: holder.fullName, mobileNumber: holder.mobileNumber ?? null });
    holdersById.set(holder.sidhCandidateId, group);
  }
  return holdersById;
}

type LearnerCourseStage = "completed" | "in_batch" | "none";

export async function listCandidates(actor: AuthSession, query: CandidateListQuery) {
  await connectToDatabase();
  ensureCanReadCandidates(actor);

  const filter = await buildCandidateListFilter(actor, query);
  const skip = (query.page - 1) * query.pageSize;
  const [items, total] = await Promise.all([
    CandidateModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.pageSize),
    CandidateModel.countDocuments(filter),
  ]);
  const learnerIds = items.map((item) => (item as { candidateId: string }).candidateId);
  const [holdersById, completedIds, batchMemberIds] = await Promise.all([
    loadOtherSidhIdHolders(actor, items as Array<{ candidateId: string; sidhCandidateId?: string | null }>),
    learnerIds.length > 0 ? listCompletedCourseCandidateIds(learnerIds).then((ids) => new Set(ids)) : new Set<string>(),
    learnerIds.length > 0
      ? (BatchCandidateModel.distinct("candidateId", { candidateId: { $in: learnerIds }, enrollmentStatus: { $ne: "cancelled" } }) as Promise<string[]>).then((ids) => new Set(ids))
      : new Set<string>(),
  ]);

  return {
    items: items.map((item) => {
      const serialized = serializeCandidate(item);
      const sidhCandidateId = (item as { sidhCandidateId?: string | null }).sidhCandidateId?.trim();
      const others = sidhCandidateId
        ? (holdersById.get(sidhCandidateId) ?? []).filter((holder) => holder.candidateId !== serialized.candidateId)
        : [];
      // Other learner records with the same NSDC_SIDH ID; NSDC_SIDH sees them all as one person.
      // So that the list does not ask to put someone in a batch who is in one or has finished.
      const hasCompleted = (item as { trainingStatus?: string | null }).trainingStatus === "completed" || completedIds.has(serialized.candidateId);
      const courseStage: LearnerCourseStage = hasCompleted ? "completed" : batchMemberIds.has(serialized.candidateId) ? "in_batch" : "none";
      return { ...serialized, courseStage, sharedSidhIdWith: others };
    }),
    page: query.page,
    pageSize: query.pageSize,
    total,
  } satisfies PagedList<SerializedCandidate & { courseStage: LearnerCourseStage; sharedSidhIdWith: Array<{ candidateId: string; fullName: string; mobileNumber: string | null }> }>;
}

export async function exportCandidates(actor: AuthSession, query: CandidateExportQuery) {
  await connectToDatabase();
  ensureCanReadCandidates(actor);

  const filter = await buildCandidateListFilter(actor, query);
  const total = await CandidateModel.countDocuments(filter);

  if (total > CANDIDATE_EXPORT_MAX_ROWS) {
    throw new ApiError(
      400,
      "CANDIDATE_EXPORT_TOO_LARGE",
      `You can download up to ${CANDIDATE_EXPORT_MAX_ROWS.toLocaleString()} learners. Choose fewer with the filters.`,
    );
  }

  const [candidates, templateOptions] = await Promise.all([
    CandidateModel.find(filter).sort({ createdAt: -1 }).limit(CANDIDATE_EXPORT_MAX_ROWS).lean(),
    listCandidateImportTemplateOptions(actor),
  ]);
  const buffer = await buildCandidateExportWorkbook(candidates as CandidateLike[], templateOptions);

  return {
    buffer,
    total,
  };
}

export async function createCandidateImportJob(
  actor: AuthSession,
  input: CandidateImportInput | undefined,
  fileName: string,
  workbookBuffer: ArrayBuffer,
  requestId?: string,
) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);
  const context = await resolveCandidateRegistrationContext(actor, input);

  let workbookSheets: Awaited<ReturnType<typeof readWorkbookSheetsFromArrayBuffer>>;

  try {
    workbookSheets = await readWorkbookSheetsFromArrayBuffer(workbookBuffer, { defaultValue: "" });
  } catch (error) {
    throw new ApiError(
      400,
      "IMPORT_WORKBOOK_UNREADABLE",
      error instanceof Error
        ? `Could not read the Excel file. Download the blank Excel form and try again. (${error.message})`
        : "Could not read the Excel file. Download the blank Excel form and try again.",
    );
  }

  const importSheet = selectCandidateImportSheet(workbookSheets);

  if (!importSheet) {
    throw new ApiError(400, "IMPORT_EMPTY_WORKBOOK", "The Excel file is empty");
  }

  if (!sheetHasCandidateImportHeaders(importSheet)) {
    throw new ApiError(
      400,
      "IMPORT_SHEET_INVALID",
      "This is not our Excel form. Download the blank Excel form and fill in the sheet \"Learners\".",
    );
  }

  const rawRows = importSheet.rows;
  const [programs, resolveCenter] = await Promise.all([listLearnerProgramNames(), loadImportCenterResolver(actor)]);
  const seenMobileNumbers = new Set<string>();
  const rows: Array<Record<string, unknown>> = [];
  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;

  for (const [index, rawRow] of rawRows.entries()) {
    const rowNumber = excelRowNumber(rawRow, index);
    const rowId = createPrefixedId("impr");
    const registrationInput = mapImportRowToCandidateInput(rawRow);
    const center = resolveCenter(registrationInput.locationDetails?.centerName);
    if (center.centerId) {
      registrationInput.locationDetails = { ...registrationInput.locationDetails!, centerId: center.centerId };
    }

    try {
      const parsedRegistrationInput = parseCandidateRegistration(registrationInput, programs);
      const resolvedReferenceCourse = parsedRegistrationInput.referenceDetails
        ? await resolveReferenceCourseDetails(parsedRegistrationInput.referenceDetails)
        : null;
      const stagedRegistrationInput = resolvedReferenceCourse?.courseId
        ? {
            ...parsedRegistrationInput,
            referenceDetails: {
              courseId: resolvedReferenceCourse.courseId,
              courseName: resolvedReferenceCourse.courseName,
              ...(parsedRegistrationInput.referenceDetails?.sectorName
                ? { sectorName: parsedRegistrationInput.referenceDetails.sectorName }
                : {}),
            },
          }
        : parsedRegistrationInput;
      if (center.problem) {
        throw new ApiError(400, "IMPORT_CENTER_INVALID", center.problem.message);
      }
      const candidateInput = expandCandidateRegistrationInput(stagedRegistrationInput, { ...context, centerId: center.centerId ?? context.centerId });
      const parsed = createCandidateSchema.parse(candidateInput);
      const normalized = buildCandidateRecord(parsed);
      const mobileNumber = normalizeMobileNumber(parsed.contactDetails.mobileNumber);
      const existing = await findCandidateByMobileNumber(mobileNumber);

      if (existing || seenMobileNumbers.has(mobileNumber)) {
        duplicateRows += 1;
        rows.push({
          rowId,
          rowNumber,
          raw: rawRow,
          normalized: stagedRegistrationInput,
          status: "duplicate",
          errors: [{
            field: "contactDetails.phone",
            message: existing ? `Matches existing learner ${existing.candidateId}` : "Matches another row in this import",
          }],
          duplicateOfCandidateId: existing?.candidateId ?? null,
          candidateId: null,
        });
        continue;
      }

      seenMobileNumbers.add(mobileNumber);
      validRows += 1;
      rows.push({
        rowId,
        rowNumber,
        raw: rawRow,
        normalized: {
          ...stagedRegistrationInput,
          _duplicateHash: normalized.duplicateHash,
        },
        status: "valid",
        errors: [],
        duplicateOfCandidateId: null,
        candidateId: null,
      });
    } catch (error) {
      const problems = describeRowProblems(error);
      if (!problems) {
        throw error;
      }
      // Say everything that is wrong at once, also the center when something else came first.
      if (center.problem && !problems.some((problem) => problem.message === center.problem!.message)) {
        problems.push(center.problem);
      }
      invalidRows += 1;
      rows.push({
        rowId,
        rowNumber,
        raw: rawRow,
        normalized: registrationInput,
        status: "invalid",
        errors: problems,
        duplicateOfCandidateId: null,
        candidateId: null,
      });
    }
  }

  const job = await ImportJobModel.create({
    importJobId: createPrefixedId("imp"),
    fileName,
    status: "staged",
    programId: context.programId,
    centerId: context.centerId,
    registrationMode: context.registrationMode,
    totalRows: rawRows.length,
    validRows,
    invalidRows,
    duplicateRows,
    committedRows: 0,
    rows: [],
    createdByUserId: actor.user.id,
  });

  await persistImportRows(job.importJobId, rows);

  await writeAuditLog({
    action: "candidate.import.staged",
    actorUserId: actor.user.id,
    entityType: "candidate_import",
    entityId: job.importJobId,
    metadata: { fileName, totalRows: rawRows.length, validRows, invalidRows, duplicateRows },
    requestId,
  });

  return serializeImportJob(job);
}

export async function getCandidateImportJob(actor: AuthSession, importJobId: string) {
  await connectToDatabase();
  ensureCanReadCandidates(actor);

  const job = await ImportJobModel.findOne({ importJobId });

  if (!job) {
    throw new ApiError(404, "IMPORT_JOB_NOT_FOUND", "This file is not here any more. Upload it again");
  }

  resolveScopedCenterFilter(actor, job.centerId);
  return serializeImportJob(job);
}

export async function listCandidateImportRows(
  actor: AuthSession,
  importJobId: string,
  page: number,
  pageSize: number,
  status?: string,
  referenceFilters: ImportRowReferenceFilters = {},
) {
  await connectToDatabase();
  ensureCanReadCandidates(actor);

  const job = await ImportJobModel.findOne({ importJobId });

  if (!job) {
    throw new ApiError(404, "IMPORT_JOB_NOT_FOUND", "This file is not here any more. Upload it again");
  }

  resolveScopedCenterFilter(actor, job.centerId);

  if (await importJobUsesExternalRows(importJobId)) {
    const filter: Record<string, unknown> = { importJobId };
    if (status) {
      filter.status = status;
    }

    const sectorFilter = normalizeWhitespace(referenceFilters.sectorName);
    const courseFilter = normalizeWhitespace(referenceFilters.courseName);
    if (sectorFilter) {
      filter["normalized.referenceDetails.sectorName"] = new RegExp(`^${escapeRegExp(sectorFilter)}$`, "i");
    }
    if (courseFilter) {
      filter["normalized.referenceDetails.courseName"] = new RegExp(`^${escapeRegExp(courseFilter)}$`, "i");
    }

    const start = (page - 1) * pageSize;
    const [items, total, filterSourceRows] = await Promise.all([
      CandidateImportRowModel.find(filter).sort({ rowNumber: 1 }).skip(start).limit(pageSize).lean(),
      CandidateImportRowModel.countDocuments(filter),
      CandidateImportRowModel.find({ importJobId }).select({ normalized: 1 }).lean(),
    ]);

    return {
      items: items.map((row) => serializeImportRow(row as Record<string, unknown>)),
      page,
      pageSize,
      total,
      filterOptions: buildImportRowReferenceFilterOptions(filterSourceRows as Array<Record<string, unknown>>),
    };
  }

  return listEmbeddedImportRows(job, page, pageSize, status, referenceFilters);
}

type ImportJobForSaving = { centerId: string; importJobId: string; programId: string; registrationMode: string };

/** Saves one uploaded row as a learner, or says why it cannot be. Throws only when the upload itself must stop. */
async function saveImportRow(actor: AuthSession, job: ImportJobForSaving, row: Record<string, unknown>, programs: readonly string[], requestId?: string) {
  const normalizedRow = row.normalized as Record<string, unknown>;
  try {
    const location = normalizedRow.locationDetails as { centerId?: string | null } | null | undefined;
    const centerId = location?.centerId?.trim() || job.centerId;
    resolveScopedCenterFilter(actor, centerId);

    const candidateInput = normalizeImportedRowToCandidateInput(
      normalizedRow,
      { centerId, programId: job.programId, registrationMode: job.registrationMode as "internal_registration" | "existing_sidh_link" },
      programs,
    );
    const referenceDetails =
      normalizedRow.referenceDetails && typeof normalizedRow.referenceDetails === "object"
        ? (normalizedRow.referenceDetails as { courseId?: string; courseName?: string; sectorName?: string })
        : null;
    const referenceCourse = await resolveReferenceCourseDetails(referenceDetails);
    const created = await createCandidateRecord(actor, candidateInput, {
      queueSync: false,
      requestId,
      skipAudit: true,
      skipCacheBust: true,
      sourceImportJobId: job.importJobId,
      referenceCourseId: referenceCourse.courseId,
      referenceCourseName: referenceCourse.courseName,
      referenceSectorName: referenceCourse.sectorName,
    });
    return { candidateId: created.candidateId };
  } catch (error) {
    if (error instanceof ApiError && error.errorCode === "DUPLICATE_MOBILE_NUMBER") {
      // Saved by this same upload already: it was cut off before noting it, or Save was pressed twice.
      const phone = (normalizedRow.contactDetails as { phone?: unknown } | undefined)?.phone;
      const saved = await CandidateModel.findOne({ mobileNumber: normalizeMobileNumber(String(phone ?? "")), sourceImportJobId: job.importJobId }).select({ candidateId: 1 });
      if (saved) {
        return { candidateId: saved.candidateId };
      }
    }
    const problems = describeRowProblems(error);
    if (!problems) {
      throw error;
    }
    return { problems };
  }
}

export async function commitCandidateImportJob(
  actor: AuthSession,
  importJobId: string,
  requestId?: string,
  referenceFilters: ImportRowReferenceFilters = {},
) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);

  const job = await ImportJobModel.findOne({ importJobId });

  if (!job) {
    throw new ApiError(404, "IMPORT_JOB_NOT_FOUND", "This file is not here any more. Upload it again");
  }

  resolveScopedCenterFilter(actor, job.centerId);

  if (job.status === "committed") {
    throw new ApiError(409, "IMPORT_ALREADY_COMMITTED", "This file was already saved");
  }

  const programs = await listLearnerProgramNames();
  const sectorFilter = normalizeWhitespace(referenceFilters.sectorName);
  const courseFilter = normalizeWhitespace(referenceFilters.courseName);
  const usesExternalRows = await importJobUsesExternalRows(importJobId);
  const savedBefore = job.committedRows ?? 0;
  let handledRows = 0;
  let stoppedBy: unknown = null;

  try {
    if (usesExternalRows) {
      const COMMIT_BATCH_SIZE = 100;
      const commitFilter: Record<string, unknown> = { importJobId, status: "valid" };
      if (sectorFilter) {
        commitFilter["normalized.referenceDetails.sectorName"] = new RegExp(`^${escapeRegExp(sectorFilter)}$`, "i");
      }
      if (courseFilter) {
        commitFilter["normalized.referenceDetails.courseName"] = new RegExp(`^${escapeRegExp(courseFilter)}$`, "i");
      }

      while (true) {
        const batch = await CandidateImportRowModel.find(commitFilter)
          .sort({ rowNumber: 1 })
          .limit(COMMIT_BATCH_SIZE)
          .lean();

        if (batch.length === 0) {
          break;
        }

        for (const row of batch) {
          const result = await saveImportRow(actor, job, row as Record<string, unknown>, programs, requestId);
          await CandidateImportRowModel.updateOne(
            { rowId: row.rowId },
            { $set: result.candidateId ? { candidateId: result.candidateId, status: "committed" } : { status: "skipped", validationErrors: result.problems } },
          );
          handledRows += 1;
        }
      }
    } else {
      const updatedRows: Array<Record<string, unknown>> = [];
      for (const row of Array.from(job.rows as unknown as Array<Record<string, unknown>>)) {
        if (row.status !== "valid" || !importRowMatchesReferenceFilters(row, referenceFilters)) {
          updatedRows.push(row);
          continue;
        }
        const result = await saveImportRow(actor, job, row, programs, requestId);
        updatedRows.push(result.candidateId ? { ...row, candidateId: result.candidateId, status: "committed" } : { ...row, status: "skipped", validationErrors: result.problems });
        handledRows += 1;
      }
      job.rows = updatedRows as never;
    }
  } catch (error) {
    // Not about one row, for example a lost connection. Record what was saved, then report it.
    stoppedBy = error;
  }

  if (!stoppedBy && handledRows === 0 && (sectorFilter || courseFilter)) {
    throw new ApiError(
      400,
      "IMPORT_FILTER_NO_ROWS",
      "No row of this sector or course can be saved",
    );
  }

  const countRows = async (status: "committed" | "skipped" | "valid") =>
    usesExternalRows
      ? CandidateImportRowModel.countDocuments({ importJobId, status })
      : Array.from(job.rows as unknown as Array<Record<string, unknown>>).filter((row) => row.status === status).length;
  const [savedRows, skippedRows, remainingValidCount] = await Promise.all([countRows("committed"), countRows("skipped"), countRows("valid")]);
  job.committedRows = savedRows;
  job.skippedRows = skippedRows;
  job.validRows = remainingValidCount;

  if (remainingValidCount === 0) {
    job.status = "committed";
    job.committedAt = new Date();
  }

  await job.save();
  await bustDashboardCaches();

  await writeAuditLog({
    action: "candidate.import.committed",
    actorUserId: actor.user.id,
    entityType: "candidate_import",
    entityId: importJobId,
    metadata: {
      committedRows: savedRows - savedBefore,
      remainingValidRows: remainingValidCount,
      skippedRows,
      sectorName: sectorFilter || null,
      courseName: courseFilter || null,
    },
    requestId,
  });

  if (stoppedBy) {
    console.error(`[candidate import] ${importJobId} stopped after ${savedRows} saved rows`, stoppedBy);
    throw new ApiError(500, "IMPORT_INTERRUPTED", `Saving stopped after ${savedRows} learners, and ${remainingValidCount} are still to be saved. Press Save again to continue; nobody is saved twice.`);
  }

  return serializeImportJob(job);
}

export async function queueCandidateSync(actor: AuthSession, candidateId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);

  const candidate = await CandidateModel.findOne({ candidateId });

  if (!candidate) {
    throw new ApiError(404, "CANDIDATE_NOT_FOUND", "This learner is not here any more");
  }

  resolveScopedCenterFilter(actor, candidate.centerId);

  if (candidate.registrationMode === "existing_sidh_link") {
    throw new ApiError(409, "SYNC_NOT_REQUIRED", "This learner is already on SIDH");
  }

  return createQueuedSyncJob(actor, serializeCandidate(candidate), requestId);
}

export async function queueCandidateSyncBulk(actor: AuthSession, input: BulkQueueCandidateSyncInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);

  const candidateIds = Array.from(new Set(bulkQueueCandidateSyncSchema.parse(input).candidateIds));
  const scopedCenterFilter = resolveScopedCenterFilter(actor);

  const items: Array<{ candidateId: string; message: string; status: "queued" | "skipped" }> = [];
  const candidates = await CandidateModel.find({ candidateId: { $in: candidateIds } });
  const candidateById = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));

  const eligible: Array<{ candidate: (typeof candidates)[number]; serialized: SerializedCandidate }> = [];

  for (const candidateId of candidateIds) {
    const candidate = candidateById.get(candidateId);

    if (!candidate) {
      items.push({ candidateId, message: "This learner is not here any more", status: "skipped" });
      continue;
    }

    if (Array.isArray(scopedCenterFilter) && !scopedCenterFilter.includes(candidate.centerId)) {
      items.push({ candidateId, message: "You do not have access to this center", status: "skipped" });
      continue;
    }

    if (candidate.registrationMode === "existing_sidh_link" || candidate.sidhCandidateId) {
      items.push({ candidateId, message: "Already on SIDH", status: "skipped" });
      continue;
    }

    eligible.push({ candidate, serialized: serializeCandidate(candidate) });
  }

  if (eligible.length > 0) {
    const eligibleIds = eligible.map((entry) => entry.candidate.candidateId);
    const alreadyQueuedJobs = await SyncJobModel.find({
      candidateId: { $in: eligibleIds },
      status: { $in: ["queued", "processing"] },
    }).select({ candidateId: 1 });
    const alreadyQueuedIds = new Set(alreadyQueuedJobs.map((job) => job.candidateId));

    const toQueue = eligible.filter((entry) => {
      if (alreadyQueuedIds.has(entry.candidate.candidateId)) {
        items.push({ candidateId: entry.candidate.candidateId, message: "Already waiting to be sent", status: "skipped" });
        return false;
      }

      return true;
    });

    if (toQueue.length > 0) {
      const syncJobDocs = toQueue.map((entry) => ({
        attempts: [],
        candidateId: entry.candidate.candidateId,
        createdByUserId: actor.user.id,
        entityId: entry.candidate.candidateId,
        entityType: "candidate" as const,
        idempotencyKey: buildCandidateSyncIdempotencyKey(entry.serialized),
        maxAttempts: 6,
        payloadSnapshot: entry.serialized,
        status: "queued" as const,
        syncJobId: createPrefixedId("sync"),
      }));

      const insertedJobs = await SyncJobModel.insertMany(syncJobDocs, { ordered: false });
      const syncJobIdByCandidateId = new Map(insertedJobs.map((job) => [job.candidateId, job.syncJobId]));

      await OutboxEventModel.insertMany(
        insertedJobs.map((job) => ({
          entityId: job.candidateId,
          entityType: "candidate",
          eventType: "candidate.sync.queued",
          outboxEventId: createPrefixedId("evt"),
          payload: { candidateId: job.candidateId, syncJobId: job.syncJobId },
        })),
        { ordered: false },
      );

      await CandidateModel.bulkWrite(
        toQueue.map((entry) => ({
          updateOne: {
            filter: { candidateId: entry.candidate.candidateId },
            update: {
              $set: {
                syncState: {
                  lastAttemptAt: null,
                  lastFailureCode: null,
                  lastFailureMessage: null,
                  lastJobId: syncJobIdByCandidateId.get(entry.candidate.candidateId) ?? null,
                  lastSuccessAt: (entry.serialized.syncState as Record<string, unknown> | null)?.lastSuccessAt ?? null,
                  retryCount: (entry.serialized.syncState as Record<string, unknown> | null)?.retryCount ?? 0,
                  status: "queued",
                },
                updatedByUserId: actor.user.id,
              },
            },
          },
        })) as never,
      );

      await writeAuditLog({
        action: "candidate.sync.bulk_queued",
        actorUserId: actor.user.id,
        entityId: requestId ?? "bulk",
        entityType: "candidate",
        metadata: {
          candidateIds: toQueue.map((entry) => entry.candidate.candidateId),
          count: toQueue.length,
        },
        requestId,
      });

      await notifyCandidateSyncQueue();

      for (const entry of toQueue) {
        items.push({
          candidateId: entry.candidate.candidateId,
          message: "Queued for Skill India registration",
          status: "queued",
        });
      }
    }
  }

  return {
    items,
    queuedCount: items.filter((item) => item.status === "queued").length,
    requestedCount: candidateIds.length,
    skippedCount: items.filter((item) => item.status === "skipped").length,
  };
}

export async function listSyncJobs(actor: AuthSession, query: SyncJobsQuery) {
  await connectToDatabase();
  ensureCanReadSyncJobs(actor);

  const scopedCenterFilter = resolveScopedCenterFilter(actor);
  const candidateIds = Array.isArray(scopedCenterFilter)
    ? (await CandidateModel.find({ centerId: { $in: scopedCenterFilter } }).select({ candidateId: 1 })).map((item) => item.candidateId)
    : undefined;
  // Everything the caller may see; the per-status totals use this so the summary covers every job.
  const scopeFilter: Record<string, unknown> = {};

  if (query.entityType) {
    scopeFilter.entityType = query.entityType;
  }

  if (candidateIds) {
    scopeFilter.candidateId = { $in: candidateIds };
  }

  const filter: Record<string, unknown> = query.status ? { ...scopeFilter, status: query.status } : scopeFilter;

  const skip = (query.page - 1) * query.pageSize;
  const [items, total, statusRows] = await Promise.all([
    SyncJobModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.pageSize),
    SyncJobModel.countDocuments(filter),
    SyncJobModel.aggregate<{ _id: string | null; count: number }>([
      { $match: scopeFilter },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const learners = (await CandidateModel.find({ candidateId: { $in: items.map((item) => item.candidateId) } }).select({ candidateId: 1, fullName: 1, mobileNumber: 1 })) as Array<{ candidateId: string; fullName: string; mobileNumber: string }>;
  const learnerById = new Map(learners.map((learner) => [learner.candidateId, learner]));

  return {
    items: items.map((item) => ({
      ...serializeSyncJob(item),
      learnerMobile: learnerById.get(item.candidateId)?.mobileNumber ?? null,
      learnerName: learnerById.get(item.candidateId)?.fullName ?? null,
    })),
    page: query.page,
    pageSize: query.pageSize,
    statusCounts: buildSyncJobStatusCounts(statusRows),
    total,
  };
}

const SYNC_JOB_STATUSES = ["queued", "processing", "succeeded", "failed", "manual_review", "dead_letter"] as const;

export function buildSyncJobStatusCounts(rows: Array<{ _id: string | null; count: number }> | null | undefined) {
  const counts = Object.fromEntries(SYNC_JOB_STATUSES.map((status) => [status, 0])) as Record<
    (typeof SYNC_JOB_STATUSES)[number],
    number
  >;

  for (const row of rows ?? []) {
    if (row._id && row._id in counts) {
      counts[row._id as (typeof SYNC_JOB_STATUSES)[number]] = row.count;
    }
  }

  return counts;
}

export async function getSyncJob(actor: AuthSession, syncJobId: string) {
  await connectToDatabase();
  ensureCanReadSyncJobs(actor);

  const job = await SyncJobModel.findOne({ syncJobId });

  if (!job) {
    throw new ApiError(404, "SYNC_JOB_NOT_FOUND", "This entry is not here any more");
  }

  const candidate = await CandidateModel.findOne({ candidateId: job.candidateId });
  if (!candidate) {
    throw new ApiError(404, "CANDIDATE_NOT_FOUND", "This learner was deleted");
  }

  resolveScopedCenterFilter(actor, candidate.centerId);

  const transactions = await SidhApiTransactionModel.find({ syncJobId }).sort({ createdAt: -1 }).limit(20);

  return {
    ...serializeSyncJob(job),
    learner: serializeCandidate(candidate),
    transactions: transactions.map((transaction) => ({
      transactionId: transaction.transactionId,
      operation: transaction.operation,
      endpoint: transaction.endpoint,
      responseStatus: transaction.responseStatus,
      success: transaction.success,
      createdAt: toIsoDate(transaction.createdAt),
    })),
  };
}

export async function retrySyncJob(actor: AuthSession, syncJobId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteSyncJobs(actor);

  const job = await SyncJobModel.findOne({ syncJobId });

  if (!job) {
    throw new ApiError(404, "SYNC_JOB_NOT_FOUND", "This entry is not here any more");
  }

  const candidate = await CandidateModel.findOne({ candidateId: job.candidateId });

  if (!candidate) {
    throw new ApiError(404, "CANDIDATE_NOT_FOUND", "This learner is not here any more");
  }

  resolveScopedCenterFilter(actor, candidate.centerId);

  if (job.status === "processing") {
    throw new ApiError(409, "SYNC_JOB_BUSY", "This learner is being sent now. Please wait");
  }

  // A failed learner may have been linked to an existing SIDH ID since; retrying would register them twice.
  if (candidate.sidhCandidateId) {
    throw new ApiError(409, "SYNC_NOT_REQUIRED", "This learner is already on SIDH");
  }

  // A fresh start with every try, unless the worker has picked it up in the meantime.
  const requeued = await SyncJobModel.findOneAndUpdate(
    { status: { $ne: "processing" }, syncJobId },
    { $set: { lockId: null, lockedAt: null, nextRunAt: new Date(), retryCount: 0, status: "queued" } },
    { returnDocument: "after" },
  );
  if (!requeued) {
    throw new ApiError(409, "SYNC_JOB_BUSY", "This learner is being sent now. Please wait");
  }

  candidate.syncState = {
    ...(candidate.syncState ?? {}),
    status: "queued",
    lastJobId: syncJobId,
  } as never;
  await candidate.save();

  await writeAuditLog({
    action: "candidate.sync.retried",
    actorUserId: actor.user.id,
    entityType: "sync_job",
    entityId: syncJobId,
    metadata: { candidateId: job.candidateId },
    requestId,
  });

  await writeSyncEvent({
    entityId: job.candidateId,
    entityType: "candidate",
    eventType: "requeued",
    requestId,
    syncJobId,
  });

  await notifyCandidateSyncQueue();

  return serializeSyncJob(requeued as never);
}