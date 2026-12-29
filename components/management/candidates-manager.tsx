"use client";

import { memo, startTransition, useEffect, useMemo, useState } from "react";

import {
  IconArrowRight,
  IconCertificate,
  IconChevronLeft,
  IconChevronRight,
  IconCircleCheck,
  IconDownload,
  IconEye,
  IconFileSpreadsheet,
  IconFilter,
  IconLink,
  IconListCheck,
  IconLoader2,
  IconPencil,
  IconPlayerPlay,
  IconPlus,
  IconTrash,
  IconRefresh,
  IconRotateClockwise,
  IconSearch,
  IconSend,
  IconUpload,
  IconUserPlus,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { apiFetch, ClientApiError, type ApiEnvelope } from "@/lib/client/api";
import { clearLinkedFilterQuery, swrKey, useApiSWR, usePortalMutate } from "@/lib/client/use-api-swr";
import { usePortalOptions } from "@/lib/client/use-portal-options";
import { downloadCandidateImportTemplateWorkbook } from "@/lib/candidate-import-template-excel";
import type { CandidateImportTemplateOptions } from "@/lib/candidate-import-template-workbook";
import {
  CANDIDATE_GENDER_OPTIONS,
  CANDIDATE_NAME_PREFIX_OPTIONS,
  getCandidateProgramLabel,
  toCandidateProgram,
} from "@/lib/candidate-field-options";
import {
  CANDIDATE_STATE_OPTIONS,
  listCandidateDistrictsForState,
  normalizeCandidateDistrict,
  normalizeCandidateState,
} from "@/lib/candidate-location-options";
import {
  COMPLETED_COURSE_LIST_MODES,
  DEFAULT_COMPLETED_COURSE_LIST_MODE,
  type CompletedCourseListMode,
} from "@/lib/completed-course-list-filter";
import { cn } from "@/lib/utils";
import {
  CANDIDATE_SYNC_GROUP_FILTERS,
  CANDIDATE_SYNC_GROUP_LABELS,
  CANDIDATE_TRAINING_STATUS_FILTERS,
  CANDIDATE_TRAINING_STATUS_LABELS,
  isCandidateSyncGroupFilter,
} from "@/lib/candidate-sync-groups";
import { formatUserDateTime } from "@/lib/format-datetime";
import { SyncProblemNotice } from "@/components/management/sync-problem-notice";
import BulkSidhLinkPanel from "@/components/management/bulk-sidh-link-panel";

type CandidatesManagerProps = {
  portal: "admin" | "training_partner";
};

type AddressFormState = {
  address: string;
  city: string;
  constituency: string;
  district: string;
  pinCode: string;
  state: string;
  tehsil: string;
};

type CandidateRecord = {
  candidateId: string;
  centerId: string;
  contactDetails: {
    email: string | null;
    mobileNumber: string;
  };
  locationDetails: {
    centerName: string | null;
    district: string | null;
    state: string | null;
  };
  experience: {
    employmentDetails: string | null;
    employmentStatus: string | null;
    employed: string | null;
    heardAboutUs: string | null;
    monthsOfPreviousExperience: number | null;
    previousExperienceSector: string | null;
    trainingStatus: string | null;
  };
  identity: {
    idNumber: string | null;
    idType: string;
    typeOfAlternateId: string | null;
  };
  personalDetails: {
    category: string | null;
    dateOfBirth: string | null;
    disability: boolean;
    fathersName: string | null;
    fullName: string;
    gender: string | null;
    guardiansName: string | null;
    maritalStatus: string | null;
    mothersName: string | null;
    religion: string | null;
    salutation: string | null;
    typeOfDisability: string | null;
    educationLevel: string | null;
  };
  permanentAddress: AddressFormState;
  communicationAddress: AddressFormState & { sameAsPermanent: boolean };
  domicile: {
    district: string | null;
    state: string | null;
  };
  program: string | null;
  programId: string;
  referenceDetails?: {
    courseId: string | null;
    courseName: string | null;
    sectorName: string | null;
  };
  registrationMode: "internal_registration" | "existing_sidh_link";
  sidhCandidateId: string | null;
  /** Other learner records with the same NSDC_SIDH ID; NSDC_SIDH sees them all as one person. */
  sharedSidhIdWith?: Array<{ candidateId: string; fullName: string; mobileNumber: string | null }>;
  createdAt: string | null;
  syncState: {
    lastAttemptAt?: string | null;
    lastFailureCode?: string | null;
    lastFailureMessage?: string | null;
    lastJobId?: string | null;
    lastSuccessAt?: string | null;
    retryCount?: number;
    status?: string | null;
  } | null;
};

type PagedCandidates = {
  items: CandidateRecord[];
  page: number;
  pageSize: number;
  total: number;
};

type SyncAttempt = {
  attemptId?: string;
  failureCode?: string | null;
  failureMessage?: string | null;
  finishedAt?: string | null;
  remoteCandidateId?: string | null;
  responseCode?: number | null;
  retryable?: boolean;
  startedAt?: string | null;
  status?: string;
};

type SyncTransaction = {
  createdAt: string | null;
  endpoint: string;
  operation: string;
  responseStatus: number | null;
  success: boolean;
  transactionId: string;
};

type SyncJobRecord = {
  attempts: SyncAttempt[];
  candidateId: string;
  createdAt?: string | null;
  entityId: string;
  entityType: string;
  latestRemoteCandidateId: string | null;
  nextRunAt?: string | null;
  payloadSnapshot: Record<string, unknown>;
  retryCount: number;
  status: string;
  syncJobId: string;
  transactions?: SyncTransaction[];
  updatedAt?: string | null;
};

type PagedSyncJobs = {
  items: SyncJobRecord[];
  page: number;
  pageSize: number;
  /** Jobs per status across the whole queue, not just the page shown. */
  statusCounts?: Record<string, number>;
  total: number;
};

type ImportJobRecord = {
  centerId: string;
  committedRows: number;
  duplicateRows: number;
  fileName: string;
  importJobId: string;
  invalidRows: number;
  programId: string;
  /** Rows that were ready but could not be saved; each has its reason. */
  skippedRows: number;
  status: string;
  totalRows: number;
  validRows: number;
};

type ImportRowRecord = {
  candidateId: string | null;
  duplicateOfCandidateId: string | null;
  errors: Array<{ field?: string; message: string }>;
  normalized: Record<string, unknown>;
  rowId: string;
  rowNumber: number;
  status: string;
};

type PagedImportRows = {
  filterOptions?: {
    coursesBySector: Record<string, string[]>;
    sectorNames: string[];
  };
  items: ImportRowRecord[];
  page: number;
  pageSize: number;
  total: number;
};

type ImportRowStatusFilter = "" | "committed" | "duplicate" | "invalid" | "skipped" | "valid";

type ImportReferenceFilters = {
  courseName: string;
  sectorName: string;
};

const initialImportReferenceFilters: ImportReferenceFilters = {
  courseName: "",
  sectorName: "",
};

type ImportRowPreview = {
  centerName: string;
  countryCode: string;
  courseName: string;
  program: string;
  district: string;
  dob: string;
  email: string;
  fatherName: string;
  fullName: string;
  gender: string;
  guardianName: string;
  mobile: string;
  namePrefix: string;
  sectorName: string;
  state: string;
};

const EMPTY_FIELD = "Not provided";

function displayImportValue(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : EMPTY_FIELD;
}

function extractImportRowPreview(normalized: Record<string, unknown>): ImportRowPreview {
  const personal = (normalized.personalDetails ?? {}) as Record<string, unknown>;
  const contact = (normalized.contactDetails ?? {}) as Record<string, unknown>;
  const location = (normalized.locationDetails ?? {}) as Record<string, unknown>;
  const reference = (normalized.referenceDetails ?? {}) as Record<string, unknown>;
  const program = String(normalized.program ?? "").trim();
  const namePrefix = String(personal.namePrefix ?? personal.salutation ?? "").trim();
  const fullName = String(personal.firstName ?? "").trim();

  return {
    centerName: displayImportValue(String(location.centerName ?? "")),
    courseName: displayImportValue(String(reference.courseName ?? "")),
    program: displayImportValue(program),
    district: displayImportValue(String(location.district ?? location.city ?? "")),
    countryCode: displayImportValue(String(contact.countryCode ?? "91")),
    dob: displayImportValue(String(personal.dob ?? personal.dateOfBirth ?? "")),
    email: displayImportValue(String(contact.email ?? "")),
    fatherName: displayImportValue(String(personal.fatherName ?? personal.fathersName ?? "")),
    fullName: displayImportValue(fullName),
    gender: displayImportValue(String(personal.gender ?? "")),
    guardianName: displayImportValue(String(personal.guardianName ?? personal.guardiansName ?? "")),
    mobile: displayImportValue(String(contact.phone ?? contact.mobileNumber ?? "")),
    namePrefix: displayImportValue(namePrefix),
    sectorName: displayImportValue(String(reference.sectorName ?? "")),
    state: displayImportValue(String(location.state ?? "")),
  };
}

const IMPORT_FIELD_LABELS: Record<string, string> = {
  program: "Program",
  duplicateHash: "Duplicate check",
  "contactDetails.email": "Email",
  "contactDetails.phone": "Phone",
  "locationDetails.centerName": "Training center",
  "locationDetails.district": "District",
  "locationDetails.state": "State",
  "personalDetails.dob": "Date of birth",
  "personalDetails.fatherName": "Father name",
  "personalDetails.firstName": "Full name",
  "personalDetails.gender": "Gender",
  "personalDetails.guardianName": "Guardian name",
  "personalDetails.namePrefix": "Name prefix",
  "referenceDetails.courseName": "Course (reference only)",
  "referenceDetails.sectorName": "Sector (reference only)",
};

function formatImportError(error: { field?: string; message: string }) {
  const fieldLabel = error.field
    ? IMPORT_FIELD_LABELS[error.field] ?? error.field.replace(/\./g, " → ")
    : null;
  const message = error.message
    .replace(/Matches existing candidate (\S+)/, "Already saved as learner $1")
    .replace(/Matches another row in this import/, "Same phone number appears again in this file")
    .replace(/Mobile number already used by (\S+)/, "Phone already used by learner $1");

  return fieldLabel ? `${fieldLabel}: ${message}` : message;
}

function formatImportStatusLabel(status: string) {
  const labels: Record<string, string> = {
    committed: "Saved",
    duplicate: "Duplicate",
    invalid: "Has errors",
    skipped: "Not saved",
    valid: "Ready to save",
  };

  return labels[status] ?? formatStatusLabel(status);
}

function extractSyncPayloadSummary(payload: Record<string, unknown>) {
  const personal = (payload.personalDetails ?? {}) as Record<string, unknown>;
  const contact = (payload.contactDetails ?? {}) as Record<string, unknown>;
  const location = (payload.locationDetails ?? {}) as Record<string, unknown>;

  return {
    centerName: String(location.centerName ?? "").trim() || "—",
    district: String(location.district ?? location.city ?? "").trim() || "—",
    dob: String(personal.dateOfBirth ?? "").trim() || "—",
    email: String(contact.email ?? "").trim() || "—",
    fullName: String(personal.fullName ?? "").trim() || "—",
    gender: String(personal.gender ?? "").trim() || "—",
    mobile: String(contact.mobileNumber ?? "").trim() || "—",
    state: String(location.state ?? "").trim() || "—",
  };
}

type ImportFormState = {
  file: File | null;
};

const emptyImportForm: ImportFormState = {
  file: null,
};

type CandidateFilters = {
  centerId: string;
  completedCourse: CompletedCourseListMode;
  district: string;
  gender: string;
  page: number;
  pageSize: number;
  programId: string;
  referenceCourseId: string;
  referenceSectorName: string;
  registeredFrom: string;
  registeredTo: string;
  registrationMode: string;
  search: string;
  state: string;
  syncStatus: string;
  trainingStatus: string;
  /** "only" lists learners whose NSDC_SIDH ID another learner record also has. */
  duplicateSidhId: string;
};

type CourseOption = {
  courseId: string;
  courseName: string;
  sectorId?: string | null;
  shortForm?: string | null;
};

type SectorOption = {
  name: string;
  sectorId: string;
};

type IndividualCandidateFormState = {
  centerId: string;
  courseId: string;
  program: string;
  countryCode: string;
  district: string;
  dob: string;
  email: string;
  fatherName: string;
  firstName: string;
  gender: string;
  guardianName: string;
  namePrefix: string;
  phone: string;
  state: string;
};

type SyncFilters = {
  page: number;
  pageSize: number;
  status: string;
};

type ProcessSyncJobsResult = {
  deadLetterCount: number;
  jobs: Array<{
    candidateId: string;
    message: string;
    remoteCandidateId: string | null;
    status: string;
    syncJobId: string;
  }>;
  manualReviewCount: number;
  processedCount: number;
  retryScheduledCount: number;
  succeededCount: number;
};

type BulkQueueResult = {
  items: Array<{
    candidateId: string;
    message: string;
    status: "queued" | "skipped";
  }>;
  queuedCount: number;
  requestedCount: number;
  skippedCount: number;
};

type CandidateWorkspaceTab = "all_candidates" | "bulk_upload" | "skill_india_queue";

const portalContent = {
  admin: {
    description:
      "Register learners one at a time or in bulk, then send them to the NSDC_SIDH portal when ready.",
    heading: "Learners",
  },
  training_partner: {
    description:
      "Manage learners at your centers — register, import from Excel, and track NSDC_SIDH portal sync.",
    heading: "Learners",
  },
} as const;

const candidateSyncStatusOptions = ["not_queued", "queued", "processing", "synced", "failed", "manual_review", "linked"];
const syncJobStatusOptions = ["queued", "processing", "succeeded", "failed", "manual_review", "dead_letter"];
const pageSizeOptions = [25, 50, 100];
const candidateWorkspaceTabs: Array<{ icon: React.ReactNode; id: CandidateWorkspaceTab; label: string }> = [
  { icon: <IconUsers className="h-4 w-4" />, id: "all_candidates", label: "All learners" },
  { icon: <IconFileSpreadsheet className="h-4 w-4" />, id: "bulk_upload", label: "Bulk import" },
  { icon: <IconSend className="h-4 w-4" />, id: "skill_india_queue", label: "Sync queue" },
];

type CenterOption = {
  centerId: string;
  centerName: string;
};

type ProgramOption = {
  name: string;
  programId: string;
};

const emptyLinkForm = {
  centerId: "",
  dateOfBirth: "",
  fullName: "",
  mobileNumber: "",
  programId: "",
  sidhCandidateId: "",
};

const initialCandidateFilters: CandidateFilters = {
  centerId: "",
  completedCourse: DEFAULT_COMPLETED_COURSE_LIST_MODE,
  district: "",
  gender: "",
  page: 1,
  pageSize: 12,
  programId: "",
  referenceCourseId: "",
  referenceSectorName: "",
  registeredFrom: "",
  registeredTo: "",
  registrationMode: "",
  search: "",
  state: "",
  syncStatus: "",
  trainingStatus: "",
  duplicateSidhId: "",
};

const candidateSyncStatusFilterValues: readonly string[] = [...candidateSyncStatusOptions, ...CANDIDATE_SYNC_GROUP_FILTERS];

/** Reads the filters a dashboard link asked for, ignoring anything it does not recognise. */
function parseLinkedCandidateFilters(params: Pick<URLSearchParams, "get">): Partial<CandidateFilters> {
  const linked: Partial<CandidateFilters> = {};
  const sync = params.get("sync") ?? "";
  const training = params.get("training") ?? "";
  const course = params.get("course") ?? "";

  // Dashboard totals count every learner, including those who already completed a course.
  if ((COMPLETED_COURSE_LIST_MODES as readonly string[]).includes(course)) {
    linked.completedCourse = course as CompletedCourseListMode;
  }
  if (params.get("duplicate") === "sidh") {
    linked.duplicateSidhId = "only";
  }

  if (candidateSyncStatusFilterValues.includes(sync)) {
    linked.syncStatus = sync;
  }
  if ((CANDIDATE_TRAINING_STATUS_FILTERS as readonly string[]).includes(training)) {
    linked.trainingStatus = training;
    // The dashboard counts every learner with this training status, including past completions.
    linked.completedCourse ??= "include";
  }

  return linked;
}

function countActiveCandidateFilters(filters: CandidateFilters) {
  return [
    filters.search,
    filters.syncStatus,
    filters.trainingStatus,
    filters.duplicateSidhId,
    filters.state,
    filters.district,
    filters.centerId,
    filters.referenceSectorName,
    filters.referenceCourseId,
    filters.gender,
    filters.registrationMode,
    filters.programId,
    filters.registeredFrom,
    filters.registeredTo,
  ].filter(Boolean).length;
}

const emptyIndividualCandidateForm: IndividualCandidateFormState = {
  centerId: "",
  courseId: "",
  program: "",
  countryCode: "91",
  district: "",
  dob: "",
  email: "",
  fatherName: "",
  firstName: "",
  gender: "",
  guardianName: "",
  namePrefix: "",
  phone: "",
  state: "",
};

const initialSyncFilters: SyncFilters = {
  page: 1,
  pageSize: 12,
  status: "",
};

function formatCourseOptionLabel(course: CourseOption, duplicateCourseNames?: Set<string>) {
  const shortForm = course.shortForm?.trim();
  const baseLabel = shortForm ? `${course.courseName} (${shortForm})` : course.courseName;
  const normalizedName = course.courseName.trim().toLowerCase();

  if (duplicateCourseNames?.has(normalizedName)) {
    return `${baseLabel} · ${course.courseId}`;
  }

  return baseLabel;
}

function getSortedCourseOptions(courses: CourseOption[]) {
  return courses
    .slice()
    .sort((left, right) => left.courseName.localeCompare(right.courseName) || left.courseId.localeCompare(right.courseId));
}

function getDuplicateCourseNames(courses: CourseOption[]) {
  const counts = new Map<string, number>();

  for (const course of courses) {
    const key = course.courseName.trim().toLowerCase();
    if (!key) {
      continue;
    }

    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return new Set(Array.from(counts.entries()).filter(([, count]) => count > 1).map(([name]) => name));
}

function findSelectedCourse(form: IndividualCandidateFormState, courseOptions: CourseOption[]) {
  return courseOptions.find((course) => course.courseId === form.courseId) ?? null;
}

function buildIndividualCandidatePayload(
  form: IndividualCandidateFormState,
  centers: CenterOption[],
  courseOptions: CourseOption[],
) {
  const selectedCenter = centers.find((center) => center.centerId === form.centerId);
  const selectedCourse = findSelectedCourse(form, courseOptions);

  return {
    program: form.program,
    personalDetails: {
      namePrefix: form.namePrefix,
      firstName: form.firstName,
      gender: form.gender,
      dob: form.dob,
      fatherName: form.fatherName,
      guardianName: form.guardianName,
    },
    contactDetails: {
      email: form.email,
      phone: form.phone,
      countryCode: form.countryCode,
    },
    locationDetails: {
      state: form.state,
      district: form.district,
      centerName: selectedCenter?.centerName ?? "",
      centerId: form.centerId,
    },
    ...(form.courseId
      ? {
          referenceDetails: selectedCourse
            ? {
                courseId: selectedCourse.courseId,
                courseName: selectedCourse.courseName,
              }
            : {
                courseId: form.courseId,
              },
        }
      : {}),
  };
}

function buildIndividualCandidateUpdatePayload(
  form: IndividualCandidateFormState,
  centers: CenterOption[],
  courseOptions: CourseOption[],
) {
  const selectedCenter = centers.find((center) => center.centerId === form.centerId);
  const selectedCourse = findSelectedCourse(form, courseOptions);

  return {
    centerId: form.centerId,
    programId: form.program,
    personalDetails: {
      salutation: form.namePrefix,
      fullName: form.firstName,
      gender: form.gender,
      dateOfBirth: form.dob,
      fathersName: form.fatherName,
      guardiansName: form.guardianName,
    },
    contactDetails: {
      email: form.email,
      mobileNumber: form.phone,
      countryCode: form.countryCode,
    },
    locationDetails: {
      state: form.state,
      district: form.district,
      centerName: selectedCenter?.centerName ?? "",
    },
    permanentAddress: {
      state: form.state,
      district: form.district,
    },
    referenceDetails: form.courseId
      ? selectedCourse
        ? {
            courseId: selectedCourse.courseId,
            courseName: selectedCourse.courseName,
          }
        : {
            courseId: form.courseId,
          }
      : null,
  };
}

function candidateToIndividualForm(candidate: CandidateRecord): IndividualCandidateFormState {
  const rawState = candidate.locationDetails?.state ?? candidate.permanentAddress?.state ?? "";
  const rawDistrict =
    candidate.locationDetails?.district ??
    candidate.permanentAddress?.district ??
    candidate.permanentAddress?.city ??
    "";
  const state = normalizeCandidateState(rawState);
  const district = normalizeCandidateDistrict(state, rawDistrict);

  return {
    centerId: candidate.centerId,
    courseId: candidate.referenceDetails?.courseId ?? "",
    program: candidate.program ?? getCandidateProgramLabel(candidate.programId),
    countryCode: "91",
    district,
    dob: candidate.personalDetails.dateOfBirth ?? "",
    email: candidate.contactDetails.email ?? "",
    fatherName: candidate.personalDetails.fathersName ?? "",
    firstName: candidate.personalDetails.fullName ?? "",
    gender: candidate.personalDetails.gender ?? "",
    guardianName: candidate.personalDetails.guardiansName ?? "",
    namePrefix: candidate.personalDetails.salutation ?? "",
    phone: candidate.contactDetails.mobileNumber,
    state,
  };
}

function canModifyLearnerBeforeSidh(candidate: CandidateRecord) {
  if (candidate.registrationMode === "existing_sidh_link") {
    return false;
  }

  if (candidate.sidhCandidateId) {
    return false;
  }

  const status = candidate.syncState?.status ?? "not_queued";
  // Incomplete "synced" without a SIDH candidate ID must remain editable.
  if (status === "queued" || status === "processing") {
    return false;
  }

  return true;
}

async function downloadCandidateImportTemplate() {
  const options = await apiFetch<CandidateImportTemplateOptions>("/api/v1/candidates/imports/template/options");
  await downloadCandidateImportTemplateWorkbook("candidate_details.xlsx", options);
}

function buildCandidateFilterQuery(filters: Pick<
  CandidateFilters,
  | "search"
  | "syncStatus"
  | "trainingStatus"
  | "duplicateSidhId"
  | "state"
  | "district"
  | "centerId"
  | "referenceCourseId"
  | "referenceSectorName"
  | "gender"
  | "registrationMode"
  | "programId"
  | "registeredFrom"
  | "registeredTo"
  | "completedCourse"
>) {
  return buildQueryString({
    search: filters.search || undefined,
    syncStatus: filters.syncStatus || undefined,
    trainingStatus: filters.trainingStatus || undefined,
    duplicateSidhId: filters.duplicateSidhId || undefined,
    state: filters.state || undefined,
    district: filters.district || undefined,
    centerId: filters.centerId || undefined,
    referenceCourseId: filters.referenceCourseId || undefined,
    referenceSectorName: filters.referenceSectorName || undefined,
    gender: filters.gender || undefined,
    registrationMode: filters.registrationMode || undefined,
    programId: filters.programId || undefined,
    registeredFrom: filters.registeredFrom || undefined,
    registeredTo: filters.registeredTo || undefined,
    completedCourse: filters.completedCourse || DEFAULT_COMPLETED_COURSE_LIST_MODE,
  });
}

async function downloadCandidateExport(filters: CandidateFilters) {
  const query = buildCandidateFilterQuery(filters);
  const response = await fetch(`/api/v1/candidates/exports?${query}`, {
    credentials: "include",
  });

  if (!response.ok) {
    let message = "Unable to export learners";
    try {
      const payload = (await response.json()) as { message?: string };
      if (payload.message) {
        message = payload.message;
      }
    } catch {
      // Keep default message when the response is not JSON.
    }

    throw createApiError(message, response.status);
  }

  const blob = await response.blob();
  const stamp = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `candidates_export_${stamp}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function createApiError(message: string, status = 400) {
  return new ClientApiError(message, status);
}

function buildQueryString(values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      continue;
    }

    const normalized = String(value).trim();

    if (!normalized) {
      continue;
    }

    params.set(key, normalized);
  }

  return params.toString();
}

function formatDateTime(value?: string | null) {
  return formatUserDateTime(value, "Not available");
}

function formatStatusLabel(value?: string | null) {
  if (!value) {
    return "Unknown";
  }

  if (isCandidateSyncGroupFilter(value)) {
    return CANDIDATE_SYNC_GROUP_LABELS[value];
  }

  const labels: Record<string, string> = {
    dead_letter: "Permanently failed",
    failed: "Send failed",
    linked: "Linked",
    manual_review: "Needs review",
    not_queued: "Not sent",
    processing: "Sending now",
    queued: "In queue",
    succeeded: "Completed",
    synced: "Registered",
  };

  return labels[value] ?? value.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

type LearnerActionState = {
  canQueue: boolean;
  canSelect: boolean;
  canViewQueue: boolean;
  disableReason?: string;
  nextStep: string;
  status: string;
  statusLabel: string;
};

function getLearnerActionState(candidate: CandidateRecord): LearnerActionState {
  const status = candidate.syncState?.status ?? (candidate.sidhCandidateId ? "linked" : "not_queued");

  if (candidate.registrationMode === "existing_sidh_link") {
    return {
      canQueue: false,
      canSelect: false,
      canViewQueue: false,
      disableReason: "This learner was linked from the NSDC_SIDH portal",
      nextStep: "No sync needed — enroll in a batch when ready",
      status,
      statusLabel: "Linked externally",
    };
  }

  if (candidate.sidhCandidateId) {
    return {
      canQueue: false,
      canSelect: false,
      canViewQueue: false,
      disableReason: "Already registered on the NSDC_SIDH portal",
      nextStep: "Enroll this learner in a training batch",
      status,
      statusLabel: "Registered",
    };
  }

  if (status === "queued" || status === "processing") {
    return {
      canQueue: false,
      canSelect: false,
      canViewQueue: true,
      disableReason: "Already waiting in the sync queue",
      nextStep: "Open Sync queue and run sync to submit",
      status,
      statusLabel: status === "processing" ? "Sending now" : "In queue",
    };
  }

  if (status === "failed" || status === "manual_review") {
    return {
      canQueue: true,
      canSelect: true,
      canViewQueue: Boolean(candidate.syncState?.lastJobId),
      nextStep: "Add to queue again, then run sync",
      status,
      statusLabel: status === "failed" ? "Send failed" : "Needs review",
    };
  }

  return {
    canQueue: true,
    canSelect: true,
    canViewQueue: false,
    nextStep: "Select and add to NSDC_SIDH queue",
    status,
    statusLabel: "Ready to send",
  };
}

function getStatusPillClass(status?: string | null) {
  if (!status) {
    return "bg-slate-100 text-slate-700";
  }

  if (["synced", "succeeded", "linked", "valid", "committed"].includes(status)) {
    return "bg-emerald-100 text-emerald-700";
  }

  if (["failed", "manual_review", "dead_letter", "invalid", "skipped"].includes(status)) {
    return "bg-rose-100 text-rose-700";
  }

  if (["duplicate"].includes(status)) {
    return "bg-amber-100 text-amber-700";
  }

  if (["processing"].includes(status)) {
    return "bg-amber-100 text-amber-700";
  }

  return "bg-sky-100 text-sky-700";
}

async function uploadCandidateImport(form: ImportFormState) {
  if (!form.file) {
    throw createApiError("Choose an Excel file before uploading");
  }

  const body = new FormData();
  body.set("file", form.file);

  const response = await fetch("/api/v1/candidates/imports", {
    body,
    credentials: "include",
    method: "POST",
  });
  const payload = (await response.json()) as ApiEnvelope<ImportJobRecord>;

  if (!response.ok || !payload.success) {
    throw new ClientApiError(payload.message ?? "Import upload failed", response.status);
  }

  return payload.data;
}

async function fetchImportRows(
  jobId: string,
  page: number,
  pageSize: number,
  status?: ImportRowStatusFilter,
  referenceFilters: ImportReferenceFilters = initialImportReferenceFilters,
) {
  return apiFetch<PagedImportRows>(
    `/api/v1/candidates/imports/${jobId}/rows?${buildQueryString({
      page,
      pageSize,
      status: status || undefined,
      sectorName: referenceFilters.sectorName || undefined,
      courseName: referenceFilters.courseName || undefined,
    })}`,
  );
}

async function queueCandidateSyncBulk(candidateIds: string[]) {
  return apiFetch<BulkQueueResult>("/api/v1/candidates/sync/bulk", {
    body: JSON.stringify({ candidateIds }),
    method: "POST",
  });
}

export default function CandidatesManager({ portal }: CandidatesManagerProps) {
  const [activeTab, setActiveTab] = useState<CandidateWorkspaceTab>("all_candidates");
  // Dashboard numbers link here with the filter that lists exactly what they counted.
  const searchParams = useSearchParams();
  const [candidateFilters, setCandidateFilters] = useState<CandidateFilters>(() => ({
    ...initialCandidateFilters,
    ...parseLinkedCandidateFilters(searchParams),
  }));
  const [searchDraft, setSearchDraft] = useState("");
  const [showAdvancedCandidateFilters, setShowAdvancedCandidateFilters] = useState(false);
  const [syncFilters, setSyncFilters] = useState(initialSyncFilters);
  const [importForm, setImportForm] = useState(emptyImportForm);
  const [individualCandidateForm, setIndividualCandidateForm] = useState(emptyIndividualCandidateForm);
  const [currentImportJob, setCurrentImportJob] = useState<ImportJobRecord | null>(null);
  const [importRows, setImportRows] = useState<ImportRowRecord[]>([]);
  const [importPagination, setImportPagination] = useState({ page: 1, pageSize: 50, total: 0 });
  const [importRowStatusFilter, setImportRowStatusFilter] = useState<ImportRowStatusFilter>("");
  const [importReferenceFilters, setImportReferenceFilters] = useState(initialImportReferenceFilters);
  const [importFilterOptions, setImportFilterOptions] = useState<{
    coursesBySector: Record<string, string[]>;
    sectorNames: string[];
  }>({ coursesBySector: {}, sectorNames: [] });
  const [isLoadingImportRows, setIsLoadingImportRows] = useState(false);
  const [selectedImportRow, setSelectedImportRow] = useState<ImportRowRecord | null>(null);
  const [showImportRowModal, setShowImportRowModal] = useState(false);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [selectedSyncJobId, setSelectedSyncJobId] = useState<string | null>(null);
  const [selectedSyncJob, setSelectedSyncJob] = useState<SyncJobRecord | null>(null);
  const [processLimit, setProcessLimit] = useState("5");
  const { revalidateKeys, revalidatePrefix } = usePortalMutate();
  const sharedCandidateFilterQuery = useMemo(
    () => ({
      search: candidateFilters.search || undefined,
      syncStatus: candidateFilters.syncStatus || undefined,
      trainingStatus: candidateFilters.trainingStatus || undefined,
      duplicateSidhId: candidateFilters.duplicateSidhId || undefined,
      state: candidateFilters.state || undefined,
      district: candidateFilters.district || undefined,
      centerId: candidateFilters.centerId || undefined,
      referenceCourseId: candidateFilters.referenceCourseId || undefined,
      referenceSectorName: candidateFilters.referenceSectorName || undefined,
      gender: candidateFilters.gender || undefined,
      registrationMode: candidateFilters.registrationMode || undefined,
      programId: candidateFilters.programId || undefined,
      registeredFrom: candidateFilters.registeredFrom || undefined,
      registeredTo: candidateFilters.registeredTo || undefined,
    }),
    [candidateFilters],
  );
  const showingCompletedCourse = candidateFilters.completedCourse === "only";
  const candidatesKey = useMemo(
    () =>
      swrKey("/api/v1/candidates", {
        ...sharedCandidateFilterQuery,
        completedCourse: candidateFilters.completedCourse,
        page: candidateFilters.page,
        pageSize: candidateFilters.pageSize,
      }),
    [candidateFilters.completedCourse, candidateFilters.page, candidateFilters.pageSize, sharedCandidateFilterQuery],
  );
  const defaultLearnersCountKey = useMemo(
    () =>
      showingCompletedCourse
        ? swrKey("/api/v1/candidates", {
            ...sharedCandidateFilterQuery,
            completedCourse: "exclude",
            page: 1,
            pageSize: 1,
          })
        : null,
    [sharedCandidateFilterQuery, showingCompletedCourse],
  );
  const completedLearnersCountKey = useMemo(
    () =>
      showingCompletedCourse
        ? null
        : swrKey("/api/v1/candidates", {
            ...sharedCandidateFilterQuery,
            completedCourse: "only",
            page: 1,
            pageSize: 1,
          }),
    [sharedCandidateFilterQuery, showingCompletedCourse],
  );
  // Card totals come from the server, with the same filter the card applies when clicked,
  // so the number on the card is the number of learners the list then shows.
  const isDefaultCourseMode = candidateFilters.completedCourse === DEFAULT_COMPLETED_COURSE_LIST_MODE;
  const showingReadyToSend = isDefaultCourseMode && candidateFilters.syncStatus === "ready_to_send";
  const showingNeedsAttention = isDefaultCourseMode && candidateFilters.syncStatus === "needs_attention";
  const readyToSendCountKey = useMemo(
    () =>
      showingReadyToSend
        ? null
        : swrKey("/api/v1/candidates", {
            ...sharedCandidateFilterQuery,
            syncStatus: "ready_to_send",
            completedCourse: DEFAULT_COMPLETED_COURSE_LIST_MODE,
            page: 1,
            pageSize: 1,
          }),
    [sharedCandidateFilterQuery, showingReadyToSend],
  );
  const needsAttentionCountKey = useMemo(
    () =>
      showingNeedsAttention
        ? null
        : swrKey("/api/v1/candidates", {
            ...sharedCandidateFilterQuery,
            syncStatus: "needs_attention",
            completedCourse: DEFAULT_COMPLETED_COURSE_LIST_MODE,
            page: 1,
            pageSize: 1,
          }),
    [sharedCandidateFilterQuery, showingNeedsAttention],
  );
  const syncJobsKey = useMemo(
    () =>
      swrKey("/api/v1/sync/jobs", {
        page: syncFilters.page,
        pageSize: syncFilters.pageSize,
        status: syncFilters.status || undefined,
      }),
    [syncFilters],
  );
  const {
    data: candidatePage,
    error: candidatesSwrError,
    isLoading: candidatesLoading,
    isValidating: candidatesValidating,
  } = useApiSWR<PagedCandidates>(candidatesKey);
  const { data: defaultLearnersCountPage } = useApiSWR<PagedCandidates>(defaultLearnersCountKey);
  const { data: completedLearnersCountPage } = useApiSWR<PagedCandidates>(completedLearnersCountKey);
  const { data: readyToSendCountPage } = useApiSWR<PagedCandidates>(readyToSendCountKey);
  // Every visible learner whose NSDC_SIDH ID another record also has, whatever the other filters say.
  const { data: sharedSidhIdCountPage } = useApiSWR<PagedCandidates>(
    swrKey("/api/v1/candidates", { duplicateSidhId: "only", completedCourse: "include", page: 1, pageSize: 1 }),
  );
  const sharedSidhIdTotal = sharedSidhIdCountPage?.total ?? 0;
  const showingSharedSidhIds = candidateFilters.duplicateSidhId === "only";
  const { data: needsAttentionCountPage } = useApiSWR<PagedCandidates>(needsAttentionCountKey);
  const {
    data: syncJobsPage,
    error: syncJobsSwrError,
    isLoading: syncJobsLoading,
    isValidating: syncJobsValidating,
    mutate: mutateSyncJobs,
  } = useApiSWR<PagedSyncJobs>(syncJobsKey);
  const candidates = candidatePage?.items ?? [];
  const candidatePagination = {
    page: candidatePage?.page ?? candidateFilters.page,
    pageSize: candidatePage?.pageSize ?? candidateFilters.pageSize,
    total: candidatePage?.total ?? 0,
  };
  const defaultLearnerTotal = showingCompletedCourse
    ? (defaultLearnersCountPage?.total ?? null)
    : candidatePagination.total;
  const completedLearnerTotal = showingCompletedCourse
    ? candidatePagination.total
    : (completedLearnersCountPage?.total ?? null);
  const syncJobs = syncJobsPage?.items ?? [];
  const syncPagination = {
    page: syncJobsPage?.page ?? syncFilters.page,
    pageSize: syncJobsPage?.pageSize ?? syncFilters.pageSize,
    total: syncJobsPage?.total ?? 0,
  };
  const loadState = {
    isInitialLoading: (candidatesLoading || syncJobsLoading) && !candidatePage && !syncJobsPage,
    isRefreshing: (candidatesValidating || syncJobsValidating) && Boolean(candidatePage || syncJobsPage),
  };
  const [isLoadingSyncDetail, setIsLoadingSyncDetail] = useState(false);
  const [isUploadingImport, setIsUploadingImport] = useState(false);
  const [isCreatingCandidate, setIsCreatingCandidate] = useState(false);
  const [isCommittingImport, setIsCommittingImport] = useState(false);
  const [isProcessingSyncJobs, setIsProcessingSyncJobs] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [showSyncDetailModal, setShowSyncDetailModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [detailCandidate, setDetailCandidate] = useState<CandidateRecord | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isQueueingSelected, setIsQueueingSelected] = useState(false);
  const [isExportingCandidates, setIsExportingCandidates] = useState(false);
  const [isLinkingCandidate, setIsLinkingCandidate] = useState(false);
  const [linkForm, setLinkForm] = useState(emptyLinkForm);
  const [linkMode, setLinkMode] = useState<"single" | "bulk">("single");
  const [linkError, setLinkError] = useState<string | null>(null);
  const {
    courses: portalCourses,
    learnerPrograms,
    programs: portalPrograms,
    sectors: portalSectors,
    trainingCenters: portalCenters,
  } = usePortalOptions();
  const centers = useMemo(
    () => portalCenters.map((center) => ({ centerId: center.centerId, centerName: center.centerName })),
    [portalCenters],
  );
  const courses = useMemo(
    () =>
      portalCourses.map((course) => ({
        courseId: course.courseId,
        courseName: course.courseName,
        sectorId: course.sectorId ?? "",
      })),
    [portalCourses],
  );
  const sectors = useMemo(
    () => portalSectors.map((sector) => ({ name: sector.name, sectorId: sector.sectorId })),
    [portalSectors],
  );
  const programs = useMemo(
    () => portalPrograms.map((program) => ({ name: program.name, programId: program.programId })),
    [portalPrograms],
  );
  const sortedCourses = useMemo(() => getSortedCourseOptions(courses), [courses]);
  const sortedSectors = useMemo(
    () => [...sectors].sort((left, right) => left.name.localeCompare(right.name)),
    [sectors],
  );
  const sectorIdByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const sector of sectors) {
      map.set(sector.name, sector.sectorId);
    }
    return map;
  }, [sectors]);
  const filterCourseOptions = useMemo(() => {
    if (!candidateFilters.referenceSectorName) {
      return sortedCourses;
    }
    const sectorId = sectorIdByName.get(candidateFilters.referenceSectorName);
    if (!sectorId) {
      return sortedCourses;
    }
    return sortedCourses.filter((course) => course.sectorId === sectorId);
  }, [candidateFilters.referenceSectorName, sectorIdByName, sortedCourses]);
  const duplicateCourseNames = useMemo(() => getDuplicateCourseNames(courses), [courses]);
  const filterDistrictOptions = useMemo(
    () => listCandidateDistrictsForState(candidateFilters.state),
    [candidateFilters.state],
  );
  const candidateDistrictOptions = useMemo(
    () => listCandidateDistrictsForState(individualCandidateForm.state),
    [individualCandidateForm.state],
  );
  const activeCandidateFilterCount = useMemo(() => countActiveCandidateFilters(candidateFilters), [candidateFilters]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const content = portalContent[portal];
  const selectableCandidateIds = candidates
    .filter((candidate) => getLearnerActionState(candidate).canSelect)
    .map((candidate) => candidate.candidateId);
  const queueableOnPageCount = selectableCandidateIds.length;
  const activeSelectedCandidateIds = selectedCandidateIds.filter((candidateId) => selectableCandidateIds.includes(candidateId));
  const allVisibleSelected = selectableCandidateIds.length > 0 && selectableCandidateIds.every((candidateId) => activeSelectedCandidateIds.includes(candidateId));
  // Whole-queue totals from the server; the page of jobs on screen is only a fallback.
  const countJobs = (...statuses: string[]) =>
    syncJobsPage?.statusCounts
      ? statuses.reduce((sum, status) => sum + (syncJobsPage.statusCounts?.[status] ?? 0), 0)
      : syncJobs.filter((job) => statuses.includes(job.status)).length;
  const queuedJobs = countJobs("queued", "processing");
  const flaggedJobs = countJobs("failed", "manual_review", "dead_letter");
  const totalJobs = syncJobsPage?.statusCounts
    ? Object.values(syncJobsPage.statusCounts).reduce((sum, count) => sum + count, 0)
    : syncPagination.total;
  const isImportReady = Boolean(importForm.file);
  const isIndividualCandidateReady = Boolean(
    individualCandidateForm.centerId &&
      individualCandidateForm.program &&
      individualCandidateForm.namePrefix &&
      individualCandidateForm.firstName &&
      individualCandidateForm.gender &&
      individualCandidateForm.dob &&
      individualCandidateForm.phone &&
      (individualCandidateForm.fatherName || individualCandidateForm.guardianName),
  );
  const tabCounts: Record<CandidateWorkspaceTab, number | string> = {
    all_candidates: candidatePagination.total,
    bulk_upload: currentImportJob?.totalRows ?? 0,
    // Finished registrations stay in the list as history; only those still waiting are a queue.
    skill_india_queue: queuedJobs,
  };

  const readyToSendTotal = showingReadyToSend ? candidatePagination.total : (readyToSendCountPage?.total ?? null);
  const needsAttentionTotal = showingNeedsAttention
    ? candidatePagination.total
    : (needsAttentionCountPage?.total ?? null);

  useEffect(() => {
    clearLinkedFilterQuery();
  }, []);

  function applySyncFilter(status: string) {
    setActiveTab("all_candidates");
    setCandidateFilters((current) => ({
      ...current,
      completedCourse: DEFAULT_COMPLETED_COURSE_LIST_MODE,
      page: 1,
      syncStatus: status,
    }));
  }

  function clearLearnerFilters() {
    setActiveTab("all_candidates");
    setSearchDraft("");
    setCandidateFilters({ ...initialCandidateFilters });
  }

  function showCompletedCourseLearners() {
    setActiveTab("all_candidates");
    setSelectedCandidateIds([]);
    setCandidateFilters((current) => ({
      ...current,
      completedCourse: current.completedCourse === "only" ? DEFAULT_COMPLETED_COURSE_LIST_MODE : "only",
      page: 1,
    }));
  }

  function updateCandidateFilters(patch: Partial<CandidateFilters>) {
    setCandidateFilters((current) => {
      const next = { ...current, page: 1, ...patch };
      if (next.registeredFrom && next.registeredTo && next.registeredFrom > next.registeredTo) {
        toast.error("Registered from date must be on or before registered to date");
        return current;
      }
      return next;
    });
  }

  function switchTab(tab: CandidateWorkspaceTab) {
    setActiveTab(tab);
  }

  useEffect(() => {
    if (errorMessage) {
      toast.error(errorMessage);
    }
  }, [errorMessage]);

  useEffect(() => {
    if (successMessage) {
      toast.success(successMessage);
    }
  }, [successMessage]);

  async function loadImportRows(
    jobId: string,
    page = importPagination.page,
    pageSize = importPagination.pageSize,
    status = importRowStatusFilter,
    referenceFilters = importReferenceFilters,
  ) {
    setIsLoadingImportRows(true);

    try {
      const rowData = await fetchImportRows(jobId, page, pageSize, status, referenceFilters);
      setImportRows(rowData.items);
      setImportPagination({ page: rowData.page, pageSize: rowData.pageSize, total: rowData.total });
      if (rowData.filterOptions) {
        setImportFilterOptions(rowData.filterOptions);
      }
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to load import rows");
    } finally {
      setIsLoadingImportRows(false);
    }
  }

  function openImportRowModal(row: ImportRowRecord) {
    setSelectedImportRow(row);
    setShowImportRowModal(true);
  }

  async function loadSyncJobDetails(syncJobId: string) {
    setIsLoadingSyncDetail(true);

    try {
      const syncJob = await apiFetch<SyncJobRecord>(`/api/v1/sync/jobs/${syncJobId}`);
      setSelectedSyncJobId(syncJobId);
      setSelectedSyncJob(syncJob);
      setShowSyncDetailModal(true);
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to load sync job details");
    } finally {
      setIsLoadingSyncDetail(false);
    }
  }

  async function refreshVisibleData() {
    try {
      await Promise.all([revalidatePrefix("/api/v1/candidates"), mutateSyncJobs(), revalidateKeys("/api/v1/dashboard/summary")]);

      if (currentImportJob) {
        await loadImportRows(
          currentImportJob.importJobId,
          importPagination.page,
          importPagination.pageSize,
          importRowStatusFilter,
          importReferenceFilters,
        );
      }

      if (selectedSyncJobId) {
        const syncJob = await apiFetch<SyncJobRecord>(`/api/v1/sync/jobs/${selectedSyncJobId}`);
        setSelectedSyncJob(syncJob);
      }
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to refresh candidate operations data");
    }
  }

  useEffect(() => {
    const swrError = candidatesSwrError ?? syncJobsSwrError;
    if (!swrError) {
      return;
    }

    setErrorMessage(swrError instanceof ClientApiError ? swrError.message : "Unable to refresh candidate operations data");
  }, [candidatesSwrError, syncJobsSwrError]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setCandidateFilters((current) => {
        if (current.search === searchDraft) {
          return current;
        }

        return { ...current, page: 1, search: searchDraft };
      });
    }, 300);

    return () => window.clearTimeout(timeoutId);
  }, [searchDraft]);

  useEffect(() => {
    let isMounted = true;

    async function refreshImportRows() {
      if (!currentImportJob) {
        return;
      }

      setIsLoadingImportRows(true);

      try {
        const rowData = await fetchImportRows(
          currentImportJob.importJobId,
          importPagination.page,
          importPagination.pageSize,
          importRowStatusFilter,
          importReferenceFilters,
        );

        if (!isMounted) {
          return;
        }

        setImportRows(rowData.items);
        setImportPagination({ page: rowData.page, pageSize: rowData.pageSize, total: rowData.total });
        if (rowData.filterOptions) {
          setImportFilterOptions(rowData.filterOptions);
        }
      } catch (error) {
        if (isMounted) {
          setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to load import row review");
        }
      } finally {
        if (isMounted) {
          setIsLoadingImportRows(false);
        }
      }
    }

    void refreshImportRows();

    return () => {
      isMounted = false;
    };
  }, [currentImportJob, importPagination.page, importPagination.pageSize, importRowStatusFilter, importReferenceFilters]);

  async function handleImportUpload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsUploadingImport(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      if (!importForm.file) {
        throw createApiError("Choose an Excel workbook before staging the import");
      }

      const importJob = await uploadCandidateImport(importForm);
      setCurrentImportJob(importJob);
      setImportPagination((current) => ({ ...current, page: 1 }));
      setImportRowStatusFilter("");
      setImportReferenceFilters(initialImportReferenceFilters);
      setImportFilterOptions({ coursesBySector: {}, sectorNames: [] });
      setSuccessMessage("File checked successfully");
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to stage candidate import");
    } finally {
      setIsUploadingImport(false);
    }
  }

  function closeLearnerFormModal() {
    setShowCreateModal(false);
    setEditingCandidateId(null);
    setIndividualCandidateForm(emptyIndividualCandidateForm);
  }

  function openEditLearner(candidate: CandidateRecord) {
    setIndividualCandidateForm(candidateToIndividualForm(candidate));
    setEditingCandidateId(candidate.candidateId);
    setShowCreateModal(true);
    setShowDetailModal(false);
    setDetailCandidate(null);
  }

  async function handleSaveLearner(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsCreatingCandidate(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      if (editingCandidateId) {
        await apiFetch<CandidateRecord>(`/api/v1/candidates/${editingCandidateId}`, {
          method: "PATCH",
          body: JSON.stringify(
            buildIndividualCandidateUpdatePayload(
              individualCandidateForm,
              centers,
              sortedCourses,
            ),
          ),
        });
        setSuccessMessage("Learner updated successfully");
      } else {
        await apiFetch<CandidateRecord>("/api/v1/candidates", {
          method: "POST",
          body: JSON.stringify(
            buildIndividualCandidatePayload(individualCandidateForm, centers, sortedCourses),
          ),
        });
        setSuccessMessage("Learner registered successfully");
      }

      closeLearnerFormModal();
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(
        error instanceof ClientApiError ? error.message : editingCandidateId ? "Unable to update learner" : "Unable to save candidate",
      );
    } finally {
      setIsCreatingCandidate(false);
    }
  }

  async function handleDeleteLearner(candidate: CandidateRecord) {
    const fullName = candidate.personalDetails.fullName;
    if (!window.confirm(`Delete ${fullName}? This cannot be undone.`)) {
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await apiFetch(`/api/v1/candidates/${candidate.candidateId}`, { method: "DELETE" });
      if (detailCandidate?.candidateId === candidate.candidateId) {
        setShowDetailModal(false);
        setDetailCandidate(null);
      }
      setSuccessMessage(`${fullName} deleted`);
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to delete learner");
    }
  }

  async function handleDownloadImportTemplate() {
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await downloadCandidateImportTemplate();

      setSuccessMessage("Sample upload sheet downloaded successfully");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Unable to download sample import workbook");
    }
  }

  async function handleExportCandidates() {
    setIsExportingCandidates(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await downloadCandidateExport(candidateFilters);
      setSuccessMessage(
        activeCandidateFilterCount > 0
          ? `Exported ${candidatePagination.total.toLocaleString()} filtered learner${candidatePagination.total === 1 ? "" : "s"} to Excel`
          : `Exported ${candidatePagination.total.toLocaleString()} learner${candidatePagination.total === 1 ? "" : "s"} to Excel`,
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Unable to export learners");
    } finally {
      setIsExportingCandidates(false);
    }
  }

  async function handleCommitImport() {
    if (!currentImportJob) {
      return;
    }

    setIsCommittingImport(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const hasReferenceFilter = Boolean(importReferenceFilters.sectorName || importReferenceFilters.courseName);
      const committedJob = await apiFetch<ImportJobRecord>(`/api/v1/candidates/imports/${currentImportJob.importJobId}/commit`, {
        method: "POST",
        body: JSON.stringify({
          sectorName: importReferenceFilters.sectorName || undefined,
          courseName: importReferenceFilters.courseName || undefined,
        }),
      });
      setCurrentImportJob(committedJob);
      const savedNow = committedJob.committedRows - currentImportJob.committedRows;
      const notSavedNow = committedJob.skippedRows - currentImportJob.skippedRows;
      setSuccessMessage(
        [
          `${savedNow} learner${savedNow === 1 ? "" : "s"} saved.`,
          notSavedNow > 0 ? `${notSavedNow} could not be saved; the list below shows who and why.` : "",
          committedJob.status === "committed"
            ? "Go to All learners to send them to the NSDC_SIDH portal."
            : hasReferenceFilter
              ? `${committedJob.validRows} rows of other sectors or courses are still ready to save.`
              : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      await refreshVisibleData();
      // The list loads itself again when any of these change.
      setImportPagination((current) => ({ ...current, page: 1 }));
      if (notSavedNow > 0) {
        setImportRowStatusFilter("skipped");
      }
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to commit candidate import");
      // Part of it may have been saved before it stopped.
      const job = await apiFetch<ImportJobRecord>(`/api/v1/candidates/imports/${currentImportJob.importJobId}`).catch(() => null);
      if (job) {
        setCurrentImportJob(job);
      }
    } finally {
      setIsCommittingImport(false);
    }
  }

  async function loadLearnerDetail(candidateId: string) {
    setIsLoadingDetail(true);
    setShowDetailModal(true);
    setDetailCandidate(null);

    try {
      const candidate = await apiFetch<CandidateRecord>(`/api/v1/candidates/${candidateId}`);
      setDetailCandidate(candidate);
    } catch (error) {
      setShowDetailModal(false);
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to load learner details");
    } finally {
      setIsLoadingDetail(false);
    }
  }

  function openLinkModal(candidate?: CandidateRecord) {
    setLinkMode("single");
    setLinkError(null);
    setLinkForm({
      centerId: centers.find((center) => center.centerId === candidate?.centerId)?.centerId ?? "",
      dateOfBirth: candidate?.personalDetails.dateOfBirth?.slice(0, 10) ?? "",
      fullName: candidate?.personalDetails.fullName ?? "",
      mobileNumber: candidate?.contactDetails.mobileNumber ?? "",
      programId: toCandidateProgram(candidate?.programId) ?? "",
      sidhCandidateId: candidate?.sidhCandidateId ?? "",
    });
    setShowLinkModal(true);
  }

  async function handleLinkExistingCandidate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLinkingCandidate(true);
    setErrorMessage(null);
    setLinkError(null);
    setSuccessMessage(null);

    try {
      await apiFetch("/api/v1/candidates/link-existing-sidh", {
        method: "POST",
        body: JSON.stringify(linkForm),
      });
      setShowLinkModal(false);
      setLinkForm(emptyLinkForm);
      setSuccessMessage("Learner linked to existing NSDC_SIDH ID");
      await refreshVisibleData();
    } catch (error) {
      setLinkError(error instanceof ClientApiError ? error.message : "Unable to link existing NSDC_SIDH ID");
    } finally {
      setIsLinkingCandidate(false);
    }
  }

  async function handleQueueSync(candidateId: string) {
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await apiFetch<SyncJobRecord>(`/api/v1/candidates/${candidateId}/sync`, {
        method: "POST",
      });
      setSuccessMessage("Learner added to the NSDC_SIDH queue. Open Sync queue and run sync to submit.");
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to add candidate to the Skill India queue");
    }
  }

  async function handleQueueSelectedCandidates() {
    if (activeSelectedCandidateIds.length === 0) {
      return;
    }

    setIsQueueingSelected(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const result = await queueCandidateSyncBulk(activeSelectedCandidateIds);
      setSelectedCandidateIds([]);
      setSuccessMessage(
        result.queuedCount === 0
          ? "No selected learners were added to the queue — they may already be queued or registered"
          : `${result.queuedCount} learner${result.queuedCount === 1 ? "" : "s"} added to the NSDC_SIDH queue. Open Sync queue and run sync to submit.`,
      );
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to queue selected learners");
    } finally {
      setIsQueueingSelected(false);
    }
  }

  async function handleQueueAllReadyOnPage() {
    if (selectableCandidateIds.length === 0) {
      return;
    }

    setSelectedCandidateIds(selectableCandidateIds);
    setIsQueueingSelected(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const result = await queueCandidateSyncBulk(selectableCandidateIds);
      setSelectedCandidateIds([]);
      setSuccessMessage(
        result.queuedCount === 0
          ? "No learners on this page were added to the queue"
          : `${result.queuedCount} learner${result.queuedCount === 1 ? "" : "s"} on this page added to the queue. Open Sync queue and run sync.`,
      );
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to queue learners on this page");
    } finally {
      setIsQueueingSelected(false);
    }
  }

  async function handleRetrySyncJob(syncJobId: string) {
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await apiFetch<SyncJobRecord>(`/api/v1/sync/jobs/${syncJobId}/retry`, {
        method: "POST",
      });
      setSuccessMessage("Candidate returned to the Skill India queue");
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to retry sync job");
    }
  }

  async function handleProcessQueuedSyncJobs() {
    setIsProcessingSyncJobs(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const result = await apiFetch<ProcessSyncJobsResult>("/api/v1/sync/jobs/process", {
        body: JSON.stringify({ limit: Number(processLimit) || 5 }),
        method: "POST",
      });

      setSuccessMessage(
        result.processedCount === 0
          ? "No queued candidates were ready to submit"
          : `Submitted ${result.processedCount} queued candidate${result.processedCount === 1 ? "" : "s"}: ${result.succeededCount} completed, ${result.retryScheduledCount} waiting to retry, ${result.manualReviewCount} need review, ${result.deadLetterCount} failed`,
      );
      await refreshVisibleData();
    } catch (error) {
      setErrorMessage(error instanceof ClientApiError ? error.message : "Unable to submit queued candidates");
    } finally {
      setIsProcessingSyncJobs(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col gap-5 bg-slate-100 px-4 py-4 md:gap-6 md:px-8 md:py-8">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-sky-600">Operations</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">{content.heading}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{content.description}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loadState.isRefreshing}
            onClick={() => startTransition(() => void refreshVisibleData())}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700 disabled:opacity-60"
          >
            <IconRefresh className={cn("h-4 w-4", loadState.isRefreshing && "animate-spin")} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => openLinkModal()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700"
          >
            <IconLink className="h-4 w-4" />
            Link NSDC_SIDH ID
          </button>
          <button
            type="button"
            onClick={() => switchTab("bulk_upload")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700"
          >
            <IconFileSpreadsheet className="h-4 w-4" />
            Bulk import
          </button>
          <button
            type="button"
            onClick={() => {
              setIndividualCandidateForm({
                ...emptyIndividualCandidateForm,
                centerId: centers.length === 1 ? (centers[0]?.centerId ?? "") : "",
              });
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white transition hover:bg-slate-800"
          >
            <IconUserPlus className="h-4 w-4" />
            Register learner
          </button>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          active={activeTab === "all_candidates" && !candidateFilters.syncStatus && !candidateFilters.search && !showingCompletedCourse}
          icon={<IconUsers className="h-5 w-5" />}
          label={candidateFilters.completedCourse === "include" ? "All learners" : "Yet to complete a course"}
          value={loadState.isInitialLoading ? null : defaultLearnerTotal}
          onClick={clearLearnerFilters}
        />
        <StatCard
          active={activeTab === "all_candidates" && showingReadyToSend}
          icon={<IconCircleCheck className="h-5 w-5" />}
          label="Ready to send"
          value={loadState.isInitialLoading ? null : readyToSendTotal}
          onClick={() => applySyncFilter("ready_to_send")}
        />
        <StatCard
          active={activeTab === "all_candidates" && showingNeedsAttention}
          icon={<IconRotateClockwise className="h-5 w-5" />}
          label="Needs attention"
          value={loadState.isInitialLoading ? null : needsAttentionTotal}
          onClick={() => applySyncFilter("needs_attention")}
        />
        <StatCard
          active={activeTab === "all_candidates" && showingCompletedCourse}
          icon={<IconCertificate className="h-5 w-5" />}
          label="Already completed a course"
          value={loadState.isInitialLoading ? null : completedLearnerTotal}
          onClick={showCompletedCourseLearners}
        />
        <StatCard
          active={activeTab === "skill_india_queue"}
          icon={<IconSend className="h-5 w-5" />}
          label="Waiting in sync queue"
          value={loadState.isInitialLoading ? null : queuedJobs}
          onClick={() => switchTab("skill_india_queue")}
        />
      </div>

      {/* Main panel */}
      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-100 px-4 pt-2 sm:px-5">
          {candidateWorkspaceTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => switchTab(tab.id)}
              className={cn(
                "inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-semibold transition sm:px-4",
                activeTab === tab.id
                  ? "border-sky-600 text-sky-700"
                  : "border-transparent text-slate-400 hover:text-slate-600",
              )}
            >
              {tab.icon}
              {tab.label}
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[10px] font-bold",
                  activeTab === tab.id ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-500",
                )}
              >
                {tabCounts[tab.id]}
              </span>
            </button>
          ))}
        </div>

        <div className={cn("p-4 sm:p-5 md:p-6 transition-opacity", loadState.isRefreshing && "opacity-70")}>
          {activeTab === "all_candidates" ? (
            <div className="space-y-4">
              {candidateFilters.completedCourse === "include" ? (
                <div className="flex flex-col gap-2 rounded-2xl border border-sky-200 bg-sky-50/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-sky-900">
                    Showing every learner, including those who already completed a course, to match the dashboard count.
                  </p>
                  <button
                    type="button"
                    onClick={() => updateCandidateFilters({ completedCourse: DEFAULT_COMPLETED_COURSE_LIST_MODE })}
                    className="shrink-0 text-xs font-medium text-sky-700 hover:underline"
                  >
                    Hide completed learners
                  </button>
                </div>
              ) : null}
              {showingCompletedCourse ? (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3">
                  <p className="text-sm font-semibold text-amber-950">Already completed a course</p>
                  <p className="mt-1 text-xs text-amber-800">
                    These learners already finished a course. They stay hidden from the main list unless you open this section.
                  </p>
                </div>
              ) : null}
              {sharedSidhIdTotal > 0 || showingSharedSidhIds ? (
                <div
                  role="alert"
                  className="flex flex-col gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="text-sm text-rose-900">
                    <p className="font-semibold">
                      {sharedSidhIdTotal.toLocaleString()} learner records share an NSDC_SIDH ID with another record
                    </p>
                    <p className="mt-0.5 text-xs text-slate-700">
                      NSDC_SIDH sees each shared ID as one person, so a batch holding two of them is rejected. Each row below names the
                      other record. Keep only one of each pair in any batch; if they really are two different people, ask the NSDC_SIDH
                      helpdesk to give the second person their own ID.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      showingSharedSidhIds
                        ? updateCandidateFilters({ duplicateSidhId: "", completedCourse: DEFAULT_COMPLETED_COURSE_LIST_MODE })
                        : setCandidateFilters({ ...initialCandidateFilters, duplicateSidhId: "only", completedCourse: "include" })
                    }
                    className="shrink-0 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                  >
                    {showingSharedSidhIds ? "Show all learners" : "Show them"}
                  </button>
                </div>
              ) : null}
              <WorkflowBanner onGoToSync={() => switchTab("skill_india_queue")} />

              {/* Sticky bulk action bar */}
              <div className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        disabled={queueableOnPageCount === 0}
                        onChange={(event) => {
                          setSelectedCandidateIds(event.target.checked ? selectableCandidateIds : []);
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-400 disabled:opacity-40"
                      />
                      Select all ready on this page
                      <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-sky-700">
                        {queueableOnPageCount}
                      </span>
                    </label>
                    {activeSelectedCandidateIds.length > 0 ? (
                      <span className="text-sm text-slate-600">
                        {activeSelectedCandidateIds.length} selected
                        <button
                          type="button"
                          onClick={() => setSelectedCandidateIds([])}
                          className="ml-2 text-xs font-medium text-sky-700 underline-offset-2 hover:underline"
                        >
                          Clear
                        </button>
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500">
                        {queueableOnPageCount === 0
                          ? "No learners on this page can be sent yet"
                          : "Tick learners below, or use the row actions"}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <LearnerActionButton
                      disabled={activeSelectedCandidateIds.length === 0 || isQueueingSelected}
                      icon={isQueueingSelected ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconSend className="h-3.5 w-3.5" />}
                      label={
                        activeSelectedCandidateIds.length > 0
                          ? `Add ${activeSelectedCandidateIds.length} to queue`
                          : "Add selected to queue"
                      }
                      onClick={() => void handleQueueSelectedCandidates()}
                      tone="primary"
                    />
                    {queueableOnPageCount > 0 ? (
                      <LearnerActionButton
                        disabled={isQueueingSelected}
                        icon={<IconListCheck className="h-3.5 w-3.5" />}
                        label={`Queue all ${queueableOnPageCount} ready`}
                        onClick={() => void handleQueueAllReadyOnPage()}
                      />
                    ) : null}
                    <LearnerActionButton
                      icon={<IconArrowRight className="h-3.5 w-3.5" />}
                      label="Open sync queue"
                      onClick={() => switchTab("skill_india_queue")}
                    />
                  </div>
                </div>
              </div>

              {/* Search & filters */}
              <div className="space-y-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="relative flex-1 lg:max-w-sm">
                    <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      value={searchDraft}
                      onChange={(event) => setSearchDraft(event.target.value)}
                      className={cn(inputClassName, "pl-9")}
                      placeholder="Search name, mobile, email, or ID…"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedCandidateFilters((current) => !current)}
                      className={cn(
                        "inline-flex h-10 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition",
                        showAdvancedCandidateFilters || activeCandidateFilterCount > 0
                          ? "border-sky-200 bg-sky-50 text-sky-700"
                          : "border-slate-200 bg-white text-slate-700 hover:border-sky-200 hover:text-sky-700",
                      )}
                    >
                      <IconFilter className="h-4 w-4" />
                      Advanced filters
                      {activeCandidateFilterCount > 0 ? (
                        <span className="rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                          {activeCandidateFilterCount}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      disabled={isExportingCandidates || candidatePagination.total === 0}
                      onClick={() => void handleExportCandidates()}
                      className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-sky-200 hover:text-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isExportingCandidates ? (
                        <IconLoader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <IconDownload className="h-4 w-4" />
                      )}
                      Export Excel
                      {candidatePagination.total > 0 ? (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                          {candidatePagination.total.toLocaleString()}
                        </span>
                      ) : null}
                    </button>
                    {activeCandidateFilterCount > 0 || !isDefaultCourseMode ? (
                      <button
                        type="button"
                        onClick={clearLearnerFilters}
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 hover:bg-slate-50"
                      >
                        <IconX className="h-4 w-4" />
                        Clear all
                      </button>
                    ) : null}
                  </div>
                </div>

                {showAdvancedCandidateFilters ? (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                      <FormField label="State">
                        <select
                          value={candidateFilters.state}
                          onChange={(event) => {
                            const nextState = event.target.value;
                            setCandidateFilters((current) => {
                              const nextDistricts = listCandidateDistrictsForState(nextState);
                              return {
                                ...current,
                                page: 1,
                                state: nextState,
                                district: nextDistricts.includes(current.district) ? current.district : "",
                              };
                            });
                          }}
                          className={inputClassName}
                        >
                          <option value="">All states</option>
                          {CANDIDATE_STATE_OPTIONS.map((state) => (
                            <option key={state} value={state}>
                              {state}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="District">
                        <select
                          value={candidateFilters.district}
                          onChange={(event) => updateCandidateFilters({ district: event.target.value })}
                          className={inputClassName}
                          disabled={!candidateFilters.state}
                        >
                          <option value="">
                            {candidateFilters.state ? "All districts" : "Select state first"}
                          </option>
                          {filterDistrictOptions.map((district) => (
                            <option key={district} value={district}>
                              {district}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Training center">
                        <select
                          value={candidateFilters.centerId}
                          onChange={(event) => updateCandidateFilters({ centerId: event.target.value })}
                          className={inputClassName}
                        >
                          <option value="">All training centers</option>
                          {centers.map((center) => (
                            <option key={center.centerId} value={center.centerId}>
                              {center.centerName}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Sector (reference)">
                        <select
                          value={candidateFilters.referenceSectorName}
                          onChange={(event) =>
                            updateCandidateFilters({
                              referenceSectorName: event.target.value,
                              referenceCourseId: "",
                            })
                          }
                          className={inputClassName}
                        >
                          <option value="">All sectors</option>
                          {sortedSectors.map((sector) => (
                            <option key={sector.sectorId} value={sector.name}>
                              {sector.name}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Course (reference)">
                        <select
                          value={candidateFilters.referenceCourseId}
                          onChange={(event) => updateCandidateFilters({ referenceCourseId: event.target.value })}
                          className={inputClassName}
                        >
                          <option value="">
                            {candidateFilters.referenceSectorName ? "All courses in sector" : "All courses"}
                          </option>
                          {filterCourseOptions.map((course) => (
                            <option key={course.courseId} value={course.courseId}>
                              {formatCourseOptionLabel(course, duplicateCourseNames)}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Gender">
                        <select
                          value={candidateFilters.gender}
                          onChange={(event) => updateCandidateFilters({ gender: event.target.value })}
                          className={inputClassName}
                        >
                          <option value="">All genders</option>
                          {CANDIDATE_GENDER_OPTIONS.map((gender) => (
                            <option key={gender} value={gender}>
                              {gender}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Registration type">
                        <select
                          value={candidateFilters.registrationMode}
                          onChange={(event) => updateCandidateFilters({ registrationMode: event.target.value })}
                          className={inputClassName}
                        >
                          <option value="">All registration types</option>
                          <option value="internal_registration">Registered here</option>
                          <option value="existing_sidh_link">Linked from Skill India</option>
                        </select>
                      </FormField>

                      <FormField label="Program">
                        <select
                          value={candidateFilters.programId}
                          onChange={(event) => updateCandidateFilters({ programId: event.target.value })}
                          className={inputClassName}
                        >
                          <option value="">All programs</option>
                          <optgroup label="Learner programs">
                            {learnerPrograms.map((program) => (
                              <option key={program} value={program}>
                                {program}
                              </option>
                            ))}
                          </optgroup>
                          {programs.length > 0 ? (
                            <optgroup label="Linked SIDH programs">
                              {programs.map((program) => (
                                <option key={program.programId} value={program.programId}>
                                  {program.name}
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                        </select>
                      </FormField>

                      <FormField label="Sync status">
                        <select
                          value={candidateFilters.syncStatus}
                          onChange={(event) => updateCandidateFilters({ syncStatus: event.target.value })}
                          className={inputClassName}
                        >
                          <option value="">All sync statuses</option>
                          <optgroup label="Groups">
                            {CANDIDATE_SYNC_GROUP_FILTERS.map((group) => (
                              <option key={group} value={group}>
                                {CANDIDATE_SYNC_GROUP_LABELS[group]}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Single status">
                            {candidateSyncStatusOptions.map((status) => (
                              <option key={status} value={status}>
                                {formatStatusLabel(status)}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </FormField>

                      <FormField label="Training status">
                        <select
                          value={candidateFilters.trainingStatus}
                          onChange={(event) =>
                            updateCandidateFilters({
                              trainingStatus: event.target.value,
                              // Choosing a training status shows every learner with it, even those
                              // who already completed a course; clearing it restores the default list.
                              completedCourse: event.target.value ? "include" : DEFAULT_COMPLETED_COURSE_LIST_MODE,
                            })
                          }
                          className={inputClassName}
                        >
                          <option value="">All training statuses</option>
                          {CANDIDATE_TRAINING_STATUS_FILTERS.map((status) => (
                            <option key={status} value={status}>
                              {CANDIDATE_TRAINING_STATUS_LABELS[status]}
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="NSDC_SIDH ID">
                        <select
                          value={candidateFilters.duplicateSidhId}
                          onChange={(event) =>
                            updateCandidateFilters({
                              duplicateSidhId: event.target.value,
                              // Shared IDs can be on any learner, including those who finished a course.
                              completedCourse: event.target.value ? "include" : DEFAULT_COMPLETED_COURSE_LIST_MODE,
                            })
                          }
                          className={inputClassName}
                        >
                          <option value="">Any NSDC_SIDH ID</option>
                          <option value="only">Same ID as another learner</option>
                        </select>
                      </FormField>

                      <FormField label="Registered from">
                        <input
                          type="date"
                          value={candidateFilters.registeredFrom}
                          onChange={(event) => updateCandidateFilters({ registeredFrom: event.target.value })}
                          className={inputClassName}
                        />
                      </FormField>

                      <FormField label="Registered to">
                        <input
                          type="date"
                          value={candidateFilters.registeredTo}
                          min={candidateFilters.registeredFrom || undefined}
                          onChange={(event) => updateCandidateFilters({ registeredTo: event.target.value })}
                          className={inputClassName}
                        />
                      </FormField>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {[
                        { label: "All", value: "" },
                        { label: "Ready to send", value: "ready_to_send" },
                        { label: "In queue", value: "queued" },
                        { label: "Registered", value: "synced" },
                        { label: "Needs attention", value: "needs_attention" },
                      ].map((pill) => (
                        <button
                          key={pill.value || "all"}
                          type="button"
                          onClick={() =>
                            setCandidateFilters((current) => ({ ...current, page: 1, syncStatus: pill.value }))
                          }
                          className={cn(
                            "rounded-full px-3 py-1 text-xs font-medium transition",
                            candidateFilters.syncStatus === pill.value
                              ? "bg-sky-100 text-sky-700"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                          )}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

              {loadState.isInitialLoading ? (
                <div className="flex items-center justify-center py-16 text-slate-400">
                  <IconLoader2 className="h-6 w-6 animate-spin" />
                </div>
              ) : candidates.length === 0 ? (
                <EmptyState
                  message={
                    showingCompletedCourse
                      ? "No learners who already completed a course match these filters."
                      : "No learners match your filters. Register one, import from Excel, or link an existing NSDC_SIDH ID."
                  }
                />
              ) : (
                <>
                  <PaginationControls
                    page={candidatePagination.page}
                    pageSize={candidatePagination.pageSize}
                    total={candidatePagination.total}
                    onPageChange={(page) => setCandidateFilters((current) => ({ ...current, page }))}
                  />
                  <div className="hidden overflow-x-auto rounded-2xl border border-slate-200 md:block">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50/80 text-left text-[10px] font-bold uppercase tracking-widest text-slate-500">
                          <th className="w-10 px-4 py-3">Select</th>
                          <th className="px-4 py-3">Learner</th>
                          <th className="px-4 py-3">Mobile</th>
                          <th className="px-4 py-3">Registered on</th>
                          <th className="px-4 py-3">NSDC_SIDH ID</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3">Next step</th>
                          <th className="px-4 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {candidates.map((candidate) => {
                          const actionState = getLearnerActionState(candidate);
                          const isSelected = activeSelectedCandidateIds.includes(candidate.candidateId);

                          return (
                            <tr
                              key={candidate.candidateId}
                              className={cn(
                                "cursor-pointer transition-colors hover:bg-slate-50/80",
                                isSelected && "bg-sky-50/50",
                              )}
                              onClick={() => void loadLearnerDetail(candidate.candidateId)}
                            >
                              <td className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={!actionState.canSelect}
                                  title={actionState.disableReason ?? "Select to add to NSDC_SIDH queue"}
                                  onChange={(event) => {
                                    setSelectedCandidateIds((current) =>
                                      event.target.checked
                                        ? [...current, candidate.candidateId]
                                        : current.filter((id) => id !== candidate.candidateId),
                                    );
                                  }}
                                  className="h-4 w-4 rounded border-slate-300 text-sky-600 disabled:cursor-not-allowed disabled:opacity-40"
                                />
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-slate-900">{candidate.personalDetails.fullName}</div>
                                <div className="text-xs text-slate-400">{candidate.candidateId}</div>
                              </td>
                              <td className="px-4 py-3 text-slate-600">{candidate.contactDetails.mobileNumber}</td>
                              <td className="px-4 py-3 text-slate-600">{formatUserDateTime(candidate.createdAt)}</td>
                              <td className="px-4 py-3 text-slate-600">
                                {candidate.sidhCandidateId ?? <span className="text-slate-300">Not assigned</span>}
                                <SharedSidhIdNote learner={candidate} />
                              </td>
                              <td className="px-4 py-3">
                                <StatusPill status={actionState.status} label={actionState.statusLabel} />
                              </td>
                              <td className="max-w-[260px] px-4 py-3 text-xs text-slate-500">
                                {candidate.syncState?.lastFailureMessage || candidate.syncState?.lastFailureCode ? (
                                  <SyncProblemNotice
                                    area="registration"
                                    code={candidate.syncState?.lastFailureCode}
                                    message={candidate.syncState?.lastFailureMessage}
                                    variant="inline"
                                  />
                                ) : (
                                  actionState.nextStep
                                )}
                              </td>
                              <td className="px-4 py-3 text-right" onClick={(event) => event.stopPropagation()}>
                                <div className="flex flex-wrap justify-end gap-1.5">
                                  <LearnerActionButton
                                    icon={<IconEye className="h-3.5 w-3.5" />}
                                    label="View"
                                    onClick={() => void loadLearnerDetail(candidate.candidateId)}
                                  />
                                  {canModifyLearnerBeforeSidh(candidate) ? (
                                    <LearnerActionButton
                                      icon={<IconPencil className="h-3.5 w-3.5" />}
                                      label="Edit"
                                      onClick={() => openEditLearner(candidate)}
                                    />
                                  ) : null}
                                  {canModifyLearnerBeforeSidh(candidate) ? (
                                    <LearnerActionButton
                                      icon={<IconTrash className="h-3.5 w-3.5" />}
                                      label="Delete"
                                      onClick={() => void handleDeleteLearner(candidate)}
                                      tone="danger"
                                    />
                                  ) : null}
                                  {actionState.canQueue ? (
                                    <LearnerActionButton
                                      icon={<IconSend className="h-3.5 w-3.5" />}
                                      label="Add to queue"
                                      onClick={() => void handleQueueSync(candidate.candidateId)}
                                      tone="primary"
                                    />
                                  ) : null}
                                  {actionState.canViewQueue ? (
                                    <LearnerActionButton
                                      icon={<IconArrowRight className="h-3.5 w-3.5" />}
                                      label="Sync queue"
                                      onClick={() => switchTab("skill_india_queue")}
                                    />
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="space-y-2 md:hidden">
                    {candidates.map((candidate) => {
                      const actionState = getLearnerActionState(candidate);
                      const isSelected = activeSelectedCandidateIds.includes(candidate.candidateId);

                      return (
                        <div
                          key={candidate.candidateId}
                          className={cn(
                            "rounded-2xl border p-3",
                            isSelected ? "border-sky-200 bg-sky-50/50" : "border-slate-200 bg-white",
                          )}
                        >
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={!actionState.canSelect}
                              title={actionState.disableReason}
                              onChange={(event) => {
                                setSelectedCandidateIds((current) =>
                                  event.target.checked
                                    ? [...current, candidate.candidateId]
                                    : current.filter((id) => id !== candidate.candidateId),
                                );
                              }}
                              className="mt-1 h-4 w-4 rounded border-slate-300 text-sky-600 disabled:opacity-40"
                            />
                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => void loadLearnerDetail(candidate.candidateId)}
                                className="w-full text-left"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="truncate font-medium text-slate-900">
                                      {candidate.personalDetails.fullName}
                                    </div>
                                    <div className="text-xs text-slate-500">{candidate.contactDetails.mobileNumber}</div>
                                    <div className="text-xs text-slate-400">
                                      Registered {formatUserDateTime(candidate.createdAt)}
                                    </div>
                                  </div>
                                  <StatusPill status={actionState.status} label={actionState.statusLabel} />
                                </div>
                                <p className="mt-1 text-xs text-slate-500">{actionState.nextStep}</p>
                              </button>
                              <SharedSidhIdNote learner={candidate} />
                              {candidate.syncState?.lastFailureMessage || candidate.syncState?.lastFailureCode ? (
                                <SyncProblemNotice
                                  area="registration"
                                  className="mt-2"
                                  code={candidate.syncState?.lastFailureCode}
                                  message={candidate.syncState?.lastFailureMessage}
                                  variant="inline"
                                />
                              ) : null}
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                <LearnerActionButton
                                  icon={<IconEye className="h-3.5 w-3.5" />}
                                  label="View"
                                  onClick={() => void loadLearnerDetail(candidate.candidateId)}
                                />
                                {canModifyLearnerBeforeSidh(candidate) ? (
                                  <LearnerActionButton
                                    icon={<IconPencil className="h-3.5 w-3.5" />}
                                    label="Edit"
                                    onClick={() => openEditLearner(candidate)}
                                  />
                                ) : null}
                                {canModifyLearnerBeforeSidh(candidate) ? (
                                  <LearnerActionButton
                                    icon={<IconTrash className="h-3.5 w-3.5" />}
                                    label="Delete"
                                    onClick={() => void handleDeleteLearner(candidate)}
                                    tone="danger"
                                  />
                                ) : null}
                                {actionState.canQueue ? (
                                  <LearnerActionButton
                                    icon={<IconSend className="h-3.5 w-3.5" />}
                                    label="Add to queue"
                                    onClick={() => void handleQueueSync(candidate.candidateId)}
                                    tone="primary"
                                  />
                                ) : null}
                                {actionState.canViewQueue ? (
                                  <LearnerActionButton
                                    icon={<IconArrowRight className="h-3.5 w-3.5" />}
                                    label="Sync queue"
                                    onClick={() => switchTab("skill_india_queue")}
                                  />
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              <PaginationControls
                page={candidatePagination.page}
                pageSize={candidatePagination.pageSize}
                total={candidatePagination.total}
                onPageChange={(page) => setCandidateFilters((current) => ({ ...current, page }))}
              />
              </div>
            </div>
          ) : null}

          {activeTab === "bulk_upload" ? (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-sm font-semibold text-slate-900">How bulk import works</p>
                <ol className="mt-2 list-inside list-decimal space-y-1 text-xs text-slate-600">
                  <li>Download the template and fill in learner details</li>
                  <li>
                    Use the dropdowns for <strong>Name prefix</strong>, <strong>Gender</strong>, <strong>Program</strong>,{" "}
                    <strong>Training center</strong>, optional <strong>Sector (reference only)</strong>, then{" "}
                    <strong>Course (reference only)</strong> (courses unlock after sector is selected)
                  </li>
                  <li>Upload the file — we check every row and show errors in plain language</li>
                  <li>
                    Filter by <strong>Sector</strong> and <strong>Course</strong>, then save only the matching ready rows
                  </li>
                  <li>Send saved learners to the NSDC_SIDH portal from All learners</li>
                </ol>
              </div>

              <div>
                <h2 className="text-base font-semibold text-slate-900">Bulk import from Excel</h2>
                <p className="mt-0.5 text-sm text-slate-500">
                  Upload a spreadsheet, review validation results, then save valid rows as learners.
                </p>
              </div>

              <form
                className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-end"
                onSubmit={handleImportUpload}
              >
                <FormField label="Excel file" className="flex-1">
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={(event) =>
                      setImportForm((current) => ({ ...current, file: event.target.files?.[0] ?? null }))
                    }
                    className={cn(inputClassName, "py-2 file:mr-3 file:rounded-lg file:border-0 file:bg-sky-100 file:px-3 file:py-1 file:text-xs file:font-medium file:text-sky-700")}
                    required
                  />
                </FormField>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadImportTemplate()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-sky-300"
                  >
                    <IconDownload className="h-4 w-4" />
                    Template
                  </button>
                  <button
                    type="submit"
                    disabled={isUploadingImport || !isImportReady}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {isUploadingImport ? (
                      <IconLoader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <IconUpload className="h-4 w-4" />
                    )}
                    Validate file
                  </button>
                  {currentImportJob ? (
                    <button
                      type="button"
                      disabled={isCommittingImport || currentImportJob.status === "committed" || currentImportJob.validRows === 0}
                      onClick={() => void handleCommitImport()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 disabled:opacity-60"
                    >
                      {isCommittingImport ? (
                        <IconLoader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <IconCircleCheck className="h-4 w-4" />
                      )}
                      {importReferenceFilters.sectorName || importReferenceFilters.courseName
                        ? "Save filtered rows"
                        : "Save valid rows"}
                    </button>
                  ) : null}
                </div>
              </form>

              {currentImportJob ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{currentImportJob.fileName}</p>
                      <p className="text-xs text-slate-500">
                        {currentImportJob.status === "committed"
                          ? `${currentImportJob.committedRows} learner${currentImportJob.committedRows === 1 ? "" : "s"} saved${currentImportJob.skippedRows > 0 ? `, ${currentImportJob.skippedRows} not saved` : ""}. Go to All learners to send them to the NSDC_SIDH portal`
                          : `${currentImportJob.validRows} of ${currentImportJob.totalRows} rows are ready to save`}
                      </p>
                    </div>
                    {currentImportJob.status === "committed" ? (
                      <span className="inline-flex w-fit items-center rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-700">
                        Import complete
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <ImportStat label="Total in file" value={currentImportJob.totalRows} />
                    <ImportStat label="Ready to save" value={currentImportJob.validRows} tone="success" />
                    <ImportStat label="Need fixes" value={currentImportJob.invalidRows} tone="danger" />
                    <ImportStat label="Duplicates" value={currentImportJob.duplicateRows} tone="warning" />
                    {currentImportJob.committedRows > 0 ? <ImportStat label="Saved" value={currentImportJob.committedRows} tone="success" /> : null}
                    {currentImportJob.skippedRows > 0 ? <ImportStat label="Not saved" value={currentImportJob.skippedRows} tone="danger" /> : null}
                  </div>
                </div>
              ) : null}

              <div className="space-y-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-800">Imported learners list</h3>
                    <p className="text-xs text-slate-500">
                      One row per spreadsheet line — scroll sideways to see every column.
                    </p>
                  </div>
                  {currentImportJob ? (
                    <select
                      value={importPagination.pageSize}
                      onChange={(event) =>
                        setImportPagination((current) => ({ ...current, page: 1, pageSize: Number(event.target.value) }))
                      }
                      className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
                    >
                      {pageSizeOptions.map((size) => (
                        <option key={size} value={size}>
                          {size} per page
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>

                {currentImportJob ? (
                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3 sm:flex-row sm:flex-wrap sm:items-end">
                    <div className="min-w-[180px] flex-1 space-y-1.5">
                      <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Sector (reference only)
                      </label>
                      <select
                        value={importReferenceFilters.sectorName}
                        onChange={(event) => {
                          const nextSector = event.target.value;
                          setImportReferenceFilters({
                            sectorName: nextSector,
                            courseName: "",
                          });
                          setImportPagination((current) => ({ ...current, page: 1 }));
                        }}
                        className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-sky-300"
                      >
                        <option value="">All sectors</option>
                        {importFilterOptions.sectorNames.map((sectorName) => (
                          <option key={sectorName} value={sectorName}>
                            {sectorName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="min-w-[180px] flex-1 space-y-1.5">
                      <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Course (reference only)
                      </label>
                      <select
                        value={importReferenceFilters.courseName}
                        onChange={(event) => {
                          setImportReferenceFilters((current) => ({
                            ...current,
                            courseName: event.target.value,
                          }));
                          setImportPagination((current) => ({ ...current, page: 1 }));
                        }}
                        className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-sky-300"
                      >
                        <option value="">
                          {importReferenceFilters.sectorName ? "All courses in sector" : "All courses"}
                        </option>
                        {(importReferenceFilters.sectorName
                          ? importFilterOptions.coursesBySector[importReferenceFilters.sectorName] ?? []
                          : [...new Set(Object.values(importFilterOptions.coursesBySector).flat())].sort((a, b) =>
                              a.localeCompare(b),
                            )
                        ).map((courseName) => (
                          <option key={courseName} value={courseName}>
                            {courseName}
                          </option>
                        ))}
                      </select>
                    </div>
                    {importReferenceFilters.sectorName || importReferenceFilters.courseName ? (
                      <button
                        type="button"
                        onClick={() => {
                          setImportReferenceFilters(initialImportReferenceFilters);
                          setImportPagination((current) => ({ ...current, page: 1 }));
                        }}
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 hover:bg-slate-50"
                      >
                        <IconX className="h-4 w-4" />
                        Clear filters
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {currentImportJob ? (
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { count: currentImportJob.totalRows, label: "All rows", value: "" },
                        { count: currentImportJob.validRows, label: "Ready to save", value: "valid" },
                        { count: currentImportJob.invalidRows, label: "Need fixes", value: "invalid" },
                        { count: currentImportJob.duplicateRows, label: "Duplicates", value: "duplicate" },
                        { count: currentImportJob.committedRows, label: "Saved", value: "committed" },
                        { count: currentImportJob.skippedRows, label: "Not saved", value: "skipped" },
                      ] as const
                    ).filter((pill) => pill.count > 0 || (pill.value !== "committed" && pill.value !== "skipped")).map((pill) => (
                      <button
                        key={pill.value || "all"}
                        type="button"
                        onClick={() => {
                          setImportRowStatusFilter(pill.value);
                          setImportPagination((current) => ({ ...current, page: 1 }));
                        }}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition",
                          importRowStatusFilter === pill.value
                            ? "bg-sky-100 text-sky-700"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                        )}
                      >
                        {pill.label}
                        <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-bold">{pill.count}</span>
                      </button>
                    ))}
                  </div>
                ) : null}

                {!currentImportJob ? (
                  <EmptyState message="Upload your Excel file to see a list of learners with any errors highlighted." />
                ) : importRows.length === 0 ? (
                  <EmptyState
                    message={
                      importRowStatusFilter || importReferenceFilters.sectorName || importReferenceFilters.courseName
                        ? "No rows match these filters. Try another sector/course or clear filters."
                        : "This file has no rows to review."
                    }
                  />
                ) : isLoadingImportRows ? (
                  <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-16 text-slate-400">
                    <IconLoader2 className="h-6 w-6 animate-spin" />
                  </div>
                ) : (
                  <ImportRowsList rows={importRows} onView={openImportRowModal} />
                )}

                {currentImportJob && importPagination.total > 0 ? (
                  <PaginationControls
                    page={importPagination.page}
                    pageSize={importPagination.pageSize}
                    total={importPagination.total}
                    onPageChange={(page) => setImportPagination((current) => ({ ...current, page }))}
                  />
                ) : null}
                {currentImportJob && importPagination.total > 0 ? (
                  <p className="text-center text-xs text-slate-500">
                    Showing {(importPagination.page - 1) * importPagination.pageSize + 1}–
                    {Math.min(importPagination.page * importPagination.pageSize, importPagination.total)} of{" "}
                    {importPagination.total.toLocaleString()} rows · only this page is loaded for speed
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {activeTab === "skill_india_queue" ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                Learners must be added to this queue from the <strong>All learners</strong> tab first. Then use{" "}
                <strong>Run sync</strong> below to submit them to the NSDC_SIDH portal.
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">NSDC_SIDH sync queue</h2>
                  <p className="mt-0.5 text-sm text-slate-500">
                    Submit queued learners to the NSDC_SIDH portal and track delivery status.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={syncFilters.status}
                    onChange={(event) =>
                      setSyncFilters((current) => ({ ...current, page: 1, status: event.target.value }))
                    }
                    className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-sky-300"
                  >
                    <option value="">All statuses</option>
                    {syncJobStatusOptions.map((status) => (
                      <option key={status} value={status}>
                        {formatStatusLabel(status)}
                      </option>
                    ))}
                  </select>
                  <select
                    value={processLimit}
                    onChange={(event) => setProcessLimit(event.target.value)}
                    className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-sky-300"
                  >
                    {[1, 5, 10, 25].map((limit) => (
                      <option key={limit} value={limit}>
                        Process {limit}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleProcessQueuedSyncJobs()}
                    disabled={isProcessingSyncJobs}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {isProcessingSyncJobs ? (
                      <IconLoader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <IconPlayerPlay className="h-4 w-4" />
                    )}
                    Run sync
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <ImportStat label="In progress" value={queuedJobs} />
                <ImportStat label="Needs review" value={flaggedJobs} tone={flaggedJobs > 0 ? "danger" : undefined} />
                <ImportStat label="Total jobs" value={totalJobs} />
              </div>

              {loadState.isInitialLoading ? (
                <div className="flex items-center justify-center py-16 text-slate-400">
                  <IconLoader2 className="h-6 w-6 animate-spin" />
                </div>
              ) : syncJobs.length === 0 ? (
                <EmptyState message="No sync jobs yet. Queue learners from the All learners tab." />
              ) : (
                <div className="space-y-2">
                  {syncJobs.map((job) => (
                    <div
                      key={job.syncJobId}
                      className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-900">{job.candidateId}</span>
                          <StatusPill status={job.status} />
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-slate-500">
                          <span>Retries: {job.retryCount}</span>
                          {job.latestRemoteCandidateId ? <span>ID: {job.latestRemoteCandidateId}</span> : null}
                          {job.nextRunAt ? <span>Next: {formatDateTime(job.nextRunAt)}</span> : null}
                        </div>
                        {["failed", "manual_review", "dead_letter", "queued"].includes(job.status) ? (
                          <LatestJobProblem job={job} />
                        ) : null}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          onClick={() => void loadSyncJobDetails(job.syncJobId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <IconEye className="h-3.5 w-3.5" />
                          History
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRetrySyncJob(job.syncJobId)}
                          disabled={job.status === "processing"}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <IconRotateClockwise className="h-3.5 w-3.5" />
                          Retry
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <PaginationControls
                page={syncPagination.page}
                pageSize={syncPagination.pageSize}
                total={syncPagination.total}
                onPageChange={(page) => setSyncFilters((current) => ({ ...current, page }))}
              />
            </div>
          ) : null}
        </div>
      </section>

      {showImportRowModal && selectedImportRow ? (
        <ImportRowViewModal
          row={selectedImportRow}
          onClose={() => {
            setShowImportRowModal(false);
            setSelectedImportRow(null);
          }}
        />
      ) : null}

      {showCreateModal ? (
        <Modal
          icon={editingCandidateId ? <IconPencil className="h-5 w-5 text-sky-600" /> : <IconUserPlus className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title={editingCandidateId ? "Edit learner" : "Register learner"}
          subtitle={
            editingCandidateId
              ? "Update learner details before sending to the NSDC_SIDH portal."
              : "Add one learner with the same fields used for NSDC_SIDH portal registration."
          }
          onClose={closeLearnerFormModal}
        >
          <form className="space-y-5" onSubmit={handleSaveLearner}>
            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Personal details</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Name prefix *">
                  <select
                    value={individualCandidateForm.namePrefix}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, namePrefix: event.target.value }))
                    }
                    className={inputClassName}
                    required
                  >
                    <option value="">Select prefix</option>
                    {CANDIDATE_NAME_PREFIX_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Full name *">
                  <input
                    value={individualCandidateForm.firstName}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, firstName: event.target.value }))
                    }
                    className={inputClassName}
                    placeholder="Full name"
                    required
                  />
                </FormField>
                <FormField label="Gender *">
                  <select
                    value={individualCandidateForm.gender}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, gender: event.target.value }))
                    }
                    className={inputClassName}
                    required
                  >
                    <option value="">Select gender</option>
                    {CANDIDATE_GENDER_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Date of birth *">
                  <input
                    type="date"
                    value={individualCandidateForm.dob}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, dob: event.target.value }))
                    }
                    className={inputClassName}
                    required
                  />
                </FormField>
                <FormField label="Father name">
                  <input
                    value={individualCandidateForm.fatherName}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, fatherName: event.target.value }))
                    }
                    className={inputClassName}
                  />
                </FormField>
                <FormField label="Guardian name">
                  <input
                    value={individualCandidateForm.guardianName}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, guardianName: event.target.value }))
                    }
                    className={inputClassName}
                  />
                </FormField>
              </div>
            </div>

            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Contact</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Phone *">
                  <input
                    value={individualCandidateForm.phone}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, phone: event.target.value }))
                    }
                    className={inputClassName}
                    inputMode="numeric"
                    placeholder="9876543210"
                    required
                  />
                </FormField>
                <FormField label="Country code">
                  <input
                    value={individualCandidateForm.countryCode}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, countryCode: event.target.value }))
                    }
                    className={inputClassName}
                    placeholder="91"
                  />
                </FormField>
                <FormField label="Email" className="sm:col-span-2">
                  <input
                    type="email"
                    value={individualCandidateForm.email}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, email: event.target.value }))
                    }
                    className={inputClassName}
                    placeholder="email@example.com"
                  />
                </FormField>
              </div>
            </div>

            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Location</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="State">
                  <select
                    value={individualCandidateForm.state}
                    onChange={(event) => {
                      const nextState = event.target.value;
                      setIndividualCandidateForm((current) => {
                        const nextDistricts = listCandidateDistrictsForState(nextState);
                        const keepDistrict = nextDistricts.includes(current.district);

                        return {
                          ...current,
                          state: nextState,
                          district: keepDistrict ? current.district : "",
                        };
                      });
                    }}
                    className={inputClassName}
                  >
                    <option value="">Select state</option>
                    {CANDIDATE_STATE_OPTIONS.map((state) => (
                      <option key={state} value={state}>
                        {state}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="District">
                  <select
                    value={individualCandidateForm.district}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, district: event.target.value }))
                    }
                    className={inputClassName}
                    disabled={!individualCandidateForm.state}
                  >
                    <option value="">
                      {individualCandidateForm.state ? "Select district" : "Select state first"}
                    </option>
                    {candidateDistrictOptions.map((district) => (
                      <option key={district} value={district}>
                        {district}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Program *">
                  <select
                    value={individualCandidateForm.program}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, program: event.target.value }))
                    }
                    className={inputClassName}
                    required
                  >
                    <option value="">Select program</option>
                    {learnerPrograms.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Training center *">
                  <select
                    value={individualCandidateForm.centerId}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, centerId: event.target.value }))
                    }
                    className={inputClassName}
                    required
                  >
                    <option value="">{centers.length > 0 ? "Select training center" : "No training centers available"}</option>
                    {centers.map((center) => (
                      <option key={center.centerId} value={center.centerId}>
                        {center.centerName}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Course (reference only)" className="sm:col-span-2">
                  <select
                    value={individualCandidateForm.courseId}
                    onChange={(event) =>
                      setIndividualCandidateForm((current) => ({ ...current, courseId: event.target.value }))
                    }
                    className={inputClassName}
                  >
                    <option value="">
                      {sortedCourses.length > 0 ? "Select course (optional)" : "No courses available"}
                    </option>
                    {sortedCourses.map((course) => (
                      <option key={course.courseId} value={course.courseId}>
                        {formatCourseOptionLabel(course, duplicateCourseNames)}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={closeLearnerFormModal}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isCreatingCandidate || !isIndividualCandidateReady}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {isCreatingCandidate ? (
                  <IconLoader2 className="h-4 w-4 animate-spin" />
                ) : editingCandidateId ? (
                  <IconPencil className="h-4 w-4" />
                ) : (
                  <IconPlus className="h-4 w-4" />
                )}
                {editingCandidateId ? "Update learner" : "Save learner"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {showDetailModal ? (
        <Modal
          icon={<IconUsers className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title={detailCandidate?.personalDetails.fullName ?? "Learner details"}
          subtitle={detailCandidate?.candidateId ?? "Loading learner record…"}
          onClose={() => {
            setShowDetailModal(false);
            setDetailCandidate(null);
          }}
        >
          {isLoadingDetail || !detailCandidate ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <IconLoader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : (
            (() => {
              const actionState = getLearnerActionState(detailCandidate);
              const canModify = canModifyLearnerBeforeSidh(detailCandidate);
              return (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill status={actionState.status} label={actionState.statusLabel} />
                    <span className="text-xs text-slate-500">{actionState.nextStep}</span>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <DetailMeta label="Mobile" value={detailCandidate.contactDetails.mobileNumber} />
                    <DetailMeta
                      label="Email"
                      value={detailCandidate.contactDetails.email ?? "Not provided"}
                    />
                    <DetailMeta
                      label="NSDC_SIDH ID"
                      value={detailCandidate.sidhCandidateId ?? "Not assigned yet"}
                    />
                    <DetailMeta
                      label="Date of birth"
                      value={detailCandidate.personalDetails.dateOfBirth ?? "Not provided"}
                    />
                    <DetailMeta label="Gender" value={detailCandidate.personalDetails.gender ?? "—"} />
                    <DetailMeta
                      label="Program"
                      value={
                        detailCandidate.program ??
                        (getCandidateProgramLabel(detailCandidate.programId) || "Not provided")
                      }
                    />
                    <DetailMeta
                      label="Sector (reference)"
                      value={detailCandidate.referenceDetails?.sectorName ?? "Not selected"}
                    />
                    <DetailMeta
                      label="Course (reference)"
                      value={detailCandidate.referenceDetails?.courseName ?? "Not selected"}
                    />
                    <DetailMeta
                      label="State"
                      value={
                        detailCandidate.locationDetails?.state ??
                        detailCandidate.permanentAddress?.state ??
                        "Not provided"
                      }
                    />
                    <DetailMeta
                      label="Training center"
                      value={detailCandidate.locationDetails?.centerName ?? "Not provided"}
                    />
                    <DetailMeta
                      label="Registration"
                      value={
                        detailCandidate.registrationMode === "existing_sidh_link"
                          ? "Linked from portal"
                          : "Registered locally"
                      }
                    />
                    <DetailMeta
                      label="Last sync attempt"
                      value={formatDateTime(detailCandidate.syncState?.lastAttemptAt)}
                    />
                    <DetailMeta
                      label="Last successful sync"
                      value={formatDateTime(detailCandidate.syncState?.lastSuccessAt)}
                    />
                  </div>

                  {detailCandidate.syncState?.lastFailureMessage || detailCandidate.syncState?.lastFailureCode ? (
                    <SyncProblemNotice
                      area="registration"
                      code={detailCandidate.syncState?.lastFailureCode}
                      message={detailCandidate.syncState?.lastFailureMessage}
                    />
                  ) : null}

                  <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                    {canModify ? (
                      <>
                        <LearnerActionButton
                          icon={<IconPencil className="h-3.5 w-3.5" />}
                          label="Edit"
                          onClick={() => openEditLearner(detailCandidate)}
                        />
                        <LearnerActionButton
                          icon={<IconTrash className="h-3.5 w-3.5" />}
                          label="Delete"
                          onClick={() => void handleDeleteLearner(detailCandidate)}
                          tone="danger"
                        />
                      </>
                    ) : null}
                    {actionState.canQueue ? (
                      <LearnerActionButton
                        icon={<IconSend className="h-3.5 w-3.5" />}
                        label="Add to NSDC_SIDH queue"
                        onClick={() => void handleQueueSync(detailCandidate.candidateId)}
                        tone="primary"
                      />
                    ) : null}
                    {actionState.canViewQueue ? (
                      <LearnerActionButton
                        icon={<IconArrowRight className="h-3.5 w-3.5" />}
                        label="Open sync queue"
                        onClick={() => {
                          setShowDetailModal(false);
                          switchTab("skill_india_queue");
                        }}
                      />
                    ) : null}
                    {!detailCandidate.sidhCandidateId && detailCandidate.registrationMode !== "existing_sidh_link" ? (
                      <LearnerActionButton
                        icon={<IconLink className="h-3.5 w-3.5" />}
                        label="Link existing NSDC_SIDH ID"
                        onClick={() => {
                          setShowDetailModal(false);
                          openLinkModal(detailCandidate);
                        }}
                      />
                    ) : null}
                  </div>
                </div>
              );
            })()
          )}
        </Modal>
      ) : null}

      {showLinkModal ? (
        <Modal
          icon={<IconLink className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title="Link existing NSDC_SIDH ID"
          subtitle="Connect learners who are already registered on the NSDC_SIDH portal."
          onClose={() => setShowLinkModal(false)}
        >
          <div className="mb-4 flex gap-1 rounded-xl bg-slate-100 p-1">
            {(
              [
                { id: "single", label: "Single" },
                { id: "bulk", label: "Bulk (Excel)" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={linkMode === option.id}
                onClick={() => setLinkMode(option.id)}
                className={cn(
                  "flex-1 rounded-lg px-3 py-2 text-sm font-medium transition",
                  linkMode === option.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          {linkMode === "bulk" ? <BulkSidhLinkPanel onLinked={refreshVisibleData} /> : null}
          <form className={cn("space-y-4", linkMode === "bulk" && "hidden")} onSubmit={handleLinkExistingCandidate}>
            {linkError ? (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {linkError}
              </div>
            ) : null}
            <FormField label="NSDC_SIDH candidate ID *">
              <input
                value={linkForm.sidhCandidateId}
                onChange={(event) => setLinkForm((current) => ({ ...current, sidhCandidateId: event.target.value }))}
                className={inputClassName}
                placeholder="Existing portal ID"
                required
              />
            </FormField>
            <FormField label="Full name *">
              <input
                value={linkForm.fullName}
                onChange={(event) => setLinkForm((current) => ({ ...current, fullName: event.target.value }))}
                className={inputClassName}
                required
              />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Mobile *">
                <input
                  value={linkForm.mobileNumber}
                  onChange={(event) => setLinkForm((current) => ({ ...current, mobileNumber: event.target.value }))}
                  className={inputClassName}
                  inputMode="numeric"
                  placeholder="10 digit number"
                  required
                />
              </FormField>
              <FormField label="Date of birth *">
                <input
                  type="date"
                  value={linkForm.dateOfBirth}
                  onChange={(event) => setLinkForm((current) => ({ ...current, dateOfBirth: event.target.value }))}
                  className={inputClassName}
                  required
                />
              </FormField>
            </div>
            <FormField label="Program *">
              <select
                value={linkForm.programId}
                onChange={(event) => setLinkForm((current) => ({ ...current, programId: event.target.value }))}
                className={inputClassName}
                required
              >
                <option value="">Select program</option>
                {learnerPrograms.map((program) => (
                  <option key={program} value={program}>
                    {program}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Training center *">
              <select
                value={linkForm.centerId}
                onChange={(event) => setLinkForm((current) => ({ ...current, centerId: event.target.value }))}
                className={inputClassName}
                required
              >
                <option value="">Select center</option>
                {centers.map((center) => (
                  <option key={center.centerId} value={center.centerId}>
                    {center.centerName}
                  </option>
                ))}
              </select>
            </FormField>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setShowLinkModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isLinkingCandidate}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {isLinkingCandidate ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconLink className="h-4 w-4" />}
                Link learner
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {showSyncDetailModal ? (
        <Modal
          icon={<IconSend className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title="Sync job history"
          subtitle={selectedSyncJob ? `Candidate ${selectedSyncJob.candidateId}` : "Loading…"}
          onClose={() => {
            setShowSyncDetailModal(false);
            setSelectedSyncJob(null);
            setSelectedSyncJobId(null);
          }}
        >
          {isLoadingSyncDetail || !selectedSyncJob ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <IconLoader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900">{selectedSyncJob.syncJobId}</div>
                  <div className="mt-1 text-xs text-slate-500">
                    Created {formatDateTime(selectedSyncJob.createdAt)} · Retries {selectedSyncJob.retryCount}
                  </div>
                </div>
                <StatusPill status={selectedSyncJob.status} />
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Attempts</h4>
                {selectedSyncJob.attempts.length === 0 ? (
                  <EmptyState message="No attempts recorded yet." />
                ) : (
                  <div className="space-y-2">
                    {selectedSyncJob.attempts.map((attempt, index) => (
                      <div key={attempt.attemptId ?? `${selectedSyncJob.syncJobId}-${index}`} className="rounded-xl border border-slate-200 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-sm font-medium text-slate-900">
                            {attempt.attemptId ?? `Attempt ${index + 1}`}
                          </div>
                          <StatusPill status={attempt.status ?? "processing"} />
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          {formatDateTime(attempt.startedAt)} → {formatDateTime(attempt.finishedAt)}
                        </div>
                        {attempt.failureMessage || attempt.failureCode ? (
                          <SyncProblemNotice
                            area="registration"
                            className="mt-2"
                            code={attempt.failureCode}
                            message={attempt.failureMessage}
                            variant="inline"
                          />
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(selectedSyncJob.transactions ?? []).length > 0 ? (
                <div>
                  <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Portal transactions
                  </h4>
                  <div className="space-y-2">
                    {(selectedSyncJob.transactions ?? []).map((transaction) => (
                      <div key={transaction.transactionId} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
                        <div>
                          <div className="text-sm font-medium text-slate-900">{transaction.operation}</div>
                          <div className="text-xs text-slate-500">{formatDateTime(transaction.createdAt)}</div>
                        </div>
                        <StatusPill
                          status={transaction.success ? "succeeded" : "failed"}
                          label={transaction.responseStatus ? String(transaction.responseStatus) : undefined}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Learner sent to portal
                </h4>
                {(() => {
                  const summary = extractSyncPayloadSummary(selectedSyncJob.payloadSnapshot);
                  return (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <DetailMeta label="Name" value={summary.fullName} />
                      <DetailMeta label="Mobile" value={summary.mobile} />
                      <DetailMeta label="Email" value={summary.email} />
                      <DetailMeta label="Date of birth" value={summary.dob} />
                      <DetailMeta label="District" value={summary.district} />
                      <DetailMeta label="State" value={summary.state} />
                      <DetailMeta label="Training center" value={summary.centerName} />
                      <DetailMeta label="Gender" value={summary.gender} />
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}

function WorkflowBanner({ onGoToSync }: { onGoToSync: () => void }) {
  const steps = [
    { label: "Register", detail: "Add one learner or import from Excel" },
    { label: "Select & queue", detail: "Tick ready learners and add to NSDC_SIDH queue" },
    { label: "Run sync", detail: "Submit queued learners to the NSDC_SIDH portal" },
  ];

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-slate-900">How it works</p>
        <button
          type="button"
          onClick={onGoToSync}
          className="text-xs font-medium text-sky-700 hover:underline"
        >
          Go to sync queue →
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {steps.map((step, index) => (
          <div key={step.label} className="flex gap-3 rounded-xl bg-slate-50 px-3 py-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sky-100 text-xs font-bold text-sky-700">
              {index + 1}
            </span>
            <div>
              <p className="text-xs font-semibold text-slate-800">{step.label}</p>
              <p className="text-[11px] leading-4 text-slate-500">{step.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function LearnerActionButton({
  disabled = false,
  icon,
  label,
  onClick,
  tone = "neutral",
}: {
  disabled?: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  tone?: "danger" | "neutral" | "primary";
}) {
  const toneClass =
    tone === "primary"
      ? "border-sky-200 bg-sky-600 text-white hover:bg-sky-700 disabled:bg-sky-300"
      : tone === "danger"
        ? "border-rose-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50"
        : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50";

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      disabled={disabled}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50",
        toneClass,
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function FormField({
  children,
  className,
  label,
}: {
  children: React.ReactNode;
  className?: string;
  label: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</label>
      {children}
    </div>
  );
}

function StatCard({
  active = false,
  icon,
  label,
  onClick,
  value,
}: {
  active?: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  value: number | null;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-col gap-3 rounded-3xl border bg-white p-4 text-left shadow-sm transition-shadow hover:shadow-md sm:p-5",
        active ? "border-sky-300 ring-1 ring-sky-200" : "border-slate-200",
      )}
    >
      <span className="text-neutral-400">{icon}</span>
      <div>
        <p className="text-2xl font-bold text-neutral-900">
          {value === null ? (
            <span className="inline-block h-7 w-10 animate-pulse rounded bg-neutral-200" />
          ) : (
            value.toLocaleString()
          )}
        </p>
        <p className="mt-0.5 text-xs text-neutral-500">{label}</p>
      </div>
    </button>
  );
}

function ImportStat({
  label,
  tone,
  value,
}: {
  label: string;
  tone?: "danger" | "success" | "warning";
  value: React.ReactNode;
}) {
  const toneClass =
    tone === "danger"
      ? "border-rose-200 bg-rose-50"
      : tone === "success"
        ? "border-emerald-200 bg-emerald-50"
        : tone === "warning"
          ? "border-amber-200 bg-amber-50"
          : "border-slate-200 bg-slate-50";

  return (
    <div className={cn("rounded-xl border px-3 py-2.5", toneClass)}>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</div>
      <div className="mt-0.5 text-lg font-bold text-slate-900">{value}</div>
    </div>
  );
}

function Modal({
  children,
  icon,
  iconBg,
  onClose,
  subtitle,
  title,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  iconBg: string;
  onClose: () => void;
  subtitle: string;
  title: string;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
          <div className="flex items-center gap-3">
            <span className={cn("rounded-xl p-2.5", iconBg)}>{icon}</span>
            <div>
              <h2 className="text-base font-bold text-slate-900">{title}</h2>
              <p className="text-xs text-slate-500">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return <div className="rounded-2xl border border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-500">{message}</div>;
}

function PaginationControls({ onPageChange, page, pageSize, total }: { onPageChange: (page: number) => void; page: number; pageSize: number; total: number }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="text-sm text-slate-600">
        Page {page} of {totalPages} · {total} records
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page <= 1}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-50"
        >
          <IconChevronLeft className="h-4 w-4" />
          Previous
        </button>
        <button
          type="button"
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          disabled={page >= totalPages}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-50"
        >
          Next
          <IconChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

function StatusPill({ label, status }: { label?: string; status?: string | null }) {
  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${getStatusPillClass(status)}`}>{label ?? formatStatusLabel(status)}</span>;
}

function DetailMeta({ label, value }: { label: string; value: string }) {
  const isEmpty = value === EMPTY_FIELD || value === "—" || value === "Not available";

  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</div>
      <div className={cn("mt-0.5 text-sm", isEmpty ? "text-slate-400 italic" : "text-slate-700")}>{value}</div>
    </div>
  );
}

function ImportRowViewModal({ onClose, row }: { onClose: () => void; row: ImportRowRecord }) {
  const details = extractImportRowPreview(row.normalized);

  return (
    <Modal
      icon={<IconEye className="h-5 w-5 text-sky-600" />}
      iconBg="bg-sky-50"
      title={`Excel row ${row.rowNumber} · ${details.fullName}`}
      subtitle="Full learner details from your spreadsheet"
      onClose={onClose}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <ImportStatusPill status={row.status} />
          {row.candidateId ? (
            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-700">
              Saved as {row.candidateId}
            </span>
          ) : null}
        </div>

        <ImportDetailSection title="Personal details">
          <ImportDetailField label="Name prefix" value={details.namePrefix} />
          <ImportDetailField label="Full name" value={details.fullName} />
          <ImportDetailField label="Gender" value={details.gender} />
          <ImportDetailField label="Date of birth" value={details.dob} />
          <ImportDetailField label="Father's name" value={details.fatherName} />
          <ImportDetailField label="Guardian's name" value={details.guardianName} />
        </ImportDetailSection>

        <ImportDetailSection title="Contact details">
          <ImportDetailField label="Phone" value={details.mobile} />
          <ImportDetailField label="Country code" value={details.countryCode} />
          <ImportDetailField label="Email" value={details.email} className="sm:col-span-2" />
        </ImportDetailSection>

        <ImportDetailSection title="Location & reference">
          <ImportDetailField label="State" value={details.state} />
          <ImportDetailField label="District" value={details.district} />
          <ImportDetailField label="Program" value={details.program} />
          <ImportDetailField label="Training center" value={details.centerName} />
          <ImportDetailField label="Sector (reference only)" value={details.sectorName} />
          <ImportDetailField label="Course (reference only)" value={details.courseName} />
        </ImportDetailSection>

        {row.errors.length > 0 ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-rose-800">Issues to fix</p>
            <ul className="mt-2 space-y-1.5 text-sm text-rose-700">
              {row.errors.map((error, index) => (
                <li key={`${row.rowId}-modal-issue-${index}`}>{formatImportError(error)}</li>
              ))}
            </ul>
          </div>
        ) : row.status === "duplicate" && row.duplicateOfCandidateId ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800">
            Matches existing learner <strong>{row.duplicateOfCandidateId}</strong>
          </div>
        ) : (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-800">
            No issues found — this row is ready to save.
          </div>
        )}
      </div>
    </Modal>
  );
}

function ImportDetailSection({ children, title }: { children: React.ReactNode; title: string }) {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{title}</p>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </div>
  );
}

function ImportDetailField({
  className,
  label,
  value,
}: {
  className?: string;
  label: string;
  value: string;
}) {
  const isEmpty = value === EMPTY_FIELD;

  return (
    <div className={cn("min-w-0 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2.5", className)}>
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <p className={cn("mt-0.5 break-words text-sm font-medium", isEmpty ? "italic text-slate-400" : "text-slate-800")}>
        {value}
      </p>
    </div>
  );
}

const ImportRowListItem = memo(function ImportRowListItem({
  onView,
  row,
}: {
  onView: (row: ImportRowRecord) => void;
  row: ImportRowRecord;
}) {
  const details = extractImportRowPreview(row.normalized);
  const location = [details.district, details.state].filter((part) => part !== EMPTY_FIELD).join(", ") || EMPTY_FIELD;
  // Every problem, so that one correction of the file is enough.
  const issues =
    row.errors.length > 0
      ? [...new Set(row.errors.map(formatImportError))]
      : row.status === "duplicate" && row.duplicateOfCandidateId
        ? [`Duplicate of ${row.duplicateOfCandidateId}`]
        : [];
  const issueList = issues.map((issue) => (
    <p key={issue} className="break-words text-xs text-rose-700">
      {issue}
    </p>
  ));

  return (
    <>
      <tr
        className={cn(
          "hidden md:table-row",
          row.status === "invalid" && "bg-rose-50/40",
          row.status === "duplicate" && "bg-amber-50/30",
        )}
      >
        <td className="w-20 shrink-0 px-3 py-3 text-xs font-medium text-slate-500">
          {row.rowNumber}
        </td>
        <td className="min-w-0 px-3 py-3">
          <p className="truncate font-medium text-slate-900" title={details.fullName}>
            {details.fullName}
          </p>
          <p className="truncate text-xs text-slate-500" title={details.gender}>
            {details.gender}
          </p>
        </td>
        <td className="w-[7.5rem] px-3 py-3 text-slate-700">{details.mobile}</td>
        <td className="min-w-0 px-3 py-3">
          <p className="truncate text-slate-700" title={location}>
            {location}
          </p>
        </td>
        <td className="w-36 shrink-0 px-3 py-3">
          <ImportStatusPill status={row.status} />
        </td>
        <td className="min-w-0 space-y-1 px-3 py-3">
          {issues.length > 0 ? issueList : <span className="text-xs text-slate-400">—</span>}
        </td>
        <td className="w-20 px-3 py-3 text-right">
          <button
            type="button"
            onClick={() => onView(row)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50"
          >
            <IconEye className="h-3.5 w-3.5" />
            View
          </button>
        </td>
      </tr>

      <tr className="md:hidden">
        <td colSpan={7} className="p-0">
          <div
            className={cn(
              "border-b border-slate-100 px-3 py-3",
              row.status === "invalid" && "bg-rose-50/40",
              row.status === "duplicate" && "bg-amber-50/30",
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-nowrap items-center gap-2">
                  <span className="shrink-0 text-xs font-medium text-slate-500">
                    Excel row {row.rowNumber}
                  </span>
                  <ImportStatusPill status={row.status} />
                </div>
                <p className="mt-1 truncate font-medium text-slate-900">{details.fullName}</p>
                <p className="text-xs text-slate-600">{details.mobile}</p>
                <p className="truncate text-xs text-slate-500">{location}</p>
                {issues.length > 0 ? <div className="mt-1 space-y-1">{issueList}</div> : null}
              </div>
              <button
                type="button"
                onClick={() => onView(row)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-sky-700"
              >
                <IconEye className="h-3.5 w-3.5" />
                View
              </button>
            </div>
          </div>
        </td>
      </tr>
    </>
  );
});

function ImportRowsList({
  onView,
  rows,
}: {
  onView: (row: ImportRowRecord) => void;
  rows: ImportRowRecord[];
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="hidden md:block">
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/90 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <th className="w-20 px-3 py-2.5">Excel row</th>
              <th className="px-3 py-2.5">Learner</th>
              <th className="w-[7.5rem] px-3 py-2.5">Mobile</th>
              <th className="w-[18%] px-3 py-2.5">Location</th>
              <th className="w-36 shrink-0 px-3 py-2.5">Status</th>
              <th className="w-[30%] px-3 py-2.5">Issue</th>
              <th className="w-20 px-3 py-2.5 text-right"> </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <ImportRowListItem key={row.rowId} onView={onView} row={row} />
            ))}
          </tbody>
        </table>
      </div>

      <div className="md:hidden">
        <table className="w-full">
          <tbody>
            {rows.map((row) => (
              <ImportRowListItem key={row.rowId} onView={onView} row={row} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ImportStatusPill({ status }: { status: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium",
        getStatusPillClass(status),
      )}
    >
      {formatImportStatusLabel(status)}
    </span>
  );
}

const inputClassName =
  "h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none transition-colors focus:border-sky-300";

/** Names the other learner records that hold this learner's NSDC_SIDH ID. */
function SharedSidhIdNote({ learner }: { learner: Pick<CandidateRecord, "sharedSidhIdWith" | "sidhCandidateId"> }) {
  const others = learner.sharedSidhIdWith ?? [];
  if (!learner.sidhCandidateId || others.length === 0) {
    return null;
  }

  return (
    <p className="mt-1 max-w-[240px] text-[11px] font-medium leading-snug text-rose-700">
      Same ID as{" "}
      {others
        .map((other) => (other.mobileNumber ? `${other.fullName} (mobile ${other.mobileNumber})` : other.fullName))
        .join(", ")}
      . NSDC_SIDH sees them as one person; keep only one in a batch.
    </p>
  );
}

/** The most recent failure of a sync job, explained. */
function LatestJobProblem({ job }: { job: Pick<SyncJobRecord, "attempts"> }) {
  const latest = [...(job.attempts ?? [])].reverse().find((attempt) => attempt.failureMessage || attempt.failureCode);
  if (!latest) {
    return null;
  }

  return <SyncProblemNotice area="registration" className="mt-1.5" code={latest.failureCode} message={latest.failureMessage} variant="inline" />;
}
