"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  IconCalendar,
  IconCertificate,
  IconCircleCheck,
  IconCloudUpload,
  IconDownload,
  IconEdit,
  IconEye,
  IconFileSpreadsheet,
  IconFilter,
  IconLink,
  IconLoader2,
  IconPlus,
  IconRefresh,
  IconRotateClockwise,
  IconSearch,
  IconStack2,
  IconTrash,
  IconUserPlus,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { apiFetch, ClientApiError } from "@/lib/client/api";
import { clearLinkedFilterQuery, useAllPagesSWR, usePortalMutate } from "@/lib/client/use-api-swr";
import { PORTAL_OPTIONS_KEY, usePortalOptions } from "@/lib/client/use-portal-options";
import {
  BATCH_ENROLLMENT_CANDIDATE_PAGE_SIZE,
  buildBatchEnrollmentCandidateQuery,
  EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS,
  type BatchEnrollmentCandidateFilters,
  updateCandidatePageSelection,
} from "@/lib/batch-enrollment-candidate-list";
import {
  DEFAULT_COMPLETED_COURSE_LIST_MODE,
  type CompletedCourseListMode,
} from "@/lib/completed-course-list-filter";
import { formatSidhLifecycleLabel } from "@/lib/assessment-excel";
import {
  describeSharedSidhIdForLearner,
  describeSharedSidhIdsInBatch,
  explainSyncProblem,
  findSharedSidhIds,
} from "@/lib/sync-problem-guide";
import { SyncProblemNotice, toastApiProblem } from "@/components/management/sync-problem-notice";
import { TablePager, usePagedRows } from "@/components/management/table-pager";
import {
  followPush,
  formatPushElapsed,
  isPushInProgress,
  isPushWaitingOrRunning,
  type PushKind,
  type PushStage,
  type PushStatus,
  type PushSyncState,
} from "@/lib/batch-push-progress";
import {
  BATCH_ENROLLMENT_STATUSES,
  BATCH_ENROLLMENT_STATUS_LABELS,
  BATCH_STATUS_LABELS,
  batchNeedsAttention,
  countActiveBatchListFilters,
  describeEnrollmentProgress,
  EMPTY_BATCH_LIST_FILTERS,
  getClosedToLearnersReason,
  getEffectiveSyncStatus,
  hasEnrollmentProblem,
  hasIncompleteSidhLink,
  isBatchEnrollmentStatus,
  isBatchSyncPending,
  isTrulySynced,
  matchesBatchListFilters,
  parseBatchListFilters,
  type BatchEnrollmentStatus,
  type BatchListFilters,
  type BatchSyncFilter,
} from "@/lib/batch-list-filters";
import { formatUserDateTime } from "@/lib/format-datetime";
import { DEFAULT_BATCH_SIZE, LARGEST_SIZE_ACCEPTED_BY_SIDH, MAX_BATCH_SIZE } from "@/lib/batch-size";
import { cn } from "@/lib/utils";
import {
  BATCH_FEE_MIN_ERROR,
  MIN_ASSESSMENT_DATE_ERROR,
  buildSidhBatchPayload,
  calculateBatchEndDate,
  calculateMinimumAssessmentDate,
  isValidBatchFee,
  resolveAssessmentDate,
  resolveBatchSchemeId,
  resolveSidhBatchFieldSelection,
} from "@/lib/sidh-batch-payload";
import { getSidhBatchFieldDefault, resolveCourseAssessmentMode, resolveSidhBatchFieldOptions } from "@/lib/sidh-batch-field-options";
import { formatDisplayDate, formatDisplayDateTime, formatDisplayTime } from "@/lib/sidh-display";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CANDIDATE_GENDER_OPTIONS } from "@/lib/candidate-field-options";
import { CANDIDATE_STATE_OPTIONS, listCandidateDistrictsForState } from "@/lib/candidate-location-options";

type BatchesManagerProps = {
  portal: "admin" | "training_partner";
};

type ProgramOption = {
  assessmentMode?: string | null;
  batchCategoryType?: string | null;
  batchType?: string | null;
  code?: string;
  createdSource?: string | null;
  feePaidBy?: string | null;
  name: string;
  programId: string;
  skillingCategoryId?: number;
  skillingCategoryName?: string | null;
  skillingCategoryScheme?: string | null;
};

type SectorOption = {
  code?: string;
  name: string;
  sectorId: string;
};

type CourseOption = {
  /** The mode the course has on NSDC_SIDH, when recorded in Master data. */
  assessmentMode?: string | null;
  courseCode?: string;
  courseId: string;
  courseName: string;
  price?: number | null;
  programIds: string[];
  schemeIds: string[];
  sectorId: string;
  shortForm?: string | null;
  sidhCourseId?: string;
  totalHours?: number | null;
  trainingPerDayHours?: number | null;
};

type SchemeOption = {
  assessmentMode?: string | null;
  batchCategoryType?: string | null;
  batchType?: string | null;
  createdSource?: string | null;
  fundingType?: string | null;
  name: string;
  schemeId: string;
  sidhSchemeId?: string | null;
  sidhSchemeReferenceId?: string | null;
  sidhSchemeType?: string | null;
  syncEnabled?: boolean;
};

type ReferenceData = {
  courses: CourseOption[];
  enums?: Record<string, Array<{ code: string; label: string }>>;
  programs: ProgramOption[];
  schemes: SchemeOption[];
  sectors: SectorOption[];
  sidhBatchContext?: {
    environment: string;
    tpId: string;
  };
  trainingCenters: Array<{ centerCode: string; centerId: string; centerName: string; sidhTcId?: string | null; verifiedForSidh?: boolean }>;
};

type BatchListItem = {
  assessmentDate: string | null;
  batchCode: string;
  batchId: string;
  batchName: string | null;
  batchSize: number;
  candidateCount: number;
  centerId: string;
  courseId: string;
  /** Resolved server-side, so it stays visible after the course mapping expires. */
  courseName?: string | null;
  courseValidityEndDate?: string | null;
  sidhCourseId?: string | null;
  endDate: string | null;
  endTime: string;
  /** Learners per SIDH enrollment status (cancelled enrollments left out). */
  enrollmentCounts?: Record<string, number> | null;
  fee: number;
  schemeId: string;
  sidhBatchId: string | null;
  startDate: string | null;
  startTime: string;
  status?: string;
  syncState: {
    batchSync: PushSyncState & { remoteStatus?: string | null };
    enrollmentSync: PushSyncState;
  };
  trainingHoursPerDay: number;
};

type PagedBatches = {
  items: BatchListItem[];
  page: number;
  pageSize: number;
  total: number;
};

type CandidateOption = {
  candidateId: string;
  contactDetails: {
    mobileNumber: string;
  };
  createdAt: string | null;
  locationDetails: {
    centerName: string | null;
    city?: string | null;
    district?: string | null;
    state: string | null;
  };
  personalDetails: {
    fullName: string;
  };
  registrationMode: "internal_registration" | "existing_sidh_link";
  sidhCandidateId: string | null;
  syncState?: {
    status?: string | null;
  } | null;
};

type EnrollmentMode = "bulk" | "distribute" | "manual";

type EnrollmentJobRecord = {
  batchId: string;
  committedAt: string | null;
  committedRows: number;
  duplicateRows: number;
  enrollmentJobId: string;
  invalidRows: number;
  status: "committed" | "failed" | "staged";
  totalRows: number;
  validRows: number;
};

type DistributeAllocation = {
  batchCode: string;
  batchId: string;
  batchName: string | null;
  job: EnrollmentJobRecord | null;
  selectedRows: number;
};

type DistributePreview = {
  allocations: DistributeAllocation[];
  leftoverCount: number;
  leftovers: Array<{ candidateId: string; candidateName: string | null; reason: string; rowNumber: number }>;
};

type EnrollmentRowRecord = {
  candidateId: string;
  candidateMobileNumber: string | null;
  candidateName: string | null;
  errors: Array<{ field?: string | null; message: string }>;
  rowId: string;
  rowNumber: number;
  status: string;
};

type PagedEnrollmentRows = {
  items: EnrollmentRowRecord[];
  page: number;
  pageSize: number;
  total: number;
};

const assignSyncStatusOptions = ["linked", "synced"];

const assignInputClassName =
  "h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-2 focus:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-60";

function countActiveAssignFilters(filters: BatchEnrollmentCandidateFilters) {
  return Object.values(filters).filter(Boolean).length;
}

function getSortedCourseOptions(courses: CourseOption[]) {
  return [...courses].sort((left, right) => left.courseName.localeCompare(right.courseName));
}

type PagedCandidates = {
  items: CandidateOption[];
  page: number;
  pageSize: number;
  total: number;
};

type BatchDetail = BatchListItem & {
  sidhAssessmentMode?: string | null;
  sidhBatchType?: string | null;
  sidhCategoryType?: string | null;
  sidhCreatedSource?: string | null;
  sidhFeePaidBy?: string | null;
  sidhTpId?: string | null;
  status?: string;
  candidates: Array<{
    batchCandidateId: string;
    candidateId: string;
    candidateMobileNumber: string | null;
    candidateName: string | null;
    enrolledAt?: string | null;
    enrollmentStatus: string;
    lastEnrollmentFailureCode?: string | null;
    lastEnrollmentFailureMessage?: string | null;
    sidhCandidateId: string | null;
    trainingStatus: string | null;
  }>;
};

/** Learners in the batch (cancelled enrollments left out) who share an NSDC_SIDH ID with someone else in it. */
function findSharedSidhIdsInBatch(batch: Pick<BatchDetail, "candidates">) {
  return findSharedSidhIds(
    batch.candidates
      .filter((candidate) => candidate.enrollmentStatus !== "cancelled")
      .map((candidate) => ({
        candidateId: candidate.candidateId,
        fullName: candidate.candidateName,
        mobileNumber: candidate.candidateMobileNumber,
        sidhCandidateId: candidate.sidhCandidateId,
      })),
  );
}

type BatchFormState = {
  assessmentDate: string;
  assessmentMode: string;
  batchName: string;
  batchType: string;
  categoryType: string;
  centerId: string;
  courseId: string;
  createdSource: string;
  endDate: string;
  endTime: string;
  fee: string;
  feePaidBy: string;
  size: string;
  startDate: string;
  startTime: string;
  tpId: string;
  trainingHoursPerDay: string;
};

type BatchSyncStatus = PushStatus & { batchId: string };

const portalContent = {
  admin: {
    description: "Create training batches, sync them to the NSDC_SIDH portal, and enroll registered learners.",
    heading: "Training Batches",
  },
  training_partner: {
    description: "Manage batches at your centers — create, sync, and enroll learners.",
    heading: "Training Batches",
  },
} as const;

function createEmptyBatchForm(enums?: ReferenceData["enums"]): BatchFormState {
  return {
    assessmentDate: "",
    assessmentMode: getSidhBatchFieldDefault("assessmentMode", enums),
    batchName: "",
    batchType: getSidhBatchFieldDefault("batchType", enums),
    categoryType: getSidhBatchFieldDefault("categoryType", enums),
    centerId: "",
    courseId: "",
    createdSource: getSidhBatchFieldDefault("createdSource", enums),
    endDate: "",
    endTime: "17:00",
    fee: "",
    feePaidBy: getSidhBatchFieldDefault("feePaidBy", enums),
    size: "",
    startDate: "",
    startTime: "09:00",
    tpId: "",
    trainingHoursPerDay: "",
  };
}

const emptyBatchForm = createEmptyBatchForm();

function toBatchListItem(detail: BatchDetail): BatchListItem {
  const {
    candidates,
    sidhAssessmentMode: _sidhAssessmentMode,
    sidhBatchType: _sidhBatchType,
    sidhCategoryType: _sidhCategoryType,
    sidhCreatedSource: _sidhCreatedSource,
    sidhFeePaidBy: _sidhFeePaidBy,
    sidhTpId: _sidhTpId,
    status: _status,
    ...listItem
  } = detail;

  return {
    ...listItem,
    candidateCount: candidates.length,
  };
}

function upsertBatchListItem(items: BatchListItem[], detail: BatchDetail) {
  const listItem = toBatchListItem(detail);
  const index = items.findIndex((batch) => batch.batchId === listItem.batchId);

  if (index === -1) {
    return [listItem, ...items];
  }

  return items.map((batch, itemIndex) => (itemIndex === index ? listItem : batch));
}

function removeBatchFromList(items: BatchListItem[], batchId: string) {
  return items.filter((batch) => batch.batchId !== batchId);
}

function canEditBatch(batch: Pick<BatchListItem, "sidhBatchId" | "syncState">) {
  const status = getEffectiveSyncStatus(batch);
  return !batch.sidhBatchId && !["synced", "queued", "processing"].includes(status);
}

function canPushBatch(batch: Pick<BatchListItem, "sidhBatchId" | "syncState">) {
  const status = getEffectiveSyncStatus(batch);
  return !batch.sidhBatchId && !["queued", "processing", "synced"].includes(status);
}

/** Not while SIDH is being asked: another try could only get in the way. */
function canRetryBatchSync(batch: Pick<BatchListItem, "sidhBatchId" | "syncState">) {
  return (
    !batch.sidhBatchId &&
    !isPushInProgress(batch.syncState.batchSync) &&
    ["queued", "failed", "manual_review"].includes(getEffectiveSyncStatus(batch))
  );
}

/**
 * SIDH gave no clear answer to an earlier push, so it may have this batch. Pushing again can create it
 * twice and deleting it here would lose it, so both ask for a look at the portal first.
 */
function mayBeOnSidh(batch: Pick<BatchListItem, "sidhBatchId" | "syncState">) {
  return !batch.sidhBatchId && Boolean(batch.syncState.batchSync.mayBeOnSidh);
}

/** Not while SIDH is creating it: the batch would end up with one ID here and another there. */
function canLinkSidhBatch(batch: Pick<BatchListItem, "sidhBatchId" | "syncState">) {
  return !batch.sidhBatchId && !isPushInProgress(batch.syncState.batchSync);
}

/** The list is being sent to SIDH, is about to be, or may already be there, so it must not change. */
function isRosterLocked(batch: Pick<BatchListItem, "syncState">) {
  const { mayBeOnSidh: listMayBeOnSidh, nextRunAt, status } = batch.syncState.enrollmentSync;
  return status === "processing" || (status === "queued" && Boolean(nextRunAt)) || Boolean(listMayBeOnSidh);
}

/** Same rule as the server: once SIDH has a learner, only a batch cancelled there lets go of them. */
function isEnrolledOnSidh(candidate: Pick<BatchDetail["candidates"][number], "enrolledAt" | "enrollmentStatus">) {
  return candidate.enrollmentStatus !== "cancelled" && (candidate.enrollmentStatus === "synced" || Boolean(candidate.enrolledAt));
}

function canRemoveCandidate(batch: Pick<BatchListItem, "syncState">, candidate: BatchDetail["candidates"][number]) {
  return !isEnrolledOnSidh(candidate) && !isRosterLocked(batch);
}

/** What happens to a batch's learners after some were added, in one sentence. */
function describeNextEnrollmentStep(batch: Pick<BatchDetail, "batchSize" | "candidateCount" | "sidhBatchId" | "syncState">) {
  const enrollment = batch.syncState.enrollmentSync;
  if (isPushInProgress(enrollment)) {
    return "The batch is full, so its learners are now being enrolled on NSDC_SIDH.";
  }
  if (batch.candidateCount < batch.batchSize) {
    return `NSDC_SIDH enrolls the whole batch at once, so nothing is sent until it has all ${batch.batchSize} learners (now ${batch.candidateCount}).`;
  }
  if (!batch.sidhBatchId) {
    return "The batch is full. Push it to NSDC_SIDH and its learners are enrolled right after it.";
  }
  const problem = explainSyncProblem({ area: "enrollment", code: enrollment.lastFailureCode, message: enrollment.lastFailureMessage });
  return problem ? `The batch is full but was not sent to NSDC_SIDH. ${problem.title}. ${problem.fix}` : "The batch is full. Open it and press Push enrollments to SIDH.";
}

function canPushEnrollments(batch: Pick<BatchDetail, "candidates" | "sidhBatchId" | "syncState">) {
  return (
    Boolean(batch.sidhBatchId) &&
    !isPushInProgress(batch.syncState.enrollmentSync) &&
    batch.candidates.some((candidate) => !["cancelled", "synced"].includes(candidate.enrollmentStatus))
  );
}

/** True when a fee was typed in, or the course carries its own price. A blank fee must not go out as 0. */
function hasStatedBatchFee(fee: string | number | null | undefined, coursePrice?: number | null) {
  return String(fee ?? "").trim() !== "" || Boolean(coursePrice);
}

function resolveFormBatchSize(size: string) {
  const parsed = Number(size);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_BATCH_SIZE;
}

function getEnrollmentPushBlockReason(batch: Pick<BatchDetail, "batchSize" | "candidateCount" | "candidates">) {
  if (batch.candidateCount !== batch.batchSize) {
    return `SIDH requires exactly ${batch.batchSize} learners in one enrollment. This batch has ${batch.candidateCount}.`;
  }

  if (batch.candidates.some((candidate) => !candidate.sidhCandidateId)) {
    return "Every learner needs a SIDH candidate ID before enrollment can be pushed.";
  }

  const shared = findSharedSidhIdsInBatch(batch);
  if (shared.length > 0) {
    return `Two learners have the same NSDC_SIDH ID: ${describeSharedSidhIdsInBatch(shared, batch.batchSize)}`;
  }

  return null;
}

function detailToForm(detail: BatchDetail, enums?: ReferenceData["enums"]): BatchFormState {
  return {
    assessmentDate: detail.endDate ? resolveAssessmentDate(detail.endDate, detail.assessmentDate) : detail.assessmentDate ?? "",
    assessmentMode: getSidhBatchFieldDefault("assessmentMode", enums, detail.sidhAssessmentMode),
    batchName: detail.batchName ?? detail.batchCode,
    batchType: getSidhBatchFieldDefault("batchType", enums, detail.sidhBatchType),
    categoryType: getSidhBatchFieldDefault("categoryType", enums, detail.sidhCategoryType),
    centerId: detail.centerId,
    courseId: detail.courseId,
    createdSource: getSidhBatchFieldDefault("createdSource", enums, detail.sidhCreatedSource),
    endDate: detail.endDate ?? "",
    endTime: detail.endTime,
    fee: String(detail.fee ?? ""),
    feePaidBy: getSidhBatchFieldDefault("feePaidBy", enums, detail.sidhFeePaidBy),
    size: String(detail.batchSize ?? DEFAULT_BATCH_SIZE),
    startDate: detail.startDate ?? "",
    startTime: detail.startTime,
    tpId: detail.sidhTpId ?? "",
    trainingHoursPerDay: String(detail.trainingHoursPerDay ?? 8),
  };
}

function classNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

function formatStatusLabel(value: string | null | undefined) {
  return value ? value.replace(/_/g, " ") : "Not available";
}

function formatDate(value: string | null | undefined) {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

/** Server-resolved name first; the portal-options course list only contains courses valid today. */
function resolveBatchCourseName(
  batch: Pick<BatchListItem, "courseId" | "courseName">,
  courseMap: Map<string, CourseOption>,
) {
  return batch.courseName ?? courseMap.get(batch.courseId)?.courseName ?? null;
}

function isBatchCourseExpired(batch: Pick<BatchListItem, "courseValidityEndDate">) {
  return Boolean(batch.courseValidityEndDate && batch.courseValidityEndDate < new Date().toISOString().slice(0, 10));
}

function isSidhVerifiedCandidate(candidate: CandidateOption) {
  const syncStatus = candidate.syncState?.status ?? (candidate.registrationMode === "existing_sidh_link" ? "linked" : null);
  return Boolean(candidate.sidhCandidateId && (!syncStatus || ["linked", "synced"].includes(syncStatus)));
}

function applyMasterDataDefaults(
  course: CourseOption,
  program: ProgramOption | undefined,
  scheme: SchemeOption | undefined,
  sidhContext: ReferenceData["sidhBatchContext"] | undefined,
  startDate: string,
  current: BatchFormState,
  enums?: ReferenceData["enums"],
): BatchFormState {
  const next = applyCourseDefaults(course, startDate, current);
  const fieldDefaults = resolveSidhBatchFieldOptions(enums);
  const sidhFields = resolveSidhBatchFieldSelection({
    batch: { tpId: current.tpId },
    configuredTpId: sidhContext?.tpId,
    course: { assessmentMode: course.assessmentMode },
    defaults: {
      assessmentMode: fieldDefaults.assessmentMode[0],
      batchType: fieldDefaults.batchType[0],
      categoryType: fieldDefaults.categoryType[0],
      createdSource: fieldDefaults.createdSource[0],
      feePaidBy: fieldDefaults.feePaidBy[0],
    },
    program: program
      ? {
          assessmentMode: program.assessmentMode,
          batchCategoryType: program.batchCategoryType,
          batchType: program.batchType,
          createdSource: program.createdSource,
          feePaidBy: program.feePaidBy,
        }
      : null,
    scheme: scheme
      ? {
          assessmentMode: scheme.assessmentMode,
          batchCategoryType: scheme.batchCategoryType,
          batchType: scheme.batchType,
          createdSource: scheme.createdSource,
          fundingType: scheme.fundingType,
        }
      : null,
  });

  return {
    ...next,
    assessmentDate: resolveAssessmentDate(next.endDate, next.assessmentDate),
    assessmentMode: sidhFields.assessmentMode,
    batchType: sidhFields.batchType,
    categoryType: sidhFields.categoryType,
    createdSource: sidhFields.createdSource,
    fee: next.fee || (course.price ? String(course.price) : ""),
    feePaidBy: sidhFields.feePaidBy,
    tpId: sidhFields.tpId,
    trainingHoursPerDay: next.trainingHoursPerDay || String(course.trainingPerDayHours || 8),
  };
}

function applyCourseDefaults(course: CourseOption, startDate: string, current: BatchFormState): BatchFormState {
  const trainingHoursPerDay = Number(course.trainingPerDayHours || 8);
  const totalHours = Number(course.totalHours || 0);
  const nextStartDate = startDate || current.startDate;
  const endDate =
    nextStartDate && totalHours > 0 ? calculateBatchEndDate(nextStartDate, totalHours, trainingHoursPerDay) : current.endDate;

  return {
    ...current,
    courseId: course.courseId,
    endDate,
    assessmentDate: resolveAssessmentDate(endDate, current.assessmentDate),
    // A zero fee is never filled in silently: the fee goes to NSDC_SIDH and cannot be changed after the push.
    fee: current.fee || (course.price ? String(course.price) : ""),
    size: current.size || String(DEFAULT_BATCH_SIZE),
    trainingHoursPerDay: current.trainingHoursPerDay || String(course.trainingPerDayHours || 8),
  };
}

function ReadOnlyField({ hint, label, value }: { hint?: string; label: string; value: string }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <div className="min-h-11 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">{value || "-"}</div>
      {hint ? <p className="text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

function PayloadPreviewSection({ children, title }: { children: React.ReactNode; title: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white">
      <div className="border-b border-slate-100 px-4 py-3">
        <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
      </div>
      <dl className="divide-y divide-slate-100">{children}</dl>
    </div>
  );
}

function PayloadPreviewRow({ apiValue, label, readableValue }: { apiValue: string; label: string; readableValue: string }) {
  return (
    <div className="grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)_minmax(0,1fr)] sm:items-center">
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="text-sm text-slate-900">{readableValue || "-"}</dd>
      <dd className="font-mono text-xs text-slate-500">{apiValue || "-"}</dd>
    </div>
  );
}

function SidhPayloadPreview({ payload }: { payload: Record<string, unknown> }) {
  const skillingCategory = payload.skillingcategory as { id?: number; name?: string; scheme?: string } | undefined;
  const batchFee = payload.batchFee as { totalFees?: number } | undefined;

  return (
    <div className="space-y-4">
      <div className="hidden gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 sm:grid sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)_minmax(0,1fr)]">
        <span className="font-semibold uppercase tracking-wide">Field</span>
        <span className="font-semibold uppercase tracking-wide">Readable</span>
        <span className="font-semibold uppercase tracking-wide">API Value</span>
      </div>

      <PayloadPreviewSection title="Batch Details">
        <PayloadPreviewRow apiValue={String(payload.batchName ?? "")} label="Batch Name" readableValue={String(payload.batchName ?? "")} />
        <PayloadPreviewRow apiValue={String(payload.size ?? "")} label="Batch Size" readableValue={String(payload.size ?? "")} />
        <PayloadPreviewRow apiValue={String(payload.courseId ?? "")} label="Course ID" readableValue={String(payload.courseId ?? "")} />
        <PayloadPreviewRow
          apiValue={String(payload.trainingHoursPerDay ?? "")}
          label="Training Hours / Day"
          readableValue={String(payload.trainingHoursPerDay ?? "")}
        />
        <PayloadPreviewRow apiValue={String(payload.batchType ?? "")} label="Batch Type" readableValue={String(payload.batchType ?? "")} />
        <PayloadPreviewRow apiValue={String(payload.type ?? "")} label="Type" readableValue={String(payload.type ?? "")} />
      </PayloadPreviewSection>

      <PayloadPreviewSection title="Schedule">
        <PayloadPreviewRow
          apiValue={String(payload.batchStartDate ?? "")}
          label="Start Date"
          readableValue={formatDisplayDateTime(String(payload.batchStartDate ?? ""))}
        />
        <PayloadPreviewRow
          apiValue={String(payload.batchEndDate ?? "")}
          label="End Date"
          readableValue={formatDisplayDateTime(String(payload.batchEndDate ?? ""))}
        />
        <PayloadPreviewRow
          apiValue={String(payload.batchStartTime ?? "")}
          label="Start Time"
          readableValue={formatDisplayDateTime(String(payload.batchStartTime ?? ""))}
        />
        <PayloadPreviewRow
          apiValue={String(payload.batchEndTime ?? "")}
          label="End Time"
          readableValue={formatDisplayDateTime(String(payload.batchEndTime ?? ""))}
        />
        <PayloadPreviewRow
          apiValue={String(payload.assessmentStartDate ?? "")}
          label="Assessment Start"
          readableValue={formatDisplayDateTime(String(payload.assessmentStartDate ?? ""))}
        />
        <PayloadPreviewRow
          apiValue={String(payload.assessmentEndDate ?? "")}
          label="Assessment End"
          readableValue={formatDisplayDateTime(String(payload.assessmentEndDate ?? ""))}
        />
        <PayloadPreviewRow apiValue={String(payload.assessmentMode ?? "")} label="Assessment Mode" readableValue={String(payload.assessmentMode ?? "")} />
      </PayloadPreviewSection>

      <PayloadPreviewSection title="Fees">
        <PayloadPreviewRow
          apiValue={String(batchFee?.totalFees ?? "")}
          label="Total Fees"
          readableValue={batchFee?.totalFees !== undefined ? `₹${batchFee.totalFees}` : "-"}
        />
        <PayloadPreviewRow apiValue={String(payload.feePaidBy ?? "")} label="Fee Paid By" readableValue={String(payload.feePaidBy ?? "")} />
      </PayloadPreviewSection>

      <PayloadPreviewSection title="Scheme & Skilling Category">
        <PayloadPreviewRow apiValue={String(payload.schemeId ?? "")} label="Scheme ID" readableValue={String(payload.schemeId ?? "")} />
        <PayloadPreviewRow
          apiValue={String(payload.schemeReferenceId ?? "")}
          label="Scheme Reference ID"
          readableValue={String(payload.schemeReferenceId ?? "")}
        />
        <PayloadPreviewRow apiValue={String(payload.schemeType ?? "")} label="Scheme Type" readableValue={String(payload.schemeType ?? "")} />
        <PayloadPreviewRow apiValue={String(skillingCategory?.name ?? "")} label="Skilling Category" readableValue={String(skillingCategory?.name ?? "")} />
        <PayloadPreviewRow apiValue={String(skillingCategory?.id ?? "")} label="Category ID" readableValue={String(skillingCategory?.id ?? "")} />
        <PayloadPreviewRow apiValue={String(skillingCategory?.scheme ?? "")} label="Category Scheme" readableValue={String(skillingCategory?.scheme ?? "")} />
      </PayloadPreviewSection>

      <PayloadPreviewSection title="Training Partner & Center">
        <PayloadPreviewRow apiValue={String(payload.tpId ?? "")} label="TP ID" readableValue={String(payload.tpId ?? "")} />
        <PayloadPreviewRow apiValue={String(payload.tcId ?? "")} label="TC ID" readableValue={String(payload.tcId ?? "")} />
        <PayloadPreviewRow apiValue={String(payload.createdSource ?? "")} label="Created Source" readableValue={String(payload.createdSource ?? "")} />
      </PayloadPreviewSection>

      <details className="rounded-2xl border border-slate-200 bg-slate-950 text-slate-100">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">Raw JSON payload</summary>
        <pre className="max-h-96 overflow-auto border-t border-slate-800 p-4 text-xs leading-6">{JSON.stringify(payload, null, 2)}</pre>
      </details>
    </div>
  );
}

function formatBatchEnrollmentLabel(input: { batchCode?: string | null; batchId?: string | null; batchName?: string | null }) {
  const name = input.batchName?.trim() ?? "";
  const code = input.batchCode?.trim() ?? "";
  if (name && code && name !== code) {
    return `${name} (${code})`;
  }
  return name || code || input.batchId || "unknown batch";
}

function formatBatchOptionLabel(batch: BatchListItem) {
  const name = batch.batchName?.trim();
  const title = name && name !== batch.batchCode ? `${name} · ${batch.batchCode}` : batch.batchCode;
  const closed = getClosedToLearnersReason(batch);
  return `${title} · ${batch.candidateCount}/${batch.batchSize}${closed ? ` · ${closed.label}` : ""}`;
}

function formatCourseOptionLabel(course: CourseOption) {
  const shortForm = course.shortForm?.trim();
  return shortForm ? `${course.courseName} (${shortForm})` : course.courseName;
}

function createGeneratedBatchCode(course: CourseOption | undefined, startDate: string) {
  const datePart = startDate.replace(/-/g, "") || new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const coursePart = (course?.shortForm || course?.courseCode || course?.courseName || "BAT")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 10)
    .toUpperCase();

  return `${coursePart || "BAT"}${datePart}${Date.now().toString().slice(-4)}`;
}

function EnrollmentStat({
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

function SidhLifecycleBadge({ remoteStatus }: { remoteStatus?: string | null }) {
  const label = formatSidhLifecycleLabel(remoteStatus);
  if (!label) {
    return null;
  }

  const tone =
    remoteStatus === "assessed" || remoteStatus === "certified"
      ? "border-sky-200 bg-sky-50 text-sky-800"
      : remoteStatus === "cancelled"
        ? "border-rose-200 bg-rose-50 text-rose-800"
        : "border-slate-200 bg-slate-50 text-slate-700";

  return <span className={cn("inline-flex rounded-full border px-2.5 py-1 text-[11px] font-semibold", tone)}>{label}</span>;
}

/** One line saying why a batch needs attention, for the batch list. */
function describeBatchRowProblem(batch: BatchListItem) {
  if (hasIncompleteSidhLink(batch)) {
    return "Marked as pushed, but no NSDC_SIDH batch ID was saved. Push again or use Link SIDH ID.";
  }

  const batchSync = batch.syncState.batchSync;
  if (["failed", "manual_review"].includes(batchSync.status)) {
    return explainSyncProblem({ area: "batch", code: batchSync.lastFailureCode, message: batchSync.lastFailureMessage })?.title ?? null;
  }

  const enrollmentSync = batch.syncState.enrollmentSync;
  if (hasEnrollmentProblem(batch)) {
    return (
      explainSyncProblem({ area: "enrollment", code: enrollmentSync.lastFailureCode, message: enrollmentSync.lastFailureMessage })?.title ??
      "Open the batch to see which learners need review."
    );
  }

  return null;
}

/** How the batch's learners stand on the NSDC_SIDH portal; hidden when all are enrolled. */
function EnrollmentProgressBadge({ batch }: { batch: Pick<BatchListItem, "enrollmentCounts" | "syncState"> }) {
  const progress = describeEnrollmentProgress(batch);
  if (!progress) {
    return null;
  }

  const tones = {
    rose: "border-rose-200 bg-rose-50 text-rose-800",
    sky: "border-sky-200 bg-sky-50 text-sky-800",
    slate: "border-slate-200 bg-slate-50 text-slate-600",
  } as const;

  return (
    <span
      title="Learner enrollment on the NSDC_SIDH portal"
      className={cn("inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold", tones[progress.tone])}
    >
      {progress.label}
    </span>
  );
}

function StatusBadge({ tone = "slate", value }: { tone?: "emerald" | "slate" | "amber" | "rose" | "sky"; value: string }) {
  const tones = {
    amber: "border-amber-200 bg-amber-50 text-amber-800",
    emerald: "border-emerald-200 bg-emerald-50 text-emerald-800",
    rose: "border-rose-200 bg-rose-50 text-rose-800",
    sky: "border-sky-200 bg-sky-50 text-sky-800",
    slate: "border-slate-200 bg-slate-50 text-slate-700",
  } as const;

  return <span className={classNames("inline-flex shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold capitalize", tones[tone])}>{formatStatusLabel(value)}</span>;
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

function BatchModal({
  children,
  icon,
  iconBg,
  onClose,
  subtitle,
  title,
  wide = false,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  iconBg: string;
  onClose: () => void;
  subtitle: string;
  title: string;
  wide?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className={cn(
          "flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl",
          wide ? "max-w-5xl" : "max-w-2xl",
        )}
      >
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

function BatchActionButton({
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
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      disabled={disabled}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50 sm:px-3",
        toneClass,
      )}
    >
      {icon}
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

function BatchActionsBar({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("flex flex-wrap items-center gap-1.5 sm:gap-2", className)}>{children}</div>;
}

function FieldSelect({
  children,
  disabled = false,
  id,
  onChange,
  value,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  id: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <select
      id={id}
      disabled={disabled}
      className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-2 focus:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-60"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {children}
    </select>
  );
}

async function downloadBatchList() {
  const response = await fetch("/api/v1/batches/exports", { credentials: "include" });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new ClientApiError(payload?.message ?? "Unable to download the batch list", response.status);
  }

  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `batch_list_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// The whole batch list is loaded: the counts, search and filters on this screen run in the browser.
const BATCHES_LIST_KEY = "/api/v1/batches";

export default function BatchesManager({ portal }: BatchesManagerProps) {
  const content = portalContent[portal];
  const { data: portalOptions, isValidating: optionsValidating, learnerPrograms } = usePortalOptions();
  const referenceData = (portalOptions as ReferenceData | undefined) ?? null;
  const { revalidateKeys } = usePortalMutate();
  const {
    data: batchesPage,
    error: batchesSwrError,
    isLoading: batchesLoading,
    isValidating: batchesValidating,
    mutate: mutateBatches,
  } = useAllPagesSWR<BatchListItem>(BATCHES_LIST_KEY);
  const [batches, setBatches] = useState<BatchListItem[]>([]);
  const [selectedBatch, setSelectedBatch] = useState<BatchDetail | null>(null);
  const [batchForm, setBatchForm] = useState<BatchFormState>(emptyBatchForm);
  // Dashboard numbers link here with the filter that lists exactly what they counted.
  const searchParams = useSearchParams();
  const [listFilters, setListFilters] = useState<BatchListFilters>(() => parseBatchListFilters(searchParams));
  const syncFilter = listFilters.sync;
  const activeListFilterCount = countActiveBatchListFilters(listFilters);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const loadState = {
    isInitialLoading: batchesLoading && !batchesPage,
    isRefreshing: (batchesValidating || optionsValidating) && Boolean(batchesPage),
  };
  const [isSaving, setIsSaving] = useState(false);
  const [isExportingBatches, setIsExportingBatches] = useState(false);
  const [syncingBatchId, setSyncingBatchId] = useState<string | null>(null);
  const [refreshingStatusBatchId, setRefreshingStatusBatchId] = useState<string | null>(null);
  const [syncingEnrollmentBatchId, setSyncingEnrollmentBatchId] = useState<string | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [assignBatchId, setAssignBatchId] = useState("");
  const [enrollmentMode, setEnrollmentMode] = useState<EnrollmentMode>("manual");
  const [bulkCourseId, setBulkCourseId] = useState("");
  const [bulkEnrollmentFile, setBulkEnrollmentFile] = useState<File | null>(null);
  const [retargetPrompt, setRetargetPrompt] = useState<string | null>(null);
  const [distributeCenterId, setDistributeCenterId] = useState("");
  const [distributeBatchIds, setDistributeBatchIds] = useState<string[]>([]);
  const [distributePreview, setDistributePreview] = useState<DistributePreview | null>(null);
  const [selectedDistributeJob, setSelectedDistributeJob] = useState<{ batchId: string; enrollmentJobId: string } | null>(null);
  const [isDownloadingEnrollmentWorkbook, setIsDownloadingEnrollmentWorkbook] = useState(false);
  const [isUploadingEnrollmentWorkbook, setIsUploadingEnrollmentWorkbook] = useState(false);
  const [isDraggingEnrollmentWorkbook, setIsDraggingEnrollmentWorkbook] = useState(false);
  const [assignCandidates, setAssignCandidates] = useState<CandidateOption[]>([]);
  const [assignSearch, setAssignSearch] = useState("");
  const [assignFilters, setAssignFilters] = useState(EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS);
  const [assignCandidatePagination, setAssignCandidatePagination] = useState({
    page: 1,
    pageSize: BATCH_ENROLLMENT_CANDIDATE_PAGE_SIZE,
    total: 0,
  });
  const [showAdvancedAssignFilters, setShowAdvancedAssignFilters] = useState(false);
  const [assignCompletedCourse, setAssignCompletedCourse] = useState<CompletedCourseListMode>(
    DEFAULT_COMPLETED_COURSE_LIST_MODE,
  );
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [isLoadingCandidates, setIsLoadingCandidates] = useState(false);
  const assignCandidateRequestId = useRef(0);
  const enrollmentRequestGeneration = useRef(0);
  const enrollmentScopeRequestId = useRef(0);
  const batchesRef = useRef<BatchListItem[]>([]);
  const selectedBatchIdRef = useRef<string | null>(null);
  const followedPushes = useRef(new Set<string>());
  const isMounted = useRef(false);
  const [enrollmentScopeBatches, setEnrollmentScopeBatches] = useState<BatchListItem[]>([]);
  const [isAssigningCandidates, setIsAssigningCandidates] = useState(false);
  const [currentEnrollmentJob, setCurrentEnrollmentJob] = useState<EnrollmentJobRecord | null>(null);
  const [enrollmentRows, setEnrollmentRows] = useState<EnrollmentRowRecord[]>([]);
  const [enrollmentRowStatusFilter, setEnrollmentRowStatusFilter] = useState("");
  const [enrollmentPagination, setEnrollmentPagination] = useState({ page: 1, pageSize: 25, total: 0 });
  const [isLoadingEnrollmentRows, setIsLoadingEnrollmentRows] = useState(false);
  const [isCommittingEnrollment, setIsCommittingEnrollment] = useState(false);
  const [deletingBatchId, setDeletingBatchId] = useState<string | null>(null);
  const [isDeletingAllUnpushed, setIsDeletingAllUnpushed] = useState(false);
  const [removingCandidateId, setRemovingCandidateId] = useState<string | null>(null);
  const [isRemovingAllCandidates, setIsRemovingAllCandidates] = useState(false);
  const [selectedSectorId, setSelectedSectorId] = useState("");
  const [sectorCourses, setSectorCourses] = useState<CourseOption[]>([]);
  const [isLoadingSectorCourses, setIsLoadingSectorCourses] = useState(false);

  const courseMap = useMemo(() => {
    const courses = new Map((referenceData?.courses ?? []).map((course) => [course.courseId, course]));
    for (const course of sectorCourses) {
      courses.set(course.courseId, course);
    }
    return courses;
  }, [referenceData, sectorCourses]);
  const programMap = useMemo(() => new Map((referenceData?.programs ?? []).map((program) => [program.programId, program])), [referenceData]);
  const sectorMap = useMemo(() => new Map((referenceData?.sectors ?? []).map((sector) => [sector.sectorId, sector])), [referenceData]);
  const schemeMap = useMemo(() => new Map((referenceData?.schemes ?? []).map((scheme) => [scheme.schemeId, scheme])), [referenceData]);
  const centerMap = useMemo(
    () => new Map((referenceData?.trainingCenters ?? []).map((center) => [center.centerId, center])),
    [referenceData],
  );
  const sidhFieldOptionLabels = useMemo(
    () => resolveSidhBatchFieldOptions(referenceData?.enums),
    [referenceData?.enums],
  );
  const minimumAssessmentDate = useMemo(
    () => (batchForm.endDate ? calculateMinimumAssessmentDate(batchForm.endDate) : ""),
    [batchForm.endDate],
  );

  const selectedCourse = courseMap.get(batchForm.courseId);
  const selectedCenter = centerMap.get(batchForm.centerId);
  const selectedSchemeId = selectedCourse
    ? resolveBatchSchemeId(selectedCourse.schemeIds, referenceData?.schemes ?? [])
    : null;
  const selectedScheme = selectedSchemeId ? schemeMap.get(selectedSchemeId) : undefined;
  const selectedProgram = selectedCourse?.programIds[0] ? programMap.get(selectedCourse.programIds[0]) : undefined;
  // The mode NSDC_SIDH holds for the course: recorded on the course itself, else its programme or scheme.
  const expectedAssessment = resolveCourseAssessmentMode({ course: selectedCourse, program: selectedProgram, scheme: selectedScheme });
  const expectedAssessmentMode = expectedAssessment?.mode ?? "";
  const expectedAssessmentSource = expectedAssessment?.source === "course" ? "This course is recorded as" : "This course's programme uses";

  const sidhPayloadPreview = useMemo(() => {
    if (!selectedCourse || !batchForm.startDate || !batchForm.endDate) {
      return null;
    }

    const sidhCourseId = selectedCourse.sidhCourseId || selectedCourse.courseCode || "";
    if (!sidhCourseId) {
      return null;
    }

    if (!hasStatedBatchFee(batchForm.fee, selectedCourse.price)) {
      return null;
    }
    const fee = Number(batchForm.fee || selectedCourse.price || 0);
    if (!isValidBatchFee(fee)) {
      return null;
    }

    return buildSidhBatchPayload({
      assessmentDate: resolveAssessmentDate(batchForm.endDate, batchForm.assessmentDate),
      batchName: batchForm.batchName || `${selectedCourse.courseName} ${batchForm.startDate}`,
      batchSize: resolveFormBatchSize(batchForm.size),
      configuredTpId: referenceData?.sidhBatchContext?.tpId,
      course: {
        assessmentMode: selectedCourse.assessmentMode,
        sidhCourseId,
        trainingPerDayHours: Number(batchForm.trainingHoursPerDay || selectedCourse.trainingPerDayHours || 8),
      },
      endDate: batchForm.endDate,
      endTime: batchForm.endTime,
      fee,
      options: {
        assessmentMode: batchForm.assessmentMode,
        batchType: batchForm.batchType,
        categoryType: batchForm.categoryType,
        createdSource: batchForm.createdSource,
        feePaidBy: batchForm.feePaidBy,
        tpId: batchForm.tpId,
      },
      program: selectedProgram
        ? {
            name: selectedProgram.name,
            skillingCategoryId: selectedProgram.skillingCategoryId,
            skillingCategoryName: selectedProgram.skillingCategoryName,
            skillingCategoryScheme: selectedProgram.skillingCategoryScheme,
            assessmentMode: selectedProgram.assessmentMode,
            batchCategoryType: selectedProgram.batchCategoryType,
            batchType: selectedProgram.batchType,
            createdSource: selectedProgram.createdSource,
            feePaidBy: selectedProgram.feePaidBy,
          }
        : null,
      scheme: {
        sidhSchemeId: selectedScheme?.sidhSchemeId,
        sidhSchemeReferenceId: selectedScheme?.sidhSchemeReferenceId,
        sidhSchemeType: selectedScheme?.sidhSchemeType,
      },
      startDate: batchForm.startDate,
      startTime: batchForm.startTime,
      tcId: selectedCenter?.sidhTcId,
    });
  }, [batchForm, referenceData?.sidhBatchContext?.tpId, selectedCenter?.sidhTcId, selectedCourse, selectedProgram, selectedScheme]);
  const sortedAssignCourses = useMemo(() => getSortedCourseOptions(referenceData?.courses ?? []), [referenceData?.courses]);
  const assignBatch =
    enrollmentScopeBatches.find((batch) => batch.batchId === assignBatchId) ??
    batches.find((batch) => batch.batchId === assignBatchId);
  const bulkCourseOptions = useMemo(() => {
    const courseIdsWithBatches = new Set([
      ...batches.map((batch) => batch.courseId),
      ...enrollmentScopeBatches.map((batch) => batch.courseId),
    ]);
    return sortedAssignCourses.filter((course) => courseIdsWithBatches.has(course.courseId));
  }, [batches, enrollmentScopeBatches, sortedAssignCourses]);
  const enrollmentBatchSource = enrollmentScopeBatches.length > 0 ? enrollmentScopeBatches : batches;
  const bulkCourseBatches = useMemo(
    () => enrollmentBatchSource.filter((batch) => !bulkCourseId || batch.courseId === bulkCourseId),
    [bulkCourseId, enrollmentBatchSource],
  );
  const distributeCenterIds = useMemo(
    () => [...new Set(bulkCourseBatches.map((batch) => batch.centerId))],
    [bulkCourseBatches],
  );
  const distributeBatches = useMemo(
    () =>
      bulkCourseBatches.filter((batch) => !distributeCenterId || batch.centerId === distributeCenterId),
    [bulkCourseBatches, distributeCenterId],
  );
  const distributeReadyCount = useMemo(
    () =>
      (distributePreview?.allocations ?? []).reduce((sum, { job }) => sum + (job && job.status !== "committed" ? job.validRows : 0), 0),
    [distributePreview],
  );
  const activeEnrollmentJob = enrollmentMode === "distribute"
    ? distributePreview?.allocations.find((allocation) => allocation.job?.enrollmentJobId === selectedDistributeJob?.enrollmentJobId)?.job ?? null
    : currentEnrollmentJob;
  const activeEnrollmentBatchId = enrollmentMode === "distribute"
    ? selectedDistributeJob?.batchId ?? ""
    : assignBatchId;
  const sortedAssignSectors = useMemo(
    () => [...(referenceData?.sectors ?? [])].sort((left, right) => left.name.localeCompare(right.name)),
    [referenceData?.sectors],
  );
  const assignSectorIdByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const sector of referenceData?.sectors ?? []) {
      map.set(sector.name, sector.sectorId);
    }
    return map;
  }, [referenceData?.sectors]);
  const filteredAssignCourses = useMemo(() => {
    if (!assignFilters.referenceSectorName) {
      return sortedAssignCourses;
    }
    const sectorId = assignSectorIdByName.get(assignFilters.referenceSectorName);
    if (!sectorId) {
      return sortedAssignCourses;
    }
    return sortedAssignCourses.filter((course) => course.sectorId === sectorId);
  }, [assignFilters.referenceSectorName, assignSectorIdByName, sortedAssignCourses]);
  const duplicateAssignCourseNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const course of filteredAssignCourses) {
      counts.set(course.courseName, (counts.get(course.courseName) ?? 0) + 1);
    }

    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name));
  }, [filteredAssignCourses]);
  const assignFilterDistrictOptions = useMemo(
    () => listCandidateDistrictsForState(assignFilters.state),
    [assignFilters.state],
  );
  const activeAssignFilterCount = useMemo(() => countActiveAssignFilters(assignFilters), [assignFilters]);
  const assignedCandidateIds = useMemo(
    () => new Set(selectedBatch?.batchId === assignBatchId ? selectedBatch.candidates.map((candidate) => candidate.candidateId) : []),
    [assignBatchId, selectedBatch],
  );
  const assignableCandidates = useMemo(
    () => assignCandidates.filter((candidate) => !assignedCandidateIds.has(candidate.candidateId)),
    [assignCandidates, assignedCandidateIds],
  );
  const activeSelectedCandidateIds = selectedCandidateIds.filter((candidateId) => !assignedCandidateIds.has(candidateId));
  const allAssignableSelected = assignableCandidates.length > 0 && assignableCandidates.every((candidate) => activeSelectedCandidateIds.includes(candidate.candidateId));
  const assignCandidatePageCount = Math.max(
    1,
    Math.ceil(assignCandidatePagination.total / assignCandidatePagination.pageSize),
  );

  const batchStats = useMemo(
    () => ({
      total: batches.length,
      synced: batches.filter((b) => isTrulySynced(b)).length,
      pending: batches.filter((b) => isBatchSyncPending(b)).length,
      attention: batches.filter((b) => batchNeedsAttention(b)).length,
    }),
    [batches],
  );

  const filteredBatches = useMemo(() => {
    const now = new Date();
    return batches.filter((batch) =>
      matchesBatchListFilters({ ...batch, courseName: resolveBatchCourseName(batch, courseMap) }, listFilters, now),
    );
  }, [batches, courseMap, listFilters]);

  // A stat card shows a count over every batch, so opening it clears the other filters.
  function applySyncFilter(sync: BatchSyncFilter) {
    setListFilters({ ...EMPTY_BATCH_LIST_FILTERS, sync });
  }

  function updateListFilters(patch: Partial<BatchListFilters>) {
    setListFilters((current) => ({ ...current, ...patch }));
  }

  useEffect(() => {
    clearLinkedFilterQuery();
  }, []);

  const unpushedBatches = useMemo(() => batches.filter((batch) => canEditBatch(batch) && !mayBeOnSidh(batch)), [batches]);

  // Pushes started in another tab, before a reload, or for several batches at once have no message of
  // their own, so the list keeps itself up to date until the last of them ends.
  const hasRunningPush = batches.some((batch) => [batch.syncState.batchSync, batch.syncState.enrollmentSync].some(isPushWaitingOrRunning));
  useEffect(() => {
    if (!hasRunningPush) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void mutateBatches().catch(() => undefined);
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [hasRunningPush, mutateBatches]);

  const selectedSharedSidhIds = useMemo(
    () => (selectedBatch ? findSharedSidhIdsInBatch(selectedBatch) : []),
    [selectedBatch],
  );
  const sharedSidhIdByLearner = useMemo(() => {
    const messages = new Map<string, string>();
    for (const group of selectedSharedSidhIds) {
      for (const learner of group.learners) {
        messages.set(
          learner.candidateId,
          describeSharedSidhIdForLearner(group.sidhCandidateId, group.learners.filter((other) => other.candidateId !== learner.candidateId)),
        );
      }
    }
    return messages;
  }, [selectedSharedSidhIds]);

  const rosterPaging = usePagedRows(selectedBatch?.candidates.length ?? 0);
  const removableCandidates = useMemo(
    () => (selectedBatch ? selectedBatch.candidates.filter((candidate) => canRemoveCandidate(selectedBatch, candidate)) : []),
    [selectedBatch],
  );

  function resetSectorCourseSelection() {
    setSelectedSectorId("");
    setSectorCourses([]);
    setIsLoadingSectorCourses(false);
  }

  function loadCoursesForSector(sectorId: string) {
    if (!sectorId) {
      setSectorCourses([]);
      return;
    }

    setIsLoadingSectorCourses(true);
    try {
      const courses = (referenceData?.courses ?? []).filter((course) => course.sectorId === sectorId);
      setSectorCourses(courses);
    } finally {
      setIsLoadingSectorCourses(false);
    }
  }

  function openCreateModal() {
    setBatchForm(createEmptyBatchForm(referenceData?.enums));
    resetSectorCourseSelection();

    const sectors = referenceData?.sectors ?? [];
    if (sectors.length === 1) {
      const sectorId = sectors[0]?.sectorId ?? "";
      setSelectedSectorId(sectorId);
      if (sectorId) {
        void loadCoursesForSector(sectorId);
      }
    }

    setShowCreateModal(true);
  }

  useEffect(() => {
    if (batchesPage?.items) {
      setBatches(batchesPage.items);
    }
  }, [batchesPage]);

  // What a push that ends minutes later needs to know about the page as it is then.
  useEffect(() => {
    batchesRef.current = batches;
    selectedBatchIdRef.current = selectedBatch?.batchId ?? null;
  }, [batches, selectedBatch]);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!batchesSwrError) {
      return;
    }

    toast.error(batchesSwrError instanceof ClientApiError ? batchesSwrError.message : "Unable to load batches");
  }, [batchesSwrError]);

  useEffect(() => {
    if (!referenceData) {
      return;
    }

    setBatchForm((current) => {
      const next = { ...current };

      if (!current.centerId && referenceData.trainingCenters.length === 1) {
        next.centerId = referenceData.trainingCenters[0]?.centerId ?? "";
      }

      if (!current.tpId && referenceData.sidhBatchContext?.tpId) {
        next.tpId = referenceData.sidhBatchContext.tpId;
      }

      return next;
    });
  }, [referenceData]);

  async function loadData() {
    try {
      await Promise.all([mutateBatches(), revalidateKeys(PORTAL_OPTIONS_KEY, "/api/v1/dashboard/summary")]);
    } catch (error) {
      toastApiProblem(error, "Unable to load batch details", "batch");
    }
  }

  async function refreshBatches() {
    try {
      await mutateBatches();
    } catch (error) {
      toastApiProblem(error, "Unable to refresh batches", "batch");
    }
  }

  function updateBatchForm(patch: Partial<BatchFormState>) {
    setBatchForm((current) => ({ ...current, ...patch }));
  }

  async function handleViewBatch(batchId: string, openModal = true) {
    setDetailLoadingId(batchId);

    try {
      const detail = await apiFetch<BatchDetail>(`/api/v1/batches/${batchId}`);
      setSelectedBatch(detail);
      if (openModal) {
        setShowDetailModal(true);
      }
    } catch (error) {
      toastApiProblem(error, "Unable to load batch details", "batch");
    } finally {
      setDetailLoadingId(null);
    }
  }

  function beginEnrollmentRequestScope() {
    enrollmentRequestGeneration.current += 1;
  }

  function isCurrentEnrollmentGeneration(generation: number) {
    return enrollmentRequestGeneration.current === generation;
  }

  function resetEnrollmentLoadingFlags() {
    setIsDownloadingEnrollmentWorkbook(false);
    setIsUploadingEnrollmentWorkbook(false);
    setIsCommittingEnrollment(false);
  }

  async function loadEnrollmentScopeBatches(courseId: string) {
    const requestId = enrollmentScopeRequestId.current + 1;
    enrollmentScopeRequestId.current = requestId;
    const items: BatchListItem[] = [];
    let page = 1;
    let total = Number.POSITIVE_INFINITY;

    try {
      while (items.length < total) {
        const params = new URLSearchParams({
          courseId,
          page: String(page),
          pageSize: "100",
        });
        const result = await apiFetch<PagedBatches>(`/api/v1/batches?${params.toString()}`);
        if (enrollmentScopeRequestId.current !== requestId) {
          return;
        }
        items.push(...result.items);
        total = result.total;
        if (result.items.length === 0) {
          break;
        }
        page += 1;
      }
      setEnrollmentScopeBatches(items);
    } catch (error) {
      if (enrollmentScopeRequestId.current === requestId) {
        toastApiProblem(error, "Unable to load batches for enrollment", "batch");
      }
    }
  }

  useEffect(() => {
    if (!showAssignModal || enrollmentMode === "manual" || !bulkCourseId) {
      return;
    }
    void loadEnrollmentScopeBatches(bulkCourseId);
  }, [bulkCourseId, enrollmentMode, showAssignModal]);

  function openAssignModal(batchId = "") {
    beginEnrollmentRequestScope();
    resetEnrollmentLoadingFlags();
    const initialBatch =
      enrollmentScopeBatches.find((batch) => batch.batchId === batchId) ??
      batches.find((batch) => batch.batchId === batchId);
    setAssignBatchId(batchId);
    setEnrollmentMode("manual");
    setBulkCourseId(initialBatch?.courseId ?? "");
    setBulkEnrollmentFile(null);
    setRetargetPrompt(null);
    setEnrollmentScopeBatches([]);
    setDistributeCenterId(initialBatch?.centerId ?? "");
    setDistributeBatchIds(batchId ? [batchId] : []);
    setDistributePreview(null);
    setSelectedDistributeJob(null);
    setIsDraggingEnrollmentWorkbook(false);
    setSelectedCandidateIds([]);
    setAssignCandidates([]);
    setAssignSearch("");
    setAssignFilters(EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS);
    setAssignCompletedCourse(DEFAULT_COMPLETED_COURSE_LIST_MODE);
    setAssignCandidatePagination({
      page: 1,
      pageSize: BATCH_ENROLLMENT_CANDIDATE_PAGE_SIZE,
      total: 0,
    });
    setIsLoadingCandidates(Boolean(batchId));
    setShowAdvancedAssignFilters(false);
    setCurrentEnrollmentJob(null);
    setEnrollmentRows([]);
    setEnrollmentRowStatusFilter("");
    setEnrollmentPagination({ page: 1, pageSize: 25, total: 0 });
    setShowAssignModal(true);
  }

  function updateAssignFilters(patch: Partial<BatchEnrollmentCandidateFilters>) {
    setSelectedCandidateIds([]);
    setAssignCandidatePagination((current) => ({ ...current, page: 1 }));
    setAssignFilters((current) => {
      const next = { ...current, ...patch };
      if (next.registeredFrom && next.registeredTo && next.registeredFrom > next.registeredTo) {
        toast.error("Registered from date must be on or before registered to date");
        return current;
      }
      return next;
    });
  }

  function updateAssignSearch(search: string) {
    setAssignSearch(search);
    setSelectedCandidateIds([]);
    setAssignCandidatePagination((current) => ({ ...current, page: 1 }));
  }

  function clearAssignFilters() {
    setAssignSearch("");
    setAssignFilters(EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS);
    setAssignCompletedCourse(DEFAULT_COMPLETED_COURSE_LIST_MODE);
    setSelectedCandidateIds([]);
    setAssignCandidates([]);
    setAssignCandidatePagination((current) => ({ ...current, page: 1, total: 0 }));
    if (assignBatchId) {
      setIsLoadingCandidates(true);
    }
  }

  function toggleAssignCompletedCourse() {
    setAssignCompletedCourse((current) => (current === "only" ? DEFAULT_COMPLETED_COURSE_LIST_MODE : "only"));
    setSelectedCandidateIds([]);
    setAssignCandidates([]);
    setAssignCandidatePagination((current) => ({ ...current, page: 1, total: 0 }));
    if (assignBatchId) {
      setIsLoadingCandidates(true);
    }
  }

  // Only whether the batch is there: depending on the list itself would load the learners again, and
  // drop the ones already picked, each time the list refreshes in the background.
  const hasAssignBatch = batches.some((item) => item.batchId === assignBatchId);
  const loadAssignableCandidates = useCallback(async (
    batchId: string,
    options: {
      clearSelection?: boolean;
      completedCourse?: CompletedCourseListMode;
      filters?: BatchEnrollmentCandidateFilters;
      page?: number;
      search?: string;
    } = {},
  ) => {
    if (!hasAssignBatch) {
      setAssignCandidates([]);
      setAssignCandidatePagination((current) => ({ ...current, page: 1, total: 0 }));
      setIsLoadingCandidates(false);
      return;
    }

    const requestId = assignCandidateRequestId.current + 1;
    assignCandidateRequestId.current = requestId;
    if (options.clearSelection) {
      setSelectedCandidateIds([]);
    }
    setIsLoadingCandidates(true);

    try {
      const params = buildBatchEnrollmentCandidateQuery({
        batchId,
        completedCourse: options.completedCourse ?? assignCompletedCourse,
        filters: options.filters ?? EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS,
        page: options.page ?? 1,
        pageSize: BATCH_ENROLLMENT_CANDIDATE_PAGE_SIZE,
        search: options.search ?? "",
      });
      const candidatePage = await apiFetch<PagedCandidates>(`/api/v1/candidates?${params.toString()}`);

      if (requestId !== assignCandidateRequestId.current) {
        return;
      }
      setAssignCandidates(candidatePage.items);
      setAssignCandidatePagination({
        page: candidatePage.page,
        pageSize: candidatePage.pageSize,
        total: candidatePage.total,
      });
    } catch (error) {
      if (requestId === assignCandidateRequestId.current) {
        toastApiProblem(error, "Unable to load eligible learners", "batch");
      }
    } finally {
      if (requestId === assignCandidateRequestId.current) {
        setIsLoadingCandidates(false);
      }
    }
  }, [assignCompletedCourse, hasAssignBatch]);

  useEffect(() => {
    if (
      !showAssignModal ||
      enrollmentMode !== "manual" ||
      !assignBatchId ||
      currentEnrollmentJob
    ) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      void loadAssignableCandidates(assignBatchId, {
        clearSelection: true,
        filters: assignFilters,
        page: 1,
        search: assignSearch,
      });
    }, 250);

    return () => {
      window.clearTimeout(timeoutId);
      assignCandidateRequestId.current += 1;
    };
  }, [
    assignBatchId,
    assignCompletedCourse,
    assignFilters,
    assignSearch,
    currentEnrollmentJob,
    enrollmentMode,
    loadAssignableCandidates,
    showAssignModal,
  ]);

  function loadAssignableCandidatePage(page: number) {
    if (!assignBatchId || page < 1 || page > assignCandidatePageCount) {
      return;
    }

    void loadAssignableCandidates(assignBatchId, {
      filters: assignFilters,
      page,
      search: assignSearch,
    });
  }

  async function loadEnrollmentRows(
    batchId: string,
    jobId: string,
    page = enrollmentPagination.page,
    pageSize = enrollmentPagination.pageSize,
    status = enrollmentRowStatusFilter,
  ) {
    const generation = enrollmentRequestGeneration.current;
    setIsLoadingEnrollmentRows(true);

    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (status) {
        params.set("status", status);
      }

      const rowPage = await apiFetch<PagedEnrollmentRows>(
        `/api/v1/batches/${batchId}/enrollment-jobs/${jobId}/rows?${params.toString()}`,
      );
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      setEnrollmentRows(rowPage.items);
      setEnrollmentPagination({ page: rowPage.page, pageSize: rowPage.pageSize, total: rowPage.total });
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toastApiProblem(error, "Unable to load staged enrollment rows", "batch");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsLoadingEnrollmentRows(false);
      }
    }
  }

  function resetStagedEnrollment() {
    beginEnrollmentRequestScope();
    setCurrentEnrollmentJob(null);
    setEnrollmentRows([]);
    setEnrollmentRowStatusFilter("");
    setEnrollmentPagination((current) => ({ ...current, page: 1, total: 0 }));
    setRetargetPrompt(null);
    setDistributePreview(null);
    setSelectedDistributeJob(null);
  }

  function selectEnrollmentMode(mode: EnrollmentMode) {
    setEnrollmentMode(mode);
    setBulkEnrollmentFile(null);
    setSelectedCandidateIds([]);
    if (mode !== "manual") {
      setAssignCompletedCourse(DEFAULT_COMPLETED_COURSE_LIST_MODE);
    }
    resetStagedEnrollment();

    if ((mode === "bulk" || mode === "distribute") && assignBatch) {
      setBulkCourseId(assignBatch.courseId);
      setDistributeCenterId(assignBatch.centerId);
      if (mode === "distribute") {
        setDistributeBatchIds(getClosedToLearnersReason(assignBatch) ? [] : [assignBatch.batchId]);
      }
    }
  }

  function selectEnrollmentBatch(batchId: string) {
    setAssignBatchId(batchId);
    setSelectedCandidateIds([]);
    setAssignCandidates([]);
    setAssignSearch("");
    setAssignFilters(EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS);
    setAssignCandidatePagination((current) => ({ ...current, page: 1, total: 0 }));
    setBulkEnrollmentFile(null);
    setRetargetPrompt(null);
    resetStagedEnrollment();

    if (!batchId) {
      return;
    }

    if (enrollmentMode === "bulk") {
      void handleViewBatch(batchId, false);
    }
  }

  async function parseEnrollmentFileError(response: Response, fallback: string) {
    const payload = (await response.json().catch(() => null)) as
      | { errorCode?: string; errors?: Array<{ field?: string; message?: string }>; message?: string }
      | null;
    const details = payload?.errors
      ?.filter((error) => error.field !== "canRetarget")
      .map((error) => error.message)
      .filter(Boolean)
      .join("; ");
    return {
      canRetarget: payload?.errors?.some((error) => error.field === "canRetarget" && error.message === "true") ?? false,
      errorCode: payload?.errorCode,
      message: [payload?.message ?? fallback, details].filter(Boolean).join(" — "),
    };
  }

  async function handleDownloadEnrollmentWorkbook() {
    if (!assignBatchId) {
      toast.error("Select a course and batch first");
      return;
    }

    const generation = enrollmentRequestGeneration.current;
    setIsDownloadingEnrollmentWorkbook(true);
    try {
      const params = new URLSearchParams();
      if (enrollmentMode === "manual" && assignCompletedCourse === "only") {
        params.set("completedCourse", "only");
      }
      const query = params.toString();
      const response = await fetch(
        `/api/v1/batches/${assignBatchId}/enrollment-jobs/template${query ? `?${query}` : ""}`,
        {
          credentials: "include",
        },
      );
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      if (!response.ok) {
        throw new ClientApiError(
          (await parseEnrollmentFileError(response, "Unable to download the learner list")).message,
          response.status,
        );
      }

      const blob = await response.blob();
      const fileName =
        response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        `batch_enrollment_${assignBatchId}.xlsx`;
      const eligibleCount = Number(response.headers.get("x-eligible-learner-count") ?? 0);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${eligibleCount} eligible learner${eligibleCount === 1 ? "" : "s"}`);
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toast.error(error instanceof Error ? error.message : "Unable to download the learner list");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsDownloadingEnrollmentWorkbook(false);
      }
    }
  }

  function selectBulkEnrollmentFile(file: File | null) {
    if (!file) {
      setBulkEnrollmentFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      toast.error("Upload the .xlsx learner list downloaded for this batch");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Enrollment workbook must not exceed 10 MB");
      return;
    }

    resetStagedEnrollment();
    setRetargetPrompt(null);
    setBulkEnrollmentFile(file);
  }

  async function handleUploadEnrollmentWorkbook(options: { retargetToSelectedBatch?: boolean } = {}) {
    if (!assignBatchId || !bulkEnrollmentFile) {
      toast.error("Select a batch and completed learner list");
      return;
    }

    const generation = enrollmentRequestGeneration.current;
    setIsUploadingEnrollmentWorkbook(true);
    try {
      const formData = new FormData();
      formData.set("file", bulkEnrollmentFile);
      if (options.retargetToSelectedBatch) {
        formData.set("retargetToSelectedBatch", "true");
      }
      const response = await fetch(`/api/v1/batches/${assignBatchId}/enrollment-jobs/import`, {
        body: formData,
        credentials: "include",
        method: "POST",
      });
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      if (!response.ok) {
        const parsedError = await parseEnrollmentFileError(response, "Unable to stage the uploaded learner list");
        if (parsedError.canRetarget && parsedError.errorCode === "BATCH_ENROLLMENT_WORKBOOK_MISMATCH") {
          setRetargetPrompt(parsedError.message);
          return;
        }
        throw new ClientApiError(parsedError.message, response.status);
      }

      const payload = (await response.json()) as { data: EnrollmentJobRecord };
      const job = payload.data;
      setRetargetPrompt(null);
      setDistributePreview(null);
      setSelectedDistributeJob(null);
      setCurrentEnrollmentJob(job);
      setEnrollmentRowStatusFilter("");
      setEnrollmentPagination((current) => ({ ...current, page: 1 }));
      await loadEnrollmentRows(assignBatchId, job.enrollmentJobId, 1, enrollmentPagination.pageSize, "");
      if (isCurrentEnrollmentGeneration(generation)) {
        toast.success(`${job.validRows} of ${job.totalRows} selected learners are ready to enroll`);
      }
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toast.error(error instanceof Error ? error.message : "Unable to stage the uploaded learner list");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsUploadingEnrollmentWorkbook(false);
      }
    }
  }

  async function handleDownloadDistributeWorkbook() {
    if (distributeBatchIds.length === 0) {
      toast.error("Select at least one batch to fill");
      return;
    }

    const generation = enrollmentRequestGeneration.current;
    setIsDownloadingEnrollmentWorkbook(true);
    try {
      const params = new URLSearchParams();
      for (const batchId of distributeBatchIds) {
        params.append("batchIds", batchId);
      }
      const response = await fetch(`/api/v1/batches/enrollment-distribute/template?${params.toString()}`, {
        credentials: "include",
      });
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      if (!response.ok) {
        throw new ClientApiError(
          (await parseEnrollmentFileError(response, "Unable to download the learner list")).message,
          response.status,
        );
      }

      const blob = await response.blob();
      const fileName =
        response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        "batch_enrollment_multi.xlsx";
      const eligibleCount = Number(response.headers.get("x-eligible-learner-count") ?? 0);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${eligibleCount} eligible learner${eligibleCount === 1 ? "" : "s"}`);
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toast.error(error instanceof Error ? error.message : "Unable to download the learner list");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsDownloadingEnrollmentWorkbook(false);
      }
    }
  }

  async function handleUploadDistributeWorkbook() {
    if (distributeBatchIds.length === 0 || !bulkEnrollmentFile) {
      toast.error("Select batches and the completed learner list");
      return;
    }

    const generation = enrollmentRequestGeneration.current;
    setIsUploadingEnrollmentWorkbook(true);
    try {
      const formData = new FormData();
      formData.set("file", bulkEnrollmentFile);
      formData.set("batchIds", JSON.stringify(distributeBatchIds));
      const response = await fetch("/api/v1/batches/enrollment-distribute/import", {
        body: formData,
        credentials: "include",
        method: "POST",
      });
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      if (!response.ok) {
        throw new ClientApiError(
          (await parseEnrollmentFileError(response, "Unable to stage the uploaded learner list")).message,
          response.status,
        );
      }

      const payload = (await response.json()) as { data: DistributePreview };
      setCurrentEnrollmentJob(null);
      setDistributePreview(payload.data);
      const firstJob = payload.data.allocations.find((allocation) => allocation.job)?.job;
      const firstBatchId = payload.data.allocations.find((allocation) => allocation.job)?.batchId;
      if (firstJob && firstBatchId) {
        setSelectedDistributeJob({ batchId: firstBatchId, enrollmentJobId: firstJob.enrollmentJobId });
        setEnrollmentRowStatusFilter("");
        setEnrollmentPagination((current) => ({ ...current, page: 1 }));
        await loadEnrollmentRows(firstBatchId, firstJob.enrollmentJobId, 1, enrollmentPagination.pageSize, "");
      }
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      const staged = payload.data.allocations.reduce((sum, allocation) => sum + (allocation.job?.validRows ?? 0), 0);
      toast.success(
        payload.data.leftoverCount > 0
          ? `${staged} learners are ready across selected batches. ${payload.data.leftoverCount} got no seat; the list shows who and why.`
          : `${staged} learners are ready across selected batches`,
      );
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toast.error(error instanceof Error ? error.message : "Unable to stage the uploaded learner list");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsUploadingEnrollmentWorkbook(false);
      }
    }
  }

  async function handleCommitDistributeEnrollment() {
    const jobs = (distributePreview?.allocations ?? [])
      .filter((allocation) => allocation.job && allocation.job.status !== "committed" && allocation.job.validRows > 0)
      .map((allocation) => ({
        batchId: allocation.batchId,
        enrollmentJobId: allocation.job!.enrollmentJobId,
      }));
    if (jobs.length === 0) {
      toast.error("No valid learners are ready to enroll");
      return;
    }

    const generation = enrollmentRequestGeneration.current;
    setIsCommittingEnrollment(true);
    try {
      const result = await apiFetch<{
        failed: Array<{ batchId: string; enrollmentJobId: string; message: string }>;
        jobs: EnrollmentJobRecord[];
      }>("/api/v1/batches/enrollment-distribute/commit", {
        body: JSON.stringify({ jobs }),
        method: "POST",
      });
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      const committedById = new Map(result.jobs.map((job) => [job.enrollmentJobId, job]));
      setDistributePreview((current) =>
        current
          ? {
              ...current,
              allocations: current.allocations.map((allocation) => ({
                ...allocation,
                job: allocation.job ? committedById.get(allocation.job.enrollmentJobId) ?? allocation.job : null,
              })),
            }
          : current,
      );
      const committedRows = result.jobs.reduce((sum, job) => sum + job.committedRows, 0);
      await mutateBatches();
      if (bulkCourseId) {
        void loadEnrollmentScopeBatches(bulkCourseId);
      }
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      if (result.failed.length === 0) {
        toast.success(`${committedRows} learner${committedRows === 1 ? "" : "s"} enrolled across ${result.jobs.length} batch${result.jobs.length === 1 ? "" : "es"}`);
      } else if (result.jobs.length > 0) {
        toast.warning(
          `${result.jobs.length} batch${result.jobs.length === 1 ? "" : "es"} enrolled. ${result.failed.length} failed: ${result.failed.map((item) => item.message).join("; ")}`,
        );
      } else {
        toast.error(result.failed.map((item) => item.message).join("; ") || "Unable to commit multi-batch enrollment");
      }
      if (selectedDistributeJob) {
        const committed = committedById.get(selectedDistributeJob.enrollmentJobId);
        if (committed) {
          await loadEnrollmentRows(
            selectedDistributeJob.batchId,
            committed.enrollmentJobId,
            enrollmentPagination.page,
            enrollmentPagination.pageSize,
            enrollmentRowStatusFilter,
          );
        }
      }
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toastApiProblem(error, "Unable to commit multi-batch enrollment", "enrollment");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsCommittingEnrollment(false);
      }
    }
  }

  async function handleCreateBatch() {
    const validationError = validateBatchForm();
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const schemeId = selectedSchemeId as string;

    setIsSaving(true);

    try {
      const batchCode = createGeneratedBatchCode(selectedCourse, batchForm.startDate);
      const batchName = batchForm.batchName.trim() || `${selectedCourse?.courseName} ${batchForm.startDate}`;
      const createdBatch = await apiFetch<BatchDetail>("/api/v1/batches", {
        body: JSON.stringify({
          assessmentDate: resolveAssessmentDate(batchForm.endDate, batchForm.assessmentDate),
          assessmentEligibilityThreshold: 70,
          assessmentMode: batchForm.assessmentMode,
          batchCode,
          batchName,
          batchSize: resolveFormBatchSize(batchForm.size),
          batchType: batchForm.batchType,
          categoryType: batchForm.categoryType,
          centerId: batchForm.centerId,
          courseId: batchForm.courseId,
          createdSource: batchForm.createdSource,
          endDate: batchForm.endDate,
          endTime: batchForm.endTime,
          fee: Number(batchForm.fee || selectedCourse?.price || 0),
          feePaidBy: batchForm.feePaidBy,
          schemeId,
          startDate: batchForm.startDate,
          startTime: batchForm.startTime,
          status: "draft",
          syncEnabled: true,
          tpId: batchForm.tpId,
          trainingHoursPerDay: Number(batchForm.trainingHoursPerDay || selectedCourse?.trainingPerDayHours || 8),
        }),
        method: "POST",
      });

      toast.success("Batch saved locally. Review details and push to SIDH when ready.");

      setBatchForm(createEmptyBatchForm(referenceData?.enums));
      resetSectorCourseSelection();
      setShowCreateModal(false);
      setBatches((current) => upsertBatchListItem(current, createdBatch));
      await handleViewBatch(createdBatch.batchId, true);
    } catch (error) {
      toastApiProblem(error, "Unable to create batch", "batch");
    } finally {
      setIsSaving(false);
    }
  }

  function validateBatchForm() {
    const schemeId = selectedSchemeId;

    if (!selectedSectorId) {
      return "Select a sector before choosing a course";
    }

    if (!batchForm.centerId || !batchForm.courseId || !batchForm.startDate || !batchForm.endDate || !batchForm.startTime || !batchForm.endTime) {
      return "Select a training center, course, start date, and end date before saving the batch";
    }

    if (!selectedCourse?.sidhCourseId && !selectedCourse?.courseCode) {
      return "Selected course is missing a SIDH course ID";
    }

    if (!selectedCenter?.sidhTcId) {
      return "Selected training center is missing an approved SIDH TC ID";
    }

    if (!selectedCenter.verifiedForSidh) {
      return "Verify the training center before preparing a SIDH batch";
    }

    if (!selectedProgram) {
      return "Selected course is not linked to a program with SIDH payload defaults";
    }

    if (!schemeId || !selectedScheme?.sidhSchemeId || !selectedScheme?.sidhSchemeReferenceId) {
      return "Selected course is not linked to a SIDH-ready scheme with both Scheme ID and Reference ID";
    }

    if (!batchForm.tpId.trim()) {
      return "Select a SIDH TP ID before saving the batch";
    }

    if (!batchForm.assessmentDate) {
      return "Set an assessment date before saving the batch";
    }

    if (batchForm.endDate && batchForm.assessmentDate < minimumAssessmentDate) {
      return `${MIN_ASSESSMENT_DATE_ERROR} (${minimumAssessmentDate})`;
    }

    const batchFee = Number(batchForm.fee || selectedCourse?.price || 0);
    if (!hasStatedBatchFee(batchForm.fee, selectedCourse?.price) || !isValidBatchFee(batchFee)) {
      return BATCH_FEE_MIN_ERROR;
    }

    return null;
  }

  function openEditModal(batchId: string) {
    const batch = batches.find((item) => item.batchId === batchId);
    if (batch && !canEditBatch(batch)) {
      toast.error("This batch can no longer be edited because it is synced or currently pushing to SIDH");
      return;
    }

    setEditingBatchId(batchId);
    setShowEditModal(true);

    void (async () => {
      try {
        const detail = await apiFetch<BatchDetail>(`/api/v1/batches/${batchId}`);
        setBatchForm(detailToForm(detail, referenceData?.enums));
        setSelectedBatch(detail);

        const course =
          (referenceData?.courses ?? []).find((item) => item.courseId === detail.courseId) ??
          courseMap.get(detail.courseId);
        const sectorId = course?.sectorId ?? "";
        setSelectedSectorId(sectorId);
        if (sectorId) {
          await loadCoursesForSector(sectorId);
        } else {
          setSectorCourses([]);
        }
      } catch (error) {
        toastApiProblem(error, "Unable to load batch for editing", "batch");
        setShowEditModal(false);
        setEditingBatchId(null);
      }
    })();
  }

  async function handleUpdateBatch() {
    if (!editingBatchId) {
      return;
    }

    const validationError = validateBatchForm();
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const schemeId = selectedSchemeId as string;
    setIsSaving(true);

    try {
      const updatedBatch = await apiFetch<BatchDetail>(`/api/v1/batches/${editingBatchId}`, {
        body: JSON.stringify({
          assessmentDate: resolveAssessmentDate(batchForm.endDate, batchForm.assessmentDate),
          assessmentMode: batchForm.assessmentMode,
          batchName: batchForm.batchName.trim() || `${selectedCourse?.courseName} ${batchForm.startDate}`,
          batchSize: resolveFormBatchSize(batchForm.size),
          batchType: batchForm.batchType,
          categoryType: batchForm.categoryType,
          centerId: batchForm.centerId,
          courseId: batchForm.courseId,
          createdSource: batchForm.createdSource,
          endDate: batchForm.endDate,
          endTime: batchForm.endTime,
          fee: Number(batchForm.fee || selectedCourse?.price || 0),
          feePaidBy: batchForm.feePaidBy,
          schemeId,
          startDate: batchForm.startDate,
          startTime: batchForm.startTime,
          syncEnabled: true,
          tpId: batchForm.tpId,
          trainingHoursPerDay: Number(batchForm.trainingHoursPerDay || selectedCourse?.trainingPerDayHours || 8),
        }),
        method: "PATCH",
      });

      toast.success("Batch updated. Push to SIDH when you are ready.");
      setShowEditModal(false);
      setEditingBatchId(null);
      setBatchForm(createEmptyBatchForm(referenceData?.enums));
      setSelectedBatch(updatedBatch);
      setBatches((current) => upsertBatchListItem(current, updatedBatch));
    } catch (error) {
      toastApiProblem(error, "Unable to update batch", "batch");
    } finally {
      setIsSaving(false);
    }
  }

  /** The page has moved on by the time a push ends, so this reads what is open now, not at the click. */
  async function refreshAfterPushChange(batchId: string) {
    await refreshBatches();
    if (selectedBatchIdRef.current !== batchId) {
      return;
    }
    const detail = await apiFetch<BatchDetail>(`/api/v1/batches/${batchId}`).catch(() => null);
    // Another batch may have been opened while this one was loading.
    if (detail && selectedBatchIdRef.current === batchId) {
      setSelectedBatch(detail);
    }
  }

  /** Shows a push until SIDH has answered for good. One follower per push, whatever is clicked. */
  async function followPushToSidh(kind: PushKind, batchId: string) {
    const key = `${kind}:${batchId}`;
    if (followedPushes.current.has(key)) {
      return;
    }
    followedPushes.current.add(key);

    const toastId = `push-${key}`;
    const batch = batchesRef.current.find((item) => item.batchId === batchId);
    const name = batch?.batchName ?? batch?.batchCode ?? "this batch";
    const working = kind === "batch" ? `Creating ${name} on NSDC_SIDH` : `Enrolling the learners of ${name} on NSDC_SIDH`;
    let shownStage: PushStage = "sending";
    toast.loading(working, { id: toastId });

    try {
      const result = await followPush<BatchSyncStatus>({
        getStatus: () => apiFetch<BatchSyncStatus>(`/api/v1/batches/${batchId}/status`),
        isActive: () => isMounted.current,
        // Signed out or no access: asking again cannot help.
        isTemporaryError: (error) => !(error instanceof ClientApiError && [401, 403, 404].includes(error.status)),
        kind,
        onProgress: (stage, elapsedMs) => {
          if (stage === "retrying") {
            toast.loading(`${working}: NSDC_SIDH did not answer properly`, {
              description: "It will be tried again by itself in a moment. You can leave this page.",
              id: toastId,
            });
          } else if (stage === "sending" && elapsedMs >= 20_000) {
            toast.loading(working, {
              description: `NSDC_SIDH is still working on it (${formatPushElapsed(elapsedMs)}). A full batch can take some minutes. You can leave this page.`,
              id: toastId,
            });
          }
          if (stage !== shownStage && (stage === "sending" || stage === "retrying")) {
            shownStage = stage;
            void refreshAfterPushChange(batchId);
          }
        },
      });

      if (result.outcome === "left") {
        toast.dismiss(toastId);
        return;
      }

      if (result.outcome === "done") {
        toast.success(
          kind === "batch" ? `${name} is on NSDC_SIDH. Batch ID: ${result.status.sidhBatchId}` : `The learners of ${name} are enrolled on NSDC_SIDH`,
          { description: undefined, duration: 8000, id: toastId },
        );
      } else if (result.outcome === "stopped") {
        const state = kind === "batch" ? result.status.batchSync : result.status.enrollmentSync;
        const explanation = explainSyncProblem({ area: kind, code: state.lastFailureCode, message: state.lastFailureMessage });
        toast.error(
          explanation?.title ?? (kind === "batch" ? `${name} was not created on NSDC_SIDH` : `The learners of ${name} were not enrolled on NSDC_SIDH`),
          { description: explanation?.fix ?? "Open the batch to see its status.", duration: 15000, id: toastId },
        );
      } else {
        toast.info(result.outcome === "unreachable" ? "The status of the push could not be loaded" : `${working} is taking longer than usual`, {
          description: "Nothing is lost: it carries on by itself. Refresh this page later to see how it ended.",
          duration: 15000,
          id: toastId,
        });
      }

      await refreshAfterPushChange(batchId);
      // The learners of a full batch are sent by themselves, a moment after the batch exists on SIDH.
      if (kind === "batch" && result.outcome === "done" && batch?.candidateCount) {
        for (let check = 0; check < 3 && isMounted.current; check += 1) {
          const status = await apiFetch<BatchSyncStatus>(`/api/v1/batches/${batchId}/status`).catch(() => null);
          if (status && status.enrollmentSync.status !== "not_synced") {
            void followPushToSidh("enrollment", batchId);
            break;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
      }
    } finally {
      followedPushes.current.delete(key);
    }
  }

  /** Asks the server to push a batch. False when the person decided to look at the portal first. */
  async function requestBatchPush(batchId: string) {
    const push = (confirmedNotOnSidh: boolean) =>
      apiFetch(`/api/v1/batches/${batchId}/sync`, {
        body: JSON.stringify({ confirmedNotOnSidh, forceResync: true }),
        method: "POST",
      });
    const name = batchesRef.current.find((item) => item.batchId === batchId)?.batchName ?? "this batch";
    const confirmNotOnPortal = () =>
      window.confirm(
        `NSDC_SIDH may already have "${name}": it gave no clear answer to an earlier push. Pushing again could create the batch twice, and NSDC_SIDH cannot delete batches.\n\n` +
          "First look for it on the NSDC_SIDH portal.\n" +
          "• If it is there: press Cancel, then use Link SIDH with its number.\n" +
          "• If it is not there: press OK to push it again.",
      );

    try {
      await push(false);
    } catch (error) {
      if (!(error instanceof ClientApiError) || error.code !== "SIDH_BATCH_CREATE_UNCONFIRMED") {
        throw error;
      }
      if (!confirmNotOnPortal()) {
        return false;
      }
      await push(true);
    }
    return true;
  }

  async function handlePushToSidh(batchId: string) {
    const batch = batches.find((item) => item.batchId === batchId) ?? selectedBatch;
    if (batch && !canPushBatch(batch) && !canRetryBatchSync(batch)) {
      toast.error("This batch is already synced or currently pushing to SIDH");
      return;
    }

    setSyncingBatchId(batchId);

    try {
      if (!(await requestBatchPush(batchId))) {
        return;
      }
      await refreshAfterPushChange(batchId);
      void followPushToSidh("batch", batchId);
    } catch (error) {
      toastApiProblem(error, "Unable to push batch to SIDH", "batch");
    } finally {
      setSyncingBatchId(null);
    }
  }

  async function handleRefreshSidhStatus(batchId: string) {
    setRefreshingStatusBatchId(batchId);

    try {
      const status = await apiFetch<{
        batchSync?: { remoteStatus?: string | null };
        sidhBatchId?: string | null;
      }>(`/api/v1/batches/${batchId}/status`, { method: "POST" });
      const label = formatSidhLifecycleLabel(status.batchSync?.remoteStatus) ?? "Active on SIDH";
      toast.success(`SIDH status refreshed: ${label}`);
      await refreshBatches();
      if (selectedBatch?.batchId === batchId) {
        await handleViewBatch(batchId, false);
      }
    } catch (error) {
      toastApiProblem(error, "Unable to refresh SIDH batch status", "batch");
    } finally {
      setRefreshingStatusBatchId(null);
    }
  }

  async function handleSaveAndPush() {
    if (!editingBatchId) {
      return;
    }

    const batchId = editingBatchId;
    const validationError = validateBatchForm();
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const schemeId = selectedSchemeId as string;
    setIsSaving(true);

    try {
      await apiFetch<BatchDetail>(`/api/v1/batches/${batchId}`, {
        body: JSON.stringify({
          assessmentDate: resolveAssessmentDate(batchForm.endDate, batchForm.assessmentDate),
          assessmentMode: batchForm.assessmentMode,
          batchName: batchForm.batchName.trim() || `${selectedCourse?.courseName} ${batchForm.startDate}`,
          batchSize: resolveFormBatchSize(batchForm.size),
          batchType: batchForm.batchType,
          categoryType: batchForm.categoryType,
          centerId: batchForm.centerId,
          courseId: batchForm.courseId,
          createdSource: batchForm.createdSource,
          endDate: batchForm.endDate,
          endTime: batchForm.endTime,
          fee: Number(batchForm.fee || selectedCourse?.price || 0),
          feePaidBy: batchForm.feePaidBy,
          schemeId,
          startDate: batchForm.startDate,
          startTime: batchForm.startTime,
          syncEnabled: true,
          tpId: batchForm.tpId,
          trainingHoursPerDay: Number(batchForm.trainingHoursPerDay || selectedCourse?.trainingPerDayHours || 8),
        }),
        method: "PATCH",
      });

      setShowEditModal(false);
      setEditingBatchId(null);
      setBatchForm(createEmptyBatchForm(referenceData?.enums));
      await refreshBatches();
      await handlePushToSidh(batchId);
    } catch (error) {
      toastApiProblem(error, "Unable to save batch before push", "batch");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleRetrySync(batchId: string) {
    setSyncingBatchId(batchId);

    try {
      if (!(await requestBatchPush(batchId))) {
        return;
      }
      await refreshAfterPushChange(batchId);
      void followPushToSidh("batch", batchId);
    } catch (error) {
      toastApiProblem(error, "Unable to queue SIDH retry", "batch");
    } finally {
      setSyncingBatchId(null);
    }
  }

  async function handleLinkSidhBatch(batchId: string) {
    const value = window.prompt("Enter the existing SIDH batch ID from Postman/SIDH (e.g. 3873236)");
    if (!value?.trim()) {
      return;
    }

    setSyncingBatchId(batchId);

    try {
      await apiFetch(`/api/v1/batches/${batchId}/link-sidh`, {
        body: JSON.stringify({ sidhBatchId: value.trim() }),
        method: "POST",
      });
      toast.success(`Batch linked to SIDH batch ID ${value.trim()}`);
      await refreshBatches();
      if (selectedBatch?.batchId === batchId) {
        await handleViewBatch(batchId, false);
      }
    } catch (error) {
      toastApiProblem(error, "Unable to link SIDH batch ID", "batch");
    } finally {
      setSyncingBatchId(null);
    }
  }

  async function handleRetryEnrollment(batchId: string) {
    const batch = selectedBatch?.batchId === batchId ? selectedBatch : null;
    const blockReason = batch ? getEnrollmentPushBlockReason(batch) : null;
    if (blockReason) {
      toast.error(blockReason, { duration: 12000 });
      return;
    }

    setSyncingEnrollmentBatchId(batchId);

    try {
      await apiFetch(`/api/v1/batches/${batchId}/enrollment-sync`, {
        body: JSON.stringify({ forceResync: true }),
        method: "POST",
      });
      await refreshAfterPushChange(batchId);
      void followPushToSidh("enrollment", batchId);
    } catch (error) {
      toastApiProblem(error, "Unable to push enrollments to SIDH", "enrollment");
    } finally {
      setSyncingEnrollmentBatchId(null);
    }
  }

  async function handleStageEnrollment() {
    if (!assignBatchId) {
      toast.error("Select a batch before enrolling learners");
      return;
    }

    if (activeSelectedCandidateIds.length === 0) {
      toast.error("Select at least one eligible learner");
      return;
    }

    setIsAssigningCandidates(true);

    try {
      const job = await apiFetch<EnrollmentJobRecord>(`/api/v1/batches/${assignBatchId}/enrollment-jobs`, {
        body: JSON.stringify({ candidateIds: activeSelectedCandidateIds }),
        method: "POST",
      });
      setCurrentEnrollmentJob(job);
      setEnrollmentRowStatusFilter("");
      setEnrollmentPagination((current) => ({ ...current, page: 1 }));
      await loadEnrollmentRows(assignBatchId, job.enrollmentJobId, 1, enrollmentPagination.pageSize, "");
      toast.success(`${job.validRows} of ${job.totalRows} selected learners are ready to enroll`);
    } catch (error) {
      toastApiProblem(error, "Unable to stage batch enrollment", "batch");
    } finally {
      setIsAssigningCandidates(false);
    }
  }

  async function handleCommitEnrollment() {
    if (!assignBatchId || !currentEnrollmentJob) {
      return;
    }

    const generation = enrollmentRequestGeneration.current;
    setIsCommittingEnrollment(true);

    try {
      const committedJob = await apiFetch<EnrollmentJobRecord>(
        `/api/v1/batches/${assignBatchId}/enrollment-jobs/${currentEnrollmentJob.enrollmentJobId}/commit`,
        { method: "POST" },
      );
      if (!isCurrentEnrollmentGeneration(generation)) {
        return;
      }
      setCurrentEnrollmentJob(committedJob);
      setSelectedCandidateIds([]);
      const updatedBatch = await apiFetch<BatchDetail>(`/api/v1/batches/${assignBatchId}`);
      setSelectedBatch(updatedBatch);
      setBatches((current) => upsertBatchListItem(current, updatedBatch));
      toast.success(`${committedJob.committedRows} learner${committedJob.committedRows === 1 ? "" : "s"} added to the batch`, {
        description: describeNextEnrollmentStep(updatedBatch),
      });
      if (isPushInProgress(updatedBatch.syncState.enrollmentSync)) {
        void followPushToSidh("enrollment", assignBatchId);
      }
      if (enrollmentMode === "manual") {
        await loadAssignableCandidates(assignBatchId, {
          clearSelection: true,
          filters: assignFilters,
          page: 1,
          search: assignSearch,
        });
      }
      await loadEnrollmentRows(
        assignBatchId,
        committedJob.enrollmentJobId,
        enrollmentPagination.page,
        enrollmentPagination.pageSize,
        enrollmentRowStatusFilter,
      );
    } catch (error) {
      if (isCurrentEnrollmentGeneration(generation)) {
        toastApiProblem(error, "Unable to commit batch enrollment", "enrollment");
      }
    } finally {
      if (isCurrentEnrollmentGeneration(generation)) {
        setIsCommittingEnrollment(false);
      }
    }
  }

  async function handleDeleteBatch(batchId: string) {
    const batch = batches.find((item) => item.batchId === batchId);
    if (batch && !canEditBatch(batch)) {
      toast.error("Only unpushed batches can be deleted");
      return;
    }

    const uncertain = Boolean(batch && mayBeOnSidh(batch));
    const question = uncertain
      ? "NSDC_SIDH may already have this batch: it gave no clear answer when it was pushed. If it is there and you delete it here, the app loses track of it.\n\n" +
        "First look for it on the NSDC_SIDH portal.\n" +
        "• If it is there: press Cancel, then use Link SIDH with its number.\n" +
        "• If it is not there: press OK to delete it here, with all of its learner assignments."
      : "Delete this local batch and all of its learner assignments?";
    if (!window.confirm(question)) {
      return;
    }

    setDeletingBatchId(batchId);

    try {
      await apiFetch(`/api/v1/batches/${batchId}${uncertain ? "?confirmedNotOnSidh=true" : ""}`, { method: "DELETE" });
      toast.success("Batch deleted");
      if (selectedBatch?.batchId === batchId) {
        setSelectedBatch(null);
        setShowDetailModal(false);
      }
      if (assignBatchId === batchId) {
        setAssignBatchId("");
      }
      setBatches((current) => removeBatchFromList(current, batchId));
    } catch (error) {
      toastApiProblem(error, "Unable to delete batch", "batch");
    } finally {
      setDeletingBatchId(null);
    }
  }

  async function handleDeleteAllUnpushedBatches() {
    if (unpushedBatches.length === 0) {
      toast.error("No unpushed batches to delete");
      return;
    }

    if (!window.confirm(`Delete all ${unpushedBatches.length} unpushed batch(es)? This cannot be undone.`)) {
      return;
    }

    setIsDeletingAllUnpushed(true);
    let deletedCount = 0;
    const reasons = new Set<string>();

    for (const batch of unpushedBatches) {
      try {
        await apiFetch(`/api/v1/batches/${batch.batchId}`, { method: "DELETE" });
        deletedCount += 1;
      } catch (error) {
        // Carry on with the others and say why at the end.
        reasons.add(`${batch.batchName ?? batch.batchCode}: ${error instanceof ClientApiError ? error.message : "could not be deleted"}`);
      }
    }

    setIsDeletingAllUnpushed(false);
    setSelectedBatch(null);
    setShowDetailModal(false);
    await refreshBatches();

    if (deletedCount === unpushedBatches.length) {
      toast.success(`Deleted ${deletedCount} unpushed batch(es)`);
    } else if (deletedCount > 0) {
      toast.warning(`Deleted ${deletedCount} of ${unpushedBatches.length} unpushed batch(es)`, { description: [...reasons].join("; "), duration: 15000 });
    } else {
      toast.error("Unable to delete unpushed batches", { description: [...reasons].join("; "), duration: 15000 });
    }
  }

  async function handleRemoveCandidate(batchId: string, candidateId: string) {
    if (!window.confirm("Remove this learner from the batch?")) {
      return;
    }

    setRemovingCandidateId(candidateId);

    try {
      const detail = await apiFetch<BatchDetail>(`/api/v1/batches/${batchId}/candidates/${candidateId}`, {
        method: "DELETE",
      });
      setSelectedBatch(detail);
      setBatches((current) => upsertBatchListItem(current, detail));
      toast.success("Learner removed from batch");
    } catch (error) {
      toastApiProblem(error, "Unable to remove learner from batch", "batch");
    } finally {
      setRemovingCandidateId(null);
    }
  }

  async function handleRemoveAllCandidates(batchId: string) {
    const batch = selectedBatch?.batchId === batchId ? selectedBatch : null;
    const removableCount =
      batch?.candidates.filter((candidate) => canRemoveCandidate(batch, candidate)).length ?? 0;

    if (removableCount === 0) {
      toast.error("No removable learners in this batch");
      return;
    }

    if (!window.confirm(`Remove ${removableCount} removable learner(s) from this batch?`)) {
      return;
    }

    setIsRemovingAllCandidates(true);

    try {
      const detail = await apiFetch<BatchDetail>(`/api/v1/batches/${batchId}/candidates`, {
        method: "DELETE",
      });
      setSelectedBatch(detail);
      setBatches((current) => upsertBatchListItem(current, detail));
      toast.success("Removable learners removed from batch");
    } catch (error) {
      toastApiProblem(error, "Unable to remove learners from batch", "batch");
    } finally {
      setIsRemovingAllCandidates(false);
    }
  }

  function getSyncTone(batch: BatchListItem) {
    const status = getEffectiveSyncStatus(batch);
    if (status === "synced") {
      return "emerald" as const;
    }
    if (status === "queued" || status === "processing") {
      return "sky" as const;
    }
    if (status === "manual_review" || status === "failed") {
      return "amber" as const;
    }
    return "slate" as const;
  }

  async function handleExportBatches() {
    setIsExportingBatches(true);
    try {
      await downloadBatchList();
    } catch (error) {
      toastApiProblem(error, "Unable to download the batch list", "batch");
    } finally {
      setIsExportingBatches(false);
    }
  }

  function getSyncLabel(batch: BatchListItem) {
    if (hasIncompleteSidhLink(batch)) {
      return "missing sidh id";
    }
    return getEffectiveSyncStatus(batch);
  }

  if (loadState.isInitialLoading) {
    return (
      <div className="flex flex-1 items-center justify-center bg-slate-100 py-24 text-slate-400">
        <IconLoader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  const createFormFields = (
    <>
      <div className="grid gap-x-5 gap-y-6 lg:grid-cols-2">
        <div className="space-y-2 lg:col-span-2">
          <Label htmlFor="batchName">Batch name</Label>
          <Input
            id="batchName"
            value={batchForm.batchName}
            onChange={(event) => updateBatchForm({ batchName: event.target.value })}
            placeholder={selectedCourse ? `${selectedCourse.courseName} ${batchForm.startDate || "YYYY-MM-DD"}` : "Batch display name"}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="centerId">Training center</Label>
          <FieldSelect id="centerId" value={batchForm.centerId} onChange={(value) => updateBatchForm({ centerId: value })}>
            <option value="">{(referenceData?.trainingCenters.length ?? 0) > 0 ? "Select center" : "No centers available"}</option>
            {(referenceData?.trainingCenters ?? []).map((center) => (
              <option key={center.centerId} value={center.centerId}>
                {center.centerName} ({center.centerCode}){center.sidhTcId ? ` · TC Id: ${center.sidhTcId}` : ""}
              </option>
            ))}
          </FieldSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="sectorId">Sector</Label>
          <FieldSelect
            id="sectorId"
            value={selectedSectorId}
            onChange={(value) => {
              setSelectedSectorId(value);
              updateBatchForm({ courseId: "" });
              void loadCoursesForSector(value);
            }}
          >
            <option value="">{(referenceData?.sectors.length ?? 0) > 0 ? "Select sector" : "No sectors available"}</option>
            {(referenceData?.sectors ?? []).map((sector) => (
              <option key={sector.sectorId} value={sector.sectorId}>
                {sector.name}
                {sector.code ? ` (${sector.code})` : ""}
              </option>
            ))}
          </FieldSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="courseId">Approved course</Label>
          <FieldSelect
            id="courseId"
            value={batchForm.courseId}
            disabled={!selectedSectorId || isLoadingSectorCourses}
            onChange={(value) => {
              const course = courseMap.get(value);
              if (!course) {
                updateBatchForm({ courseId: value });
                return;
              }
              const schemeIdForCourse = resolveBatchSchemeId(course.schemeIds, referenceData?.schemes ?? []);
              const scheme = schemeIdForCourse ? schemeMap.get(schemeIdForCourse) : undefined;
              const program = course.programIds[0] ? programMap.get(course.programIds[0]) : undefined;
              setBatchForm((current) =>
                applyMasterDataDefaults(
                  course,
                  program,
                  scheme,
                  referenceData?.sidhBatchContext,
                  current.startDate,
                  {
                    ...current,
                    courseId: value,
                  },
                  referenceData?.enums,
                ),
              );
            }}
          >
            <option value="">
              {!selectedSectorId
                ? "Select a sector first"
                : isLoadingSectorCourses
                  ? "Loading courses…"
                  : sectorCourses.length > 0
                    ? "Select course"
                    : "No approved courses in this sector"}
            </option>
            {sectorCourses.map((course) => (
              <option key={course.courseId} value={course.courseId}>
                {formatCourseOptionLabel(course)}
              </option>
            ))}
          </FieldSelect>
        </div>
        <ReadOnlyField label="NSDC_SIDH course ID" value={selectedCourse?.sidhCourseId || selectedCourse?.courseCode || ""} />
        <ReadOnlyField label="Training center ID" value={selectedCenter?.sidhTcId ?? ""} />
        <div className="space-y-2">
          <Label htmlFor="startDate">Start date</Label>
          <Input
            id="startDate"
            type="date"
            value={batchForm.startDate}
            onChange={(event) => {
              const nextStartDate = event.target.value;
              setBatchForm((current) => {
                if (!selectedCourse) {
                  return { ...current, startDate: nextStartDate };
                }
                return applyMasterDataDefaults(
                  selectedCourse,
                  selectedProgram,
                  selectedScheme,
                  referenceData?.sidhBatchContext,
                  nextStartDate,
                  { ...current, startDate: nextStartDate },
                  referenceData?.enums,
                );
              });
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="startTime">Start time</Label>
          <Input id="startTime" type="time" value={batchForm.startTime} onChange={(event) => updateBatchForm({ startTime: event.target.value })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="endDate">End date</Label>
          <Input
            id="endDate"
            type="date"
            value={batchForm.endDate}
            onChange={(event) => {
              const nextEndDate = event.target.value;
              updateBatchForm({
                assessmentDate: resolveAssessmentDate(nextEndDate, batchForm.assessmentDate),
                endDate: nextEndDate,
              });
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="endTime">End time</Label>
          <Input id="endTime" type="time" value={batchForm.endTime} onChange={(event) => updateBatchForm({ endTime: event.target.value })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="size">Batch size</Label>
          <Input
            id="size"
            min={1}
            max={MAX_BATCH_SIZE}
            type="number"
            value={batchForm.size}
            onChange={(event) => updateBatchForm({ size: event.target.value })}
            placeholder={String(DEFAULT_BATCH_SIZE)}
          />
          <p className="text-xs text-slate-500">
            Upload exactly this many learners (1–{MAX_BATCH_SIZE}). SIDH enrolls all of them in one request.
          </p>
          {Number(batchForm.size) > LARGEST_SIZE_ACCEPTED_BY_SIDH && Number(batchForm.size) <= MAX_BATCH_SIZE ? (
            <p className="text-xs text-amber-700">
              SIDH has accepted at most {LARGEST_SIZE_ACCEPTED_BY_SIDH} learners in one batch so far, and a batch cannot be deleted there. Go up in steps: try 150 first, then 300.
            </p>
          ) : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor="assessmentDate">Assessment date</Label>
          <Input
            id="assessmentDate"
            type="date"
            min={minimumAssessmentDate || undefined}
            value={batchForm.assessmentDate}
            disabled={!batchForm.endDate}
            onChange={(event) => {
              const nextAssessmentDate = event.target.value;
              if (!minimumAssessmentDate) {
                return;
              }

              updateBatchForm({
                assessmentDate: !nextAssessmentDate || nextAssessmentDate < minimumAssessmentDate
                  ? minimumAssessmentDate
                  : nextAssessmentDate,
              });
            }}
          />
          {minimumAssessmentDate ? (
            <p className="text-xs text-slate-500">
              Defaults to the next day after the batch end date. You can choose a later date, but not earlier than{" "}
              {minimumAssessmentDate}.
            </p>
          ) : (
            <p className="text-xs text-slate-500">Set the batch end date first to configure the assessment date.</p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="trainingHoursPerDay">Training hours / day</Label>
          <Input
            id="trainingHoursPerDay"
            min={1}
            max={24}
            type="number"
            value={batchForm.trainingHoursPerDay}
            onChange={(event) => updateBatchForm({ trainingHoursPerDay: event.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="fee">Batch fee (₹)</Label>
          <Input
            id="fee"
            min={0}
            placeholder="0 if learners pay nothing"
            type="number"
            value={batchForm.fee}
            onChange={(event) => updateBatchForm({ fee: event.target.value })}
          />
          <p className="text-xs text-slate-500">Sent to NSDC_SIDH with the batch and cannot be changed after the push.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="tpId">Training partner ID</Label>
          <FieldSelect id="tpId" value={batchForm.tpId} onChange={(value) => updateBatchForm({ tpId: value })}>
            <option value="">Select TP ID</option>
            {[...new Set([referenceData?.sidhBatchContext?.tpId, batchForm.tpId].filter(Boolean))].map((tpId) => (
              <option key={tpId} value={tpId}>
                {tpId}
              </option>
            ))}
          </FieldSelect>
        </div>
      </div>

      <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
        <h3 className="text-sm font-semibold text-slate-900">SIDH batch parameters</h3>
        <p className="mt-1 text-xs text-slate-500">These values are sent to the NSDC_SIDH portal when you push the batch.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="assessmentMode">Assessment mode</Label>
            <FieldSelect id="assessmentMode" value={batchForm.assessmentMode} onChange={(value) => updateBatchForm({ assessmentMode: value })}>
              {sidhFieldOptionLabels.assessmentMode.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </FieldSelect>
            {expectedAssessmentMode && batchForm.assessmentMode !== expectedAssessmentMode ? (
              <p role="alert" className="text-xs font-medium text-rose-700">
                {expectedAssessmentSource} &quot;{expectedAssessmentMode}&quot;. The mode is chosen when the course is created on
                NSDC_SIDH, and a batch sent with a different one is rejected. If the course really is &quot;{batchForm.assessmentMode}
                &quot; on NSDC_SIDH, set that on the course in Master data.{" "}
                <button
                  type="button"
                  className="underline"
                  onClick={() => updateBatchForm({ assessmentMode: expectedAssessmentMode })}
                >
                  Use {expectedAssessmentMode}
                </button>
              </p>
            ) : expectedAssessmentMode ? (
              <p className="text-xs text-slate-500">
                {expectedAssessmentSource} &quot;{expectedAssessmentMode}&quot;, as chosen when it was created on NSDC_SIDH.
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="batchType">Batch type</Label>
            <FieldSelect id="batchType" value={batchForm.batchType} onChange={(value) => updateBatchForm({ batchType: value })}>
              {sidhFieldOptionLabels.batchType.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </FieldSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="categoryType">Category type</Label>
            <FieldSelect id="categoryType" value={batchForm.categoryType} onChange={(value) => updateBatchForm({ categoryType: value })}>
              {sidhFieldOptionLabels.categoryType.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </FieldSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="feePaidBy">Fee paid by</Label>
            <FieldSelect id="feePaidBy" value={batchForm.feePaidBy} onChange={(value) => updateBatchForm({ feePaidBy: value })}>
              {sidhFieldOptionLabels.feePaidBy.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </FieldSelect>
          </div>
          <div className="space-y-2 lg:col-span-2">
            <Label htmlFor="createdSource">Created source</Label>
            <FieldSelect id="createdSource" value={batchForm.createdSource} onChange={(value) => updateBatchForm({ createdSource: value })}>
              {sidhFieldOptionLabels.createdSource.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </FieldSelect>
          </div>
        </div>
      </div>
      {sidhPayloadPreview ? (
        <details className="mt-4 rounded-xl border border-slate-200 bg-slate-50">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-slate-700">Preview NSDC_SIDH portal payload</summary>
          <div className="border-t border-slate-200 p-4">
            <SidhPayloadPreview payload={sidhPayloadPreview} />
          </div>
        </details>
      ) : null}
    </>
  );

  return (
    <div className="flex flex-1 flex-col gap-5 bg-slate-100 px-4 py-4 md:gap-6 md:px-8 md:py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-sky-600">Operations</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">{content.heading}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{content.description}</p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="button"
            disabled={loadState.isRefreshing}
            onClick={() => startTransition(() => void loadData())}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-sky-300 disabled:opacity-60 sm:w-auto"
          >
            <IconRefresh className={cn("h-4 w-4", loadState.isRefreshing && "animate-spin")} />
            Refresh
          </button>
          <button
            type="button"
            disabled={isExportingBatches || batches.length === 0}
            onClick={() => void handleExportBatches()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-sky-300 disabled:opacity-60 sm:w-auto"
          >
            {isExportingBatches ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconDownload className="h-4 w-4" />}
            Download all (Excel)
          </button>
          <button
            type="button"
            onClick={() => openAssignModal()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-sky-300 sm:w-auto"
          >
            <IconUserPlus className="h-4 w-4" />
            Enroll learners
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800 sm:w-auto"
          >
            <IconPlus className="h-4 w-4" />
            Create batch
          </button>
        </div>
      </div>

      <section className="rounded-3xl border border-sky-100 bg-sky-50/70 px-4 py-4 text-sm text-sky-950 sm:px-5">
        <p className="font-medium">SIDH batch workflow</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs sm:text-sm">
          <li>Create and save the batch locally.</li>
          <li>Review or edit the batch details and SIDH payload preview.</li>
          <li>Push the batch to SIDH and store the returned NSDC_SIDH batch ID.</li>
          <li>Enroll learners after the batch is synced.</li>
        </ol>
      </section>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard active={activeListFilterCount === 0} icon={<IconStack2 className="h-5 w-5" />} label="All batches" value={batchStats.total} onClick={() => applySyncFilter("")} />
        <StatCard active={syncFilter === "synced"} icon={<IconCalendar className="h-5 w-5" />} label="Synced" value={batchStats.synced} onClick={() => applySyncFilter("synced")} />
        <StatCard active={syncFilter === "pending"} icon={<IconLoader2 className="h-5 w-5" />} label="Pending sync" value={batchStats.pending} onClick={() => applySyncFilter("pending")} />
        <StatCard active={syncFilter === "attention"} icon={<IconRotateClockwise className="h-5 w-5" />} label="Needs attention" value={batchStats.attention} onClick={() => applySyncFilter("attention")} />
      </div>

      <section
        className={cn(
          "overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm transition-opacity",
          loadState.isRefreshing && "opacity-70",
        )}
      >
        <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Saved batches</h2>
              <p className="text-xs text-slate-500">View details, edit before push, push to SIDH, or enroll learners.</p>
            </div>
            {unpushedBatches.length > 0 ? (
              <button
                type="button"
                disabled={isDeletingAllUnpushed}
                onClick={() => void handleDeleteAllUnpushedBatches()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60 sm:w-auto"
              >
                {isDeletingAllUnpushed ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconTrash className="h-4 w-4" />}
                Delete all unpushed ({unpushedBatches.length})
              </button>
            ) : null}
          </div>
          <div className="mt-3 flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={listFilters.search}
                onChange={(event) => updateListFilters({ search: event.target.value })}
                placeholder="Search by batch name, code, course or SIDH batch ID"
                aria-label="Search batches"
                className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-sky-300 focus:ring-2 focus:ring-sky-100"
              />
            </div>
            <select
              aria-label="Batch status"
              value={listFilters.status}
              onChange={(event) => updateListFilters({ status: event.target.value })}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-sky-300"
            >
              <option value="">All batch statuses</option>
              {Object.entries(BATCH_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Learner enrollment on the NSDC_SIDH portal"
              value={listFilters.enrollmentStatus}
              onChange={(event) => updateListFilters({ enrollmentStatus: event.target.value as BatchEnrollmentStatus | "" })}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-sky-300"
            >
              <option value="">Any learner enrollment</option>
              {BATCH_ENROLLMENT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  Has learners: {BATCH_ENROLLMENT_STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </div>
          {activeListFilterCount > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>
                Showing {filteredBatches.length.toLocaleString()} of {batches.length.toLocaleString()} batches
              </span>
              {listFilters.upcomingAssessment ? (
                <button
                  type="button"
                  onClick={() => updateListFilters({ upcomingAssessment: false })}
                  className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-medium text-sky-800"
                >
                  Assessment in next 30 days
                  <IconX className="h-3 w-3" />
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setListFilters(EMPTY_BATCH_LIST_FILTERS)}
                className="font-medium text-sky-700 hover:underline"
              >
                Clear filters
              </button>
            </div>
          ) : null}
        </div>

        {filteredBatches.length === 0 ? (
          <div className="px-4 py-16 text-center text-sm text-slate-500 sm:px-5">
            {batches.length === 0 ? "No batches yet. Create your first batch to get started." : "No batches match this filter."}
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto xl:block">
              <table className="w-full min-w-[980px] text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/90 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="min-w-[10rem] px-4 py-3">Batch</th>
                    <th className="min-w-[9rem] px-4 py-3">Course</th>
                    <th className="min-w-[7rem] px-4 py-3">SIDH batch ID</th>
                    <th className="min-w-[6.5rem] px-4 py-3">Schedule</th>
                    <th className="min-w-[4rem] px-4 py-3">Size</th>
                    <th className="min-w-[6rem] px-4 py-3">Sync</th>
                    <th className="min-w-[12rem] px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBatches.map((batch) => {
                    const courseName = resolveBatchCourseName(batch, courseMap);
                    const courseExpired = isBatchCourseExpired(batch);
                    return (
                      <tr key={batch.batchId} className="hover:bg-slate-50/60">
                        <td className="min-w-0 px-4 py-3">
                          <p className="truncate font-medium text-slate-900" title={batch.batchName ?? batch.batchCode}>
                            {batch.batchName ?? batch.batchCode}
                          </p>
                          <p className="truncate text-xs text-slate-400">{batch.batchCode}</p>
                        </td>
                        <td className="min-w-0 px-4 py-3">
                          <p className="truncate text-slate-700" title={courseName ?? undefined}>{courseName ?? "—"}</p>
                          {courseExpired ? <p className="truncate text-[11px] text-slate-400">Course validity expired</p> : null}
                        </td>
                        <td className="px-4 py-3">
                          {batch.sidhBatchId ? (
                            <div className="flex flex-col items-start gap-1">
                              <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-800">
                                {batch.sidhBatchId}
                              </span>
                              <SidhLifecycleBadge remoteStatus={batch.syncState.batchSync.remoteStatus} />
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">Not pushed</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          <p>{formatDate(batch.startDate)}</p>
                          <p className="text-slate-400">to {formatDate(batch.endDate)}</p>
                        </td>
                        <td className="px-4 py-3 text-slate-700">{batch.candidateCount}/{batch.batchSize}</td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col items-start gap-1">
                            <StatusBadge tone={getSyncTone(batch)} value={getSyncLabel(batch)} />
                            <EnrollmentProgressBadge batch={batch} />
                            {describeBatchRowProblem(batch) ? (
                              <p className="max-w-[220px] text-[11px] leading-snug text-rose-700">{describeBatchRowProblem(batch)}</p>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <BatchActionsBar className="justify-end">
                            <BatchActionButton
                              disabled={detailLoadingId === batch.batchId}
                              icon={detailLoadingId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconEye className="h-3.5 w-3.5" />}
                              label="View"
                              onClick={() => void handleViewBatch(batch.batchId)}
                            />
                            {canEditBatch(batch) ? (
                              <BatchActionButton icon={<IconEdit className="h-3.5 w-3.5" />} label="Edit" onClick={() => openEditModal(batch.batchId)} />
                            ) : null}
                            {canPushBatch(batch) ? (
                              <BatchActionButton
                                disabled={syncingBatchId === batch.batchId}
                                icon={syncingBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconCloudUpload className="h-3.5 w-3.5" />}
                                label="Push"
                                onClick={() => void handlePushToSidh(batch.batchId)}
                                tone="primary"
                              />
                            ) : null}
                            {batch.sidhBatchId && !getClosedToLearnersReason(batch) ? (
                              <BatchActionButton icon={<IconUserPlus className="h-3.5 w-3.5" />} label="Enroll" onClick={() => openAssignModal(batch.batchId)} />
                            ) : null}
                            {batch.sidhBatchId ? (
                              <BatchActionButton
                                disabled={refreshingStatusBatchId === batch.batchId}
                                icon={refreshingStatusBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconRefresh className="h-3.5 w-3.5" />}
                                label="Refresh status"
                                onClick={() => void handleRefreshSidhStatus(batch.batchId)}
                              />
                            ) : null}
                            {canRetryBatchSync(batch) ? (
                              <BatchActionButton
                                disabled={syncingBatchId === batch.batchId}
                                icon={syncingBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconRotateClockwise className="h-3.5 w-3.5" />}
                                label="Retry"
                                onClick={() => void handleRetrySync(batch.batchId)}
                              />
                            ) : null}
                            {canLinkSidhBatch(batch) ? (
                              <BatchActionButton
                                disabled={syncingBatchId === batch.batchId}
                                icon={<IconLink className="h-3.5 w-3.5" />}
                                label="Link SIDH"
                                onClick={() => void handleLinkSidhBatch(batch.batchId)}
                              />
                            ) : null}
                            {canEditBatch(batch) ? (
                              <BatchActionButton
                                disabled={deletingBatchId === batch.batchId}
                                icon={deletingBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconTrash className="h-3.5 w-3.5" />}
                                label="Delete"
                                onClick={() => void handleDeleteBatch(batch.batchId)}
                                tone="danger"
                              />
                            ) : null}
                          </BatchActionsBar>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="space-y-2 p-3 xl:hidden">
              {filteredBatches.map((batch) => {
                const courseName = resolveBatchCourseName(batch, courseMap);
                return (
                  <div key={batch.batchId} className="rounded-2xl border border-slate-200 bg-white p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900">{batch.batchName ?? batch.batchCode}</p>
                        <p className="truncate text-xs text-slate-500">
                          {courseName ?? "—"}
                          {isBatchCourseExpired(batch) ? " · course validity expired" : ""}
                        </p>
                      </div>
                      <StatusBadge tone={getSyncTone(batch)} value={getSyncLabel(batch)} />
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {formatDate(batch.startDate)} – {formatDate(batch.endDate)} · {batch.candidateCount} learners ·{" "}
                      {batch.sidhBatchId ? `SIDH ${batch.sidhBatchId}` : "Not pushed"}
                    </p>
                    {batch.sidhBatchId || describeEnrollmentProgress(batch) ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {batch.sidhBatchId ? <SidhLifecycleBadge remoteStatus={batch.syncState.batchSync.remoteStatus} /> : null}
                        <EnrollmentProgressBadge batch={batch} />
                      </div>
                    ) : null}
                    {describeBatchRowProblem(batch) ? (
                      <p className="mt-1 text-[11px] leading-snug text-rose-700">{describeBatchRowProblem(batch)}</p>
                    ) : null}
                    <BatchActionsBar className="mt-2">
                      <BatchActionButton icon={<IconEye className="h-3.5 w-3.5" />} label="View" onClick={() => void handleViewBatch(batch.batchId)} />
                      {canEditBatch(batch) ? (
                        <BatchActionButton icon={<IconEdit className="h-3.5 w-3.5" />} label="Edit" onClick={() => openEditModal(batch.batchId)} />
                      ) : null}
                      {canPushBatch(batch) ? (
                        <BatchActionButton
                          disabled={syncingBatchId === batch.batchId}
                          icon={syncingBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconCloudUpload className="h-3.5 w-3.5" />}
                          label="Push"
                          onClick={() => void handlePushToSidh(batch.batchId)}
                          tone="primary"
                        />
                      ) : null}
                      {batch.sidhBatchId && !getClosedToLearnersReason(batch) ? (
                        <BatchActionButton icon={<IconUserPlus className="h-3.5 w-3.5" />} label="Enroll" onClick={() => openAssignModal(batch.batchId)} />
                      ) : null}
                      {batch.sidhBatchId ? (
                        <BatchActionButton
                          disabled={refreshingStatusBatchId === batch.batchId}
                          icon={refreshingStatusBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconRefresh className="h-3.5 w-3.5" />}
                          label="Refresh status"
                          onClick={() => void handleRefreshSidhStatus(batch.batchId)}
                        />
                      ) : null}
                      {canRetryBatchSync(batch) ? (
                        <BatchActionButton
                          disabled={syncingBatchId === batch.batchId}
                          icon={syncingBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconRotateClockwise className="h-3.5 w-3.5" />}
                          label="Retry"
                          onClick={() => void handleRetrySync(batch.batchId)}
                        />
                      ) : null}
                      {canLinkSidhBatch(batch) ? (
                        <BatchActionButton
                          disabled={syncingBatchId === batch.batchId}
                          icon={<IconLink className="h-3.5 w-3.5" />}
                          label="Link SIDH"
                          onClick={() => void handleLinkSidhBatch(batch.batchId)}
                        />
                      ) : null}
                      {canEditBatch(batch) ? (
                        <BatchActionButton
                          disabled={deletingBatchId === batch.batchId}
                          icon={deletingBatchId === batch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconTrash className="h-3.5 w-3.5" />}
                          label="Delete"
                          onClick={() => void handleDeleteBatch(batch.batchId)}
                          tone="danger"
                        />
                      ) : null}
                    </BatchActionsBar>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {showCreateModal ? (
        <BatchModal
          icon={<IconPlus className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title="Create batch"
          subtitle="Save locally first, review the SIDH payload, then push when ready."
          onClose={() => {
            resetSectorCourseSelection();
            setShowCreateModal(false);
          }}
          wide
        >
          {createFormFields}
          <div className="mt-5 flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:flex-wrap sm:justify-end">
            <button
              type="button"
              onClick={() => {
                resetSectorCourseSelection();
                setShowCreateModal(false);
              }}
              className="w-full rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 sm:w-auto"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleCreateBatch()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto"
            >
              {isSaving ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconPlus className="h-4 w-4" />}
              Save locally
            </button>
          </div>
        </BatchModal>
      ) : null}

      {showEditModal && editingBatchId ? (
        <BatchModal
          icon={<IconEdit className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title="Edit batch"
          subtitle="Update batch details and SIDH parameters before pushing to the NSDC_SIDH portal."
          onClose={() => {
            setShowEditModal(false);
            setEditingBatchId(null);
            setBatchForm(createEmptyBatchForm(referenceData?.enums));
            resetSectorCourseSelection();
          }}
          wide
        >
          {createFormFields}
          <div className="mt-5 flex flex-col gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:flex-wrap sm:justify-end">
            <button
              type="button"
              onClick={() => {
                setShowEditModal(false);
                setEditingBatchId(null);
                setBatchForm(createEmptyBatchForm(referenceData?.enums));
                resetSectorCourseSelection();
              }}
              className="w-full rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 sm:w-auto"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleUpdateBatch()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto"
            >
              {isSaving ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconEdit className="h-4 w-4" />}
              Save changes
            </button>
            <button
              type="button"
              disabled={isSaving || syncingBatchId === editingBatchId}
              onClick={() => void handleSaveAndPush()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto"
            >
              {syncingBatchId === editingBatchId ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCloudUpload className="h-4 w-4" />}
              Save & push to SIDH
            </button>
          </div>
        </BatchModal>
      ) : null}

      {showDetailModal && selectedBatch ? (
        <BatchModal
          icon={<IconStack2 className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title={selectedBatch.batchName ?? selectedBatch.batchCode}
          subtitle={`${selectedBatch.candidateCount} of ${selectedBatch.batchSize} learners · ${selectedBatch.batchCode}`}
          onClose={() => {
            setShowDetailModal(false);
          }}
          wide
        >
          <div className="mb-4 space-y-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">SIDH batch ID</p>
              {selectedBatch.sidhBatchId ? (
                <>
                  <p className="mt-1 break-all font-mono text-lg font-bold text-emerald-800">{selectedBatch.sidhBatchId}</p>
                  <div className="mt-2">
                    <SidhLifecycleBadge remoteStatus={selectedBatch.syncState.batchSync.remoteStatus} />
                  </div>
                </>
              ) : hasIncompleteSidhLink(selectedBatch) ? (
                <p className="mt-1 text-sm text-amber-700">
                  Sync marked complete but no SIDH batch ID was saved. Use <span className="font-semibold">Link SIDH ID</span> and
                  enter the ID from Postman (e.g. 3873236).
                </p>
              ) : (
                <p className="mt-1 text-sm text-amber-700">Not pushed yet. Edit the batch and push to SIDH to receive the NSDC_SIDH batch ID.</p>
              )}
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <StatusBadge tone={getSyncTone(selectedBatch)} value={getSyncLabel(selectedBatch)} />
              <BatchActionsBar className="sm:ml-auto sm:justify-end">
                {canEditBatch(selectedBatch) ? (
                  <BatchActionButton
                    icon={<IconEdit className="h-3.5 w-3.5" />}
                    label="Edit"
                    onClick={() => {
                      setShowDetailModal(false);
                      openEditModal(selectedBatch.batchId);
                    }}
                  />
                ) : null}
                {canPushBatch(selectedBatch) ? (
                  <BatchActionButton
                    disabled={syncingBatchId === selectedBatch.batchId}
                    icon={syncingBatchId === selectedBatch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconCloudUpload className="h-3.5 w-3.5" />}
                    label="Push to SIDH"
                    onClick={() => void handlePushToSidh(selectedBatch.batchId)}
                    tone="primary"
                  />
                ) : null}
                {selectedBatch.sidhBatchId && !getClosedToLearnersReason(selectedBatch) ? (
                  <BatchActionButton
                    icon={<IconUserPlus className="h-3.5 w-3.5" />}
                    label="Enroll learners"
                    onClick={() => {
                      setShowDetailModal(false);
                      openAssignModal(selectedBatch.batchId);
                    }}
                    tone="primary"
                  />
                ) : null}
                {canPushEnrollments(selectedBatch) ? (
                  <BatchActionButton
                    disabled={syncingEnrollmentBatchId === selectedBatch.batchId}
                    icon={syncingEnrollmentBatchId === selectedBatch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconCloudUpload className="h-3.5 w-3.5" />}
                    label="Push enrollments to SIDH"
                    onClick={() => void handleRetryEnrollment(selectedBatch.batchId)}
                    tone="primary"
                  />
                ) : null}
                {selectedBatch.sidhBatchId ? (
                  <BatchActionButton
                    disabled={refreshingStatusBatchId === selectedBatch.batchId}
                    icon={refreshingStatusBatchId === selectedBatch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconRefresh className="h-3.5 w-3.5" />}
                    label="Refresh status"
                    onClick={() => void handleRefreshSidhStatus(selectedBatch.batchId)}
                  />
                ) : null}
                {canRetryBatchSync(selectedBatch) ? (
                  <BatchActionButton
                    disabled={syncingBatchId === selectedBatch.batchId}
                    icon={syncingBatchId === selectedBatch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconRotateClockwise className="h-3.5 w-3.5" />}
                    label="Retry push"
                    onClick={() => void handleRetrySync(selectedBatch.batchId)}
                  />
                ) : null}
                {canLinkSidhBatch(selectedBatch) ? (
                  <BatchActionButton
                    disabled={syncingBatchId === selectedBatch.batchId}
                    icon={<IconLink className="h-3.5 w-3.5" />}
                    label="Link SIDH ID"
                    onClick={() => void handleLinkSidhBatch(selectedBatch.batchId)}
                  />
                ) : null}
                {canEditBatch(selectedBatch) ? (
                  <BatchActionButton
                    disabled={deletingBatchId === selectedBatch.batchId}
                    icon={deletingBatchId === selectedBatch.batchId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconTrash className="h-3.5 w-3.5" />}
                    label="Delete batch"
                    onClick={() => void handleDeleteBatch(selectedBatch.batchId)}
                    tone="danger"
                  />
                ) : null}
              </BatchActionsBar>
            </div>
          </div>
          {selectedSharedSidhIds.length > 0 ? (
            <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-900">
              <p className="font-semibold">Two learners in this batch have the same NSDC_SIDH ID</p>
              <p className="mt-1 text-slate-700">{describeSharedSidhIdsInBatch(selectedSharedSidhIds, selectedBatch.batchSize)}</p>
              <p className="mt-1 text-xs text-slate-500">
                The learners are marked below. Use Remove on the extra row and add another learner so the batch is full again. If they
                really are two different people, ask the NSDC_SIDH helpdesk to give the second person their own ID.
              </p>
            </div>
          ) : null}
          {selectedBatch.syncState.batchSync.lastFailureMessage || selectedBatch.syncState.batchSync.lastFailureCode ? (
            <div className="mb-4">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Batch push to NSDC_SIDH</p>
              <SyncProblemNotice
                area="batch"
                code={selectedBatch.syncState.batchSync.lastFailureCode}
                message={selectedBatch.syncState.batchSync.lastFailureMessage}
              />
            </div>
          ) : null}
          {selectedBatch.syncState.enrollmentSync.lastFailureMessage || selectedBatch.syncState.enrollmentSync.lastFailureCode ? (
            <div className="mb-4">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Learner enrollment on NSDC_SIDH</p>
              <SyncProblemNotice
                area="enrollment"
                code={selectedBatch.syncState.enrollmentSync.lastFailureCode}
                message={selectedBatch.syncState.enrollmentSync.lastFailureMessage}
              />
            </div>
          ) : null}
          {selectedBatch.candidates.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500">No learners enrolled yet.</p>
          ) : (
            <>
              {removableCandidates.length > 0 ? (
                <div className="mb-3 flex justify-end">
                  <button
                    type="button"
                    disabled={isRemovingAllCandidates}
                    onClick={() => void handleRemoveAllCandidates(selectedBatch.batchId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                  >
                    {isRemovingAllCandidates ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconTrash className="h-3.5 w-3.5" />}
                    Delete all removable ({removableCandidates.length})
                  </button>
                </div>
              ) : null}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="px-3 py-2">Learner</th>
                      <th className="px-3 py-2">Mobile</th>
                      <th className="px-3 py-2">NSDC_SIDH ID</th>
                      <th className="px-3 py-2">Enrollment</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedBatch.candidates.slice(rosterPaging.start, rosterPaging.end).map((candidate) => (
                      <tr key={candidate.batchCandidateId}>
                        <td className="px-3 py-2.5 font-medium text-slate-900">{candidate.candidateName ?? candidate.candidateId}</td>
                        <td className="px-3 py-2.5 text-slate-600">{candidate.candidateMobileNumber ?? "—"}</td>
                        <td className="px-3 py-2.5 text-slate-600">{candidate.sidhCandidateId ?? "—"}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-col gap-1">
                            <StatusBadge
                              tone={candidate.enrollmentStatus === "synced" ? "emerald" : candidate.enrollmentStatus === "failed" ? "rose" : "amber"}
                              value={
                                isBatchEnrollmentStatus(candidate.enrollmentStatus)
                                  ? BATCH_ENROLLMENT_STATUS_LABELS[candidate.enrollmentStatus]
                                  : candidate.enrollmentStatus
                              }
                            />
                            {sharedSidhIdByLearner.get(candidate.candidateId) ? (
                              <p className="max-w-[260px] text-xs font-medium text-rose-700">
                                {sharedSidhIdByLearner.get(candidate.candidateId)}
                              </p>
                            ) : candidate.enrollmentStatus !== "synced" &&
                              candidate.lastEnrollmentFailureMessage &&
                              // The batch-level notice already explains a problem shared by the whole roster.
                              candidate.lastEnrollmentFailureMessage !== selectedBatch.syncState.enrollmentSync.lastFailureMessage ? (
                              <SyncProblemNotice
                                area="enrollment"
                                code={candidate.lastEnrollmentFailureCode}
                                message={candidate.lastEnrollmentFailureMessage}
                                variant="inline"
                              />
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {canRemoveCandidate(selectedBatch, candidate) ? (
                            <div className="flex justify-end">
                              <BatchActionButton
                                disabled={removingCandidateId === candidate.candidateId}
                                icon={removingCandidateId === candidate.candidateId ? <IconLoader2 className="h-3.5 w-3.5 animate-spin" /> : <IconTrash className="h-3.5 w-3.5" />}
                                label="Remove"
                                onClick={() => void handleRemoveCandidate(selectedBatch.batchId, candidate.candidateId)}
                                tone="danger"
                              />
                            </div>
                          ) : (
                            <p className="text-right text-xs text-slate-400">
                              {isEnrolledOnSidh(candidate) ? "Enrolled in SIDH" : "Being sent to SIDH"}
                            </p>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <TablePager paging={rosterPaging} />
              </div>
            </>
          )}
        </BatchModal>
      ) : null}

      {showAssignModal ? (
        <BatchModal
          icon={<IconUsers className="h-5 w-5 text-sky-600" />}
          iconBg="bg-sky-50"
          title="Enroll learners"
          subtitle="Choose learners manually, upload one batch list, or fill many same-center batches from one Excel file."
          onClose={() => {
            beginEnrollmentRequestScope();
            resetEnrollmentLoadingFlags();
            setShowAssignModal(false);
          }}
          wide
        >
          <div className="space-y-4">
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-1">
              {(
                [
                  { label: "Manual selection", mode: "manual" },
                  { label: "Bulk upload", mode: "bulk" },
                  { label: "Fill multiple batches", mode: "distribute" },
                ] as const
              ).map((item) => (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => selectEnrollmentMode(item.mode)}
                  className={cn(
                    "rounded-lg px-4 py-2 text-sm font-semibold transition",
                    enrollmentMode === item.mode
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-500 hover:text-slate-800",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className={cn("grid gap-3 sm:items-end", enrollmentMode === "manual" ? "sm:grid-cols-[minmax(0,1fr)_auto_auto]" : "sm:grid-cols-2")}>
              {enrollmentMode !== "manual" ? (
                <div className="space-y-2">
                  <Label htmlFor="bulkCourseId">Course</Label>
                  <FieldSelect
                    id="bulkCourseId"
                    value={bulkCourseId}
                    onChange={(value) => {
                      setBulkCourseId(value);
                      setAssignBatchId("");
                      setDistributeCenterId("");
                      setDistributeBatchIds([]);
                      setBulkEnrollmentFile(null);
                      setSelectedCandidateIds([]);
                      setAssignCandidates([]);
                      resetStagedEnrollment();
                    }}
                  >
                    <option value="">Select course</option>
                    {bulkCourseOptions.map((course) => (
                      <option key={course.courseId} value={course.courseId}>
                        {formatCourseOptionLabel(course)}
                      </option>
                    ))}
                  </FieldSelect>
                </div>
              ) : null}

              {enrollmentMode === "distribute" ? (
                <div className="space-y-2">
                  <Label htmlFor="distributeCenterId">Training center</Label>
                  <FieldSelect
                    id="distributeCenterId"
                    value={distributeCenterId}
                    onChange={(value) => {
                      setDistributeCenterId(value);
                      setDistributeBatchIds([]);
                      setBulkEnrollmentFile(null);
                      resetStagedEnrollment();
                    }}
                    disabled={!bulkCourseId}
                  >
                    <option value="">{bulkCourseId ? "Select training center" : "Select course first"}</option>
                    {distributeCenterIds.map((centerId) => (
                      <option key={centerId} value={centerId}>
                        {centerMap.get(centerId)?.centerName ?? centerId}
                      </option>
                    ))}
                  </FieldSelect>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="assignBatchId">Batch</Label>
                  <FieldSelect
                    id="assignBatchId"
                    value={assignBatchId}
                    onChange={selectEnrollmentBatch}
                    disabled={enrollmentMode === "bulk" && !bulkCourseId}
                  >
                    <option value="">{enrollmentMode === "bulk" && !bulkCourseId ? "Select course first" : "Select batch"}</option>
                    {(enrollmentMode === "bulk" ? bulkCourseBatches : batches).map((batch) => (
                      <option key={batch.batchId} value={batch.batchId} disabled={Boolean(getClosedToLearnersReason(batch))}>
                        {formatBatchOptionLabel(batch)}
                      </option>
                    ))}
                  </FieldSelect>
                </div>
              )}
              {enrollmentMode === "manual" ? (
                <button
                  type="button"
                  disabled={!assignBatchId || activeSelectedCandidateIds.length === 0 || isAssigningCandidates || Boolean(currentEnrollmentJob)}
                  onClick={() => void handleStageEnrollment()}
                  className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto"
                >
                  {isAssigningCandidates ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconUserPlus className="h-4 w-4" />}
                  Stage {activeSelectedCandidateIds.length > 0 ? activeSelectedCandidateIds.length : ""} selected
                </button>
              ) : null}
              {enrollmentMode === "distribute" && distributePreview ? (
                <button
                  type="button"
                  disabled={isCommittingEnrollment || distributeReadyCount === 0 || distributePreview.allocations.every((allocation) => allocation.job?.status === "committed")}
                  onClick={() => void handleCommitDistributeEnrollment()}
                  className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 text-sm font-semibold text-emerald-700 disabled:opacity-60 sm:w-auto"
                >
                  {isCommittingEnrollment ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCircleCheck className="h-4 w-4" />}
                  Enroll {distributeReadyCount} ready
                </button>
              ) : enrollmentMode !== "distribute" && currentEnrollmentJob ? (
                <button
                  type="button"
                  disabled={isCommittingEnrollment || currentEnrollmentJob.status === "committed" || currentEnrollmentJob.validRows === 0}
                  onClick={() => void handleCommitEnrollment()}
                  className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 text-sm font-semibold text-emerald-700 disabled:opacity-60 sm:w-auto"
                >
                  {isCommittingEnrollment ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCircleCheck className="h-4 w-4" />}
                  Enroll {currentEnrollmentJob.validRows} ready
                </button>
              ) : null}
            </div>

            {enrollmentMode !== "distribute" && assignBatch && getClosedToLearnersReason(assignBatch) ? (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
                {getClosedToLearnersReason(assignBatch)?.text}
              </p>
            ) : null}

            {enrollmentMode === "bulk" && assignBatch ? (
              <div className="grid gap-2 rounded-2xl border border-sky-100 bg-sky-50/60 p-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <p className="text-xs font-medium text-slate-500">Course</p>
                  <p className="mt-0.5 font-semibold text-slate-900">{resolveBatchCourseName(assignBatch, courseMap) ?? assignBatch.courseId}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">Training center</p>
                  <p className="mt-0.5 font-semibold text-slate-900">{centerMap.get(assignBatch.centerId)?.centerName ?? assignBatch.centerId}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">Schedule</p>
                  <p className="mt-0.5 font-semibold text-slate-900">{formatDate(assignBatch.startDate)} – {formatDate(assignBatch.endDate)}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">Remaining capacity</p>
                  <p className="mt-0.5 font-semibold text-slate-900">{Math.max(assignBatch.batchSize - assignBatch.candidateCount, 0)} of {assignBatch.batchSize}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">Batch code</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900">{assignBatch.batchCode}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">SIDH batch ID</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900">{assignBatch.sidhBatchId ?? "Not pushed"}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">Internal batch ID</p>
                  <p className="mt-0.5 break-all font-mono text-xs font-semibold text-slate-900">{assignBatch.batchId}</p>
                </div>
              </div>
            ) : null}

            {enrollmentMode === "distribute" && distributeCenterId ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-sm font-semibold text-slate-900">Batches to fill</p>
                <p className="mt-1 text-xs text-slate-500">
                  Select batches in the order they should be filled. Remaining seats are used first, usually 80 per batch.
                </p>
                <div className="mt-3 max-h-56 space-y-2 overflow-y-auto">
                  {distributeBatches.length === 0 ? (
                    <p className="text-sm text-slate-500">No batches found for this course and center.</p>
                  ) : (
                    distributeBatches.map((batch) => {
                      const checked = distributeBatchIds.includes(batch.batchId);
                      const remaining = Math.max(batch.batchSize - batch.candidateCount, 0);
                      const closed = getClosedToLearnersReason(batch);
                      return (
                        <label
                          key={batch.batchId}
                          className={cn(
                            "flex items-start gap-3 rounded-xl border border-slate-100 px-3 py-2.5 text-sm hover:bg-slate-50",
                            closed && !checked && "opacity-60",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            // A batch that closed after it was picked can still be taken out again.
                            disabled={Boolean(closed) && !checked}
                            onChange={(event) => {
                              const selected = event.target.checked;
                              setDistributeBatchIds((current) =>
                                selected
                                  ? current.includes(batch.batchId) ? current : [...current, batch.batchId]
                                  : current.filter((id) => id !== batch.batchId),
                              );
                              setBulkEnrollmentFile(null);
                              resetStagedEnrollment();
                            }}
                            className="mt-1"
                          />
                          <span className="min-w-0">
                            <span className="block font-medium text-slate-900">{formatBatchEnrollmentLabel(batch)}</span>
                            <span className="block text-xs text-slate-500">
                              {remaining} of {batch.batchSize} remaining
                              {batch.sidhBatchId ? ` · SIDH ${batch.sidhBatchId}` : " · not pushed"}
                              {closed ? ` · ${closed.label}` : ""}
                              {checked ? ` · fill order ${distributeBatchIds.indexOf(batch.batchId) + 1}` : ""}
                            </span>
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            ) : null}

            {enrollmentMode === "manual" ? (
              <>
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
              <div className="relative flex-1">
                <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  className="h-10 pl-9"
                  placeholder="Search learners…"
                  value={assignSearch}
                  onChange={(event) => updateAssignSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && assignBatchId) {
                      void loadAssignableCandidates(assignBatchId, {
                        clearSelection: true,
                        filters: assignFilters,
                        page: 1,
                        search: assignSearch,
                      });
                    }
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={toggleAssignCompletedCourse}
                  className={cn(
                    "inline-flex h-10 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition",
                    assignCompletedCourse === "only"
                      ? "border-amber-200 bg-amber-50 text-amber-800"
                      : "border-slate-200 bg-white text-slate-700 hover:border-amber-200 hover:text-amber-800",
                  )}
                >
                  <IconCertificate className="h-4 w-4" />
                  Already completed a course
                </button>
                <button
                  type="button"
                  onClick={() => setShowAdvancedAssignFilters((current) => !current)}
                  className={cn(
                    "inline-flex h-10 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition",
                    showAdvancedAssignFilters || activeAssignFilterCount > 0
                      ? "border-sky-200 bg-sky-50 text-sky-700"
                      : "border-slate-200 bg-white text-slate-700 hover:border-sky-200 hover:text-sky-700",
                  )}
                >
                  <IconFilter className="h-4 w-4" />
                  Advanced filters
                  {activeAssignFilterCount > 0 ? (
                    <span className="rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                      {activeAssignFilterCount}
                    </span>
                  ) : null}
                </button>
                {activeAssignFilterCount > 0 || assignSearch || assignCompletedCourse === "only" ? (
                  <button
                    type="button"
                    onClick={clearAssignFilters}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 hover:bg-slate-50"
                  >
                    <IconX className="h-4 w-4" />
                    Clear all
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={!assignBatchId || isLoadingCandidates}
                  onClick={() => void loadAssignableCandidates(assignBatchId, {
                    clearSelection: true,
                    filters: assignFilters,
                    page: 1,
                    search: assignSearch,
                  })}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-700"
                >
                  {isLoadingCandidates ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconRefresh className="h-4 w-4" />}
                  Search
                </button>
              </div>
            </div>

            {showAdvancedAssignFilters ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="mb-3 text-xs text-slate-500">
                  Training center eligibility is fixed by the selected batch
                  {assignBatch ? ` (${centerMap.get(assignBatch.centerId)?.centerName ?? assignBatch.centerId})` : ""}.
                  Direct-registration learners remain included.
                </p>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="space-y-2">
                    <Label>State</Label>
                    <select
                      value={assignFilters.state}
                      onChange={(event) => {
                        const nextState = event.target.value;
                        setSelectedCandidateIds([]);
                        setAssignCandidatePagination((current) => ({ ...current, page: 1 }));
                        setAssignFilters((current) => {
                          const nextDistricts = listCandidateDistrictsForState(nextState);
                          return {
                            ...current,
                            state: nextState,
                            district: nextDistricts.includes(current.district) ? current.district : "",
                          };
                        });
                      }}
                      className={assignInputClassName}
                    >
                      <option value="">All states</option>
                      {CANDIDATE_STATE_OPTIONS.map((state) => (
                        <option key={state} value={state}>{state}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>District</Label>
                    <select
                      value={assignFilters.district}
                      onChange={(event) => updateAssignFilters({ district: event.target.value })}
                      className={assignInputClassName}
                      disabled={!assignFilters.state}
                    >
                      <option value="">{assignFilters.state ? "All districts" : "Select state first"}</option>
                      {assignFilterDistrictOptions.map((district) => (
                        <option key={district} value={district}>{district}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Sector (reference)</Label>
                    <select
                      value={assignFilters.referenceSectorName}
                      onChange={(event) =>
                        updateAssignFilters({
                          referenceSectorName: event.target.value,
                          referenceCourseId: "",
                        })
                      }
                      className={assignInputClassName}
                    >
                      <option value="">All sectors</option>
                      {sortedAssignSectors.map((sector) => (
                        <option key={sector.sectorId} value={sector.name}>
                          {sector.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Course (reference)</Label>
                    <select
                      value={assignFilters.referenceCourseId}
                      onChange={(event) => updateAssignFilters({ referenceCourseId: event.target.value })}
                      className={assignInputClassName}
                    >
                      <option value="">
                        {assignFilters.referenceSectorName ? "All courses in sector" : "All courses"}
                      </option>
                      {filteredAssignCourses.map((course) => (
                        <option key={course.courseId} value={course.courseId}>
                          {duplicateAssignCourseNames.has(course.courseName)
                            ? `${formatCourseOptionLabel(course)} · ${course.courseId}`
                            : formatCourseOptionLabel(course)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Gender</Label>
                    <select
                      value={assignFilters.gender}
                      onChange={(event) => updateAssignFilters({ gender: event.target.value })}
                      className={assignInputClassName}
                    >
                      <option value="">All genders</option>
                      {CANDIDATE_GENDER_OPTIONS.map((gender) => (
                        <option key={gender} value={gender}>{gender}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Registration type</Label>
                    <select
                      value={assignFilters.registrationMode}
                      onChange={(event) => updateAssignFilters({ registrationMode: event.target.value })}
                      className={assignInputClassName}
                    >
                      <option value="">All registration types</option>
                      <option value="internal_registration">Registered here</option>
                      <option value="existing_sidh_link">Linked from Skill India</option>
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Program</Label>
                    <select
                      value={assignFilters.programId}
                      onChange={(event) => updateAssignFilters({ programId: event.target.value })}
                      className={assignInputClassName}
                    >
                      <option value="">All programs</option>
                      <optgroup label="Registration programs">
                        {learnerPrograms.map((program) => (
                          <option key={program} value={program}>{program}</option>
                        ))}
                      </optgroup>
                      {(referenceData?.programs.length ?? 0) > 0 ? (
                        <optgroup label="Linked SIDH programs">
                          {(referenceData?.programs ?? []).map((program) => (
                            <option key={program.programId} value={program.programId}>{program.name}</option>
                          ))}
                        </optgroup>
                      ) : null}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Sync status</Label>
                    <select
                      value={assignFilters.syncStatus}
                      onChange={(event) => updateAssignFilters({ syncStatus: event.target.value })}
                      className={assignInputClassName}
                    >
                      <option value="">All eligible sync statuses</option>
                      {assignSyncStatusOptions.map((status) => (
                        <option key={status} value={status}>{formatStatusLabel(status)}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <Label>Registered from</Label>
                    <input
                      type="date"
                      value={assignFilters.registeredFrom}
                      onChange={(event) => updateAssignFilters({ registeredFrom: event.target.value })}
                      className={assignInputClassName}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label>Registered to</Label>
                    <input
                      type="date"
                      value={assignFilters.registeredTo}
                      min={assignFilters.registeredFrom || undefined}
                      onChange={(event) => updateAssignFilters({ registeredTo: event.target.value })}
                      className={assignInputClassName}
                    />
                  </div>
                </div>
              </div>
            ) : null}
              </>
            ) : enrollmentMode === "distribute" && !distributePreview ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
                      <IconDownload className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">1. Download eligible learners</p>
                      <p className="mt-1 text-sm text-slate-500">
                        One workbook for the selected course and center. Learners already in the chosen batches are excluded.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!bulkCourseId || !distributeCenterId || distributeBatchIds.length === 0 || isDownloadingEnrollmentWorkbook}
                    onClick={() => void handleDownloadDistributeWorkbook()}
                    className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 text-sm font-semibold text-sky-700 transition hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isDownloadingEnrollmentWorkbook ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconDownload className="h-4 w-4" />}
                    Download learner list
                  </button>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                      <IconCloudUpload className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">2. Upload completed list</p>
                      <p className="mt-1 text-sm text-slate-500">
                        Mark Enroll? to Yes. Learners fill remaining seats in the order you selected the batches.
                      </p>
                    </div>
                  </div>

                  <label
                    className={cn(
                      "mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-5 text-center transition",
                      isDraggingEnrollmentWorkbook
                        ? "border-emerald-400 bg-emerald-50"
                        : bulkEnrollmentFile
                          ? "border-emerald-200 bg-emerald-50/60"
                          : "border-slate-200 bg-slate-50 hover:border-sky-300",
                      (!bulkCourseId || distributeBatchIds.length === 0) && "pointer-events-none opacity-50",
                    )}
                    onDragEnter={(event) => {
                      event.preventDefault();
                      setIsDraggingEnrollmentWorkbook(true);
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDragLeave={(event) => {
                      event.preventDefault();
                      setIsDraggingEnrollmentWorkbook(false);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      setIsDraggingEnrollmentWorkbook(false);
                      selectBulkEnrollmentFile(event.dataTransfer.files[0] ?? null);
                    }}
                  >
                    <IconFileSpreadsheet className="h-7 w-7 text-slate-400" />
                    <span className="mt-2 text-sm font-semibold text-slate-700">
                      {bulkEnrollmentFile?.name ?? "Drop .xlsx here or browse"}
                    </span>
                    <span className="mt-1 text-xs text-slate-400">
                      {bulkEnrollmentFile ? `${(bulkEnrollmentFile.size / 1024).toFixed(1)} KB` : "Maximum file size 10 MB"}
                    </span>
                    <input
                      type="file"
                      accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      className="sr-only"
                      disabled={!bulkCourseId || distributeBatchIds.length === 0}
                      onChange={(event) => {
                        selectBulkEnrollmentFile(event.target.files?.[0] ?? null);
                        event.currentTarget.value = "";
                      }}
                    />
                  </label>

                  <button
                    type="button"
                    disabled={distributeBatchIds.length === 0 || !bulkEnrollmentFile || isUploadingEnrollmentWorkbook}
                    onClick={() => void handleUploadDistributeWorkbook()}
                    className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isUploadingEnrollmentWorkbook ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCloudUpload className="h-4 w-4" />}
                    Upload and allocate
                  </button>
                </div>
              </div>
            ) : enrollmentMode === "bulk" && !currentEnrollmentJob ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
                      <IconDownload className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">1. Download eligible learners</p>
                      <p className="mt-1 text-sm text-slate-500">
                        The workbook includes all learners eligible for the selected batch, independent of the manual filters. Set Enroll? to Yes for the learners you want.
                        {assignBatch ? ` This file is tied to ${assignBatch.batchCode}. Upload it only for that batch unless you confirm a same-course retarget.` : ""}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!bulkCourseId || !assignBatchId || isDownloadingEnrollmentWorkbook}
                    onClick={() => void handleDownloadEnrollmentWorkbook()}
                    className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 text-sm font-semibold text-sky-700 transition hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isDownloadingEnrollmentWorkbook ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconDownload className="h-4 w-4" />}
                    Download learner list
                  </button>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                      <IconCloudUpload className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">2. Upload completed list</p>
                      <p className="mt-1 text-sm text-slate-500">Upload the same workbook after marking learners. You will review all validation before enrollment.</p>
                    </div>
                  </div>

                  <label
                    className={cn(
                      "mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-5 text-center transition",
                      isDraggingEnrollmentWorkbook
                        ? "border-emerald-400 bg-emerald-50"
                        : bulkEnrollmentFile
                          ? "border-emerald-200 bg-emerald-50/60"
                          : "border-slate-200 bg-slate-50 hover:border-sky-300",
                      (!bulkCourseId || !assignBatchId) && "pointer-events-none opacity-50",
                    )}
                    onDragEnter={(event) => {
                      event.preventDefault();
                      setIsDraggingEnrollmentWorkbook(true);
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDragLeave={(event) => {
                      event.preventDefault();
                      setIsDraggingEnrollmentWorkbook(false);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      setIsDraggingEnrollmentWorkbook(false);
                      selectBulkEnrollmentFile(event.dataTransfer.files[0] ?? null);
                    }}
                  >
                    <IconFileSpreadsheet className="h-7 w-7 text-slate-400" />
                    <span className="mt-2 text-sm font-semibold text-slate-700">
                      {bulkEnrollmentFile?.name ?? "Drop .xlsx here or browse"}
                    </span>
                    <span className="mt-1 text-xs text-slate-400">
                      {bulkEnrollmentFile ? `${(bulkEnrollmentFile.size / 1024).toFixed(1)} KB` : "Maximum file size 10 MB"}
                    </span>
                    <input
                      type="file"
                      accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      className="sr-only"
                      disabled={!bulkCourseId || !assignBatchId}
                      onChange={(event) => {
                        selectBulkEnrollmentFile(event.target.files?.[0] ?? null);
                        event.currentTarget.value = "";
                      }}
                    />
                  </label>

                  {retargetPrompt ? (
                    <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                      <p className="text-sm text-amber-950">{retargetPrompt}</p>
                      <p className="mt-1 text-xs text-amber-800">
                        Enroll these learners into {assignBatch ? formatBatchEnrollmentLabel(assignBatch) : "the selected batch"}?
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isUploadingEnrollmentWorkbook}
                          onClick={() => void handleUploadEnrollmentWorkbook({ retargetToSelectedBatch: true })}
                          className="inline-flex h-9 items-center justify-center rounded-lg bg-amber-900 px-3 text-xs font-semibold text-white disabled:opacity-60"
                        >
                          Enroll into selected batch
                        </button>
                        <button
                          type="button"
                          onClick={() => setRetargetPrompt(null)}
                          className="inline-flex h-9 items-center justify-center rounded-lg border border-amber-200 bg-white px-3 text-xs font-semibold text-amber-900"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    disabled={!assignBatchId || !bulkEnrollmentFile || isUploadingEnrollmentWorkbook}
                    onClick={() => void handleUploadEnrollmentWorkbook()}
                    className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isUploadingEnrollmentWorkbook ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCloudUpload className="h-4 w-4" />}
                    Upload and validate
                  </button>
                </div>
              </div>
            ) : null}

            {enrollmentMode !== "distribute" && currentEnrollmentJob ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">Staged enrollment</p>
                    <p className="text-xs text-slate-500">
                      {currentEnrollmentJob.status === "committed"
                        ? `${currentEnrollmentJob.committedRows} learner${currentEnrollmentJob.committedRows === 1 ? "" : "s"} enrolled and queued for SIDH sync`
                        : `${currentEnrollmentJob.validRows} of ${currentEnrollmentJob.totalRows} selected learners are ready to enroll`}
                    </p>
                  </div>
                  {currentEnrollmentJob.status === "committed" ? (
                    <span className="inline-flex w-fit items-center rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-700">
                      Enrollment complete
                    </span>
                  ) : null}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <EnrollmentStat label="Selected" value={currentEnrollmentJob.totalRows} />
                  {currentEnrollmentJob.status === "committed" ? (
                    <EnrollmentStat label="Added to the batch" value={currentEnrollmentJob.committedRows} tone="success" />
                  ) : (
                    <EnrollmentStat label="Ready to enroll" value={currentEnrollmentJob.validRows} tone="success" />
                  )}
                  <EnrollmentStat label="Need fixes" value={currentEnrollmentJob.invalidRows} tone="danger" />
                  <EnrollmentStat label="Already enrolled" value={currentEnrollmentJob.duplicateRows} tone="warning" />
                </div>
              </div>
            ) : null}

            {enrollmentMode === "distribute" && distributePreview ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">Allocation preview</p>
                    <p className="text-xs text-slate-500">
                      {distributeReadyCount} learners are ready across {distributePreview.allocations.filter((allocation) => allocation.job).length} batches
                      {distributePreview.leftoverCount > 0 ? ` · ${distributePreview.leftoverCount} got no seat` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isCommittingEnrollment || distributeReadyCount === 0 || distributePreview.allocations.every((allocation) => allocation.job?.status === "committed")}
                    onClick={() => void handleCommitDistributeEnrollment()}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 text-sm font-semibold text-emerald-700 disabled:opacity-60"
                  >
                    {isCommittingEnrollment ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCircleCheck className="h-4 w-4" />}
                    Enroll {distributeReadyCount} ready
                  </button>
                </div>
                <div className="mt-3 overflow-hidden rounded-xl border border-slate-200">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-100 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="px-3 py-2">Batch</th>
                        <th className="px-3 py-2">Selected</th>
                        <th className="px-3 py-2">Ready</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {distributePreview.allocations.map((allocation) => (
                        <tr key={allocation.batchId}>
                          <td className="px-3 py-2.5">
                            {allocation.job ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedDistributeJob({
                                    batchId: allocation.batchId,
                                    enrollmentJobId: allocation.job!.enrollmentJobId,
                                  });
                                  setEnrollmentRowStatusFilter("");
                                  setEnrollmentPagination((current) => ({ ...current, page: 1 }));
                                  void loadEnrollmentRows(allocation.batchId, allocation.job!.enrollmentJobId, 1, enrollmentPagination.pageSize, "");
                                }}
                                className={cn(
                                  "text-left font-medium hover:text-sky-700",
                                  selectedDistributeJob?.enrollmentJobId === allocation.job.enrollmentJobId ? "text-sky-700" : "text-slate-900",
                                )}
                              >
                                {formatBatchEnrollmentLabel(allocation)}
                              </button>
                            ) : (
                              <span className="font-medium text-slate-900">{formatBatchEnrollmentLabel(allocation)}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">{allocation.selectedRows}</td>
                          <td className="px-3 py-2.5 text-slate-600">
                            {allocation.job?.status === "committed" ? allocation.job.committedRows : allocation.job?.validRows ?? 0}
                          </td>
                          <td className="px-3 py-2.5 text-xs text-slate-500">
                            {allocation.job?.status === "committed"
                              ? "Enrolled"
                              : allocation.job
                                ? "Staged"
                                : "No learners assigned"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {distributePreview.leftovers.length > 0 ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                    <p className="text-sm font-semibold text-amber-950">
                      {distributePreview.leftoverCount} learner{distributePreview.leftoverCount === 1 ? "" : "s"} got no seat
                    </p>
                    <p className="mt-0.5 text-xs text-amber-800">They are not added to any batch. Correct the reason shown, or choose another batch for them.</p>
                    <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-amber-200 bg-white">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-100 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            <th className="px-3 py-2">Excel row</th>
                            <th className="px-3 py-2">Learner</th>
                            <th className="px-3 py-2">Reason</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {distributePreview.leftovers.map((leftover) => (
                            <tr key={leftover.rowNumber}>
                              <td className="px-3 py-2 text-slate-600">{leftover.rowNumber}</td>
                              <td className="px-3 py-2 font-medium text-slate-900">{leftover.candidateName ?? (leftover.candidateId || "—")}</td>
                              <td className="px-3 py-2 text-slate-600">{leftover.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {enrollmentMode === "distribute" && !distributePreview ? null : enrollmentMode === "bulk" && !currentEnrollmentJob ? null : enrollmentMode === "distribute" && !selectedDistributeJob ? (
              <p className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500">Select a staged batch above to review rows.</p>
            ) : enrollmentMode !== "distribute" && !assignBatchId ? (
              <p className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500">Select a batch to load learners.</p>
            ) : enrollmentMode !== "distribute" && isLoadingCandidates && !currentEnrollmentJob ? (
              <div className="flex justify-center py-10 text-slate-400"><IconLoader2 className="h-6 w-6 animate-spin" /></div>
            ) : enrollmentMode !== "distribute" && !currentEnrollmentJob && assignableCandidates.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500">
                {assignCompletedCourse === "only"
                  ? "No learners who already completed a course are eligible for this batch."
                  : "No eligible learners found. Learners must be registered on SIDH and not be in another batch that is still running or on the same days."}
              </p>
            ) : enrollmentMode !== "distribute" && !currentEnrollmentJob ? (
              <div className="space-y-3">
              {assignCompletedCourse === "only" ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
                  <p className="text-sm font-semibold text-amber-950">Already completed a course</p>
                  <p className="mt-1 text-xs text-amber-800">
                    These learners already finished a course. They stay hidden from the main list unless you open this section.
                  </p>
                </div>
              ) : null}
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <table className="w-full table-fixed text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="w-10 px-3 py-2">
                        <input
                          type="checkbox"
                          checked={allAssignableSelected}
                          disabled={assignableCandidates.length === 0}
                          onChange={(event) =>
                            setSelectedCandidateIds((current) =>
                              updateCandidatePageSelection(
                                current,
                                assignableCandidates.map((candidate) => candidate.candidateId),
                                event.target.checked,
                              ),
                            )
                          }
                        />
                      </th>
                      <th className="px-3 py-2">Learner</th>
                      <th className="px-3 py-2">Mobile</th>
                      <th className="px-3 py-2">Registered on</th>
                      <th className="px-3 py-2">Location</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {assignableCandidates.map((candidate) => (
                      <tr key={candidate.candidateId} className={activeSelectedCandidateIds.includes(candidate.candidateId) ? "bg-sky-50/50" : undefined}>
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={activeSelectedCandidateIds.includes(candidate.candidateId)}
                            onChange={(event) => {
                              setSelectedCandidateIds((current) =>
                                event.target.checked
                                  ? [...new Set([...current, candidate.candidateId])]
                                  : current.filter((id) => id !== candidate.candidateId),
                              );
                            }}
                          />
                        </td>
                        <td className="min-w-0 truncate px-3 py-2.5 font-medium text-slate-900">{candidate.personalDetails.fullName}</td>
                        <td className="px-3 py-2.5 text-slate-600">{candidate.contactDetails.mobileNumber}</td>
                        <td className="px-3 py-2.5 text-slate-600">{formatUserDateTime(candidate.createdAt)}</td>
                        <td className="min-w-0 truncate px-3 py-2.5 text-slate-600">
                          {[candidate.locationDetails.district ?? candidate.locationDetails.city, candidate.locationDetails.state].filter(Boolean).join(", ") || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="flex flex-col gap-2 border-t border-slate-100 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between">
                  <span>
                    Showing {(assignCandidatePagination.page - 1) * assignCandidatePagination.pageSize + 1}–
                    {Math.min(
                      assignCandidatePagination.page * assignCandidatePagination.pageSize,
                      assignCandidatePagination.total,
                    )} of {assignCandidatePagination.total} eligible learners
                    {activeSelectedCandidateIds.length > 0 ? ` · ${activeSelectedCandidateIds.length} selected` : ""}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={assignCandidatePagination.page <= 1 || isLoadingCandidates}
                      onClick={() => loadAssignableCandidatePage(assignCandidatePagination.page - 1)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <span className="font-medium text-slate-700">
                      Page {assignCandidatePagination.page} of {assignCandidatePageCount}
                    </span>
                    <button
                      type="button"
                      disabled={assignCandidatePagination.page >= assignCandidatePageCount || isLoadingCandidates}
                      onClick={() => loadAssignableCandidatePage(assignCandidatePagination.page + 1)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
              </div>
            ) : activeEnrollmentJob ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { count: activeEnrollmentJob.totalRows, label: "All rows", value: "" },
                      activeEnrollmentJob.status === "committed"
                        ? { count: activeEnrollmentJob.committedRows, label: "Added to the batch", value: "committed" }
                        : { count: activeEnrollmentJob.validRows, label: "Ready to enroll", value: "valid" },
                      { count: activeEnrollmentJob.invalidRows, label: "Need fixes", value: "invalid" },
                      { count: activeEnrollmentJob.duplicateRows, label: "Already enrolled", value: "duplicate" },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.value || "all"}
                      type="button"
                      onClick={() => {
                        setEnrollmentRowStatusFilter(pill.value);
                        setEnrollmentPagination((current) => ({ ...current, page: 1 }));
                        void loadEnrollmentRows(activeEnrollmentBatchId, activeEnrollmentJob.enrollmentJobId, 1, enrollmentPagination.pageSize, pill.value);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition",
                        enrollmentRowStatusFilter === pill.value
                          ? "bg-sky-100 text-sky-700"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                      )}
                    >
                      {pill.label}
                      <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{pill.count}</span>
                    </button>
                  ))}
                </div>

                {isLoadingEnrollmentRows ? (
                  <div className="flex justify-center py-10 text-slate-400"><IconLoader2 className="h-6 w-6 animate-spin" /></div>
                ) : enrollmentRows.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500">No rows match this filter.</p>
                ) : (
                  <div className="overflow-hidden rounded-xl border border-slate-200">
                    <table className="w-full table-fixed text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          <th className="px-3 py-2">Learner</th>
                          <th className="px-3 py-2">Mobile</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {enrollmentRows.map((row) => (
                          <tr key={row.rowId}>
                            <td className="min-w-0 truncate px-3 py-2.5 font-medium text-slate-900">{row.candidateName ?? row.candidateId}</td>
                            <td className="px-3 py-2.5 text-slate-600">{row.candidateMobileNumber ?? "—"}</td>
                            <td className="px-3 py-2.5">
                              <StatusBadge
                                tone={row.status === "valid" || row.status === "committed" ? "emerald" : row.status === "duplicate" ? "amber" : "rose"}
                                value={row.status}
                              />
                            </td>
                            <td className="px-3 py-2.5 text-xs text-slate-500">
                              {row.errors.length > 0 ? row.errors.map((error) => error.message).join("; ") : row.status === "committed" ? "Added to the batch" : "Ready for batch enrollment"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {enrollmentPagination.total > enrollmentPagination.pageSize ? (
                      <div className="flex flex-col gap-2 border-t border-slate-100 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between">
                        <span>
                          Showing {(enrollmentPagination.page - 1) * enrollmentPagination.pageSize + 1}–
                          {Math.min(enrollmentPagination.page * enrollmentPagination.pageSize, enrollmentPagination.total)} of {enrollmentPagination.total} rows
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={enrollmentPagination.page <= 1 || isLoadingEnrollmentRows}
                            onClick={() =>
                              void loadEnrollmentRows(
                                activeEnrollmentBatchId,
                                activeEnrollmentJob.enrollmentJobId,
                                enrollmentPagination.page - 1,
                                enrollmentPagination.pageSize,
                                enrollmentRowStatusFilter,
                              )
                            }
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-50"
                          >
                            Previous
                          </button>
                          <span className="font-medium text-slate-700">
                            Page {enrollmentPagination.page} of {Math.max(1, Math.ceil(enrollmentPagination.total / enrollmentPagination.pageSize))}
                          </span>
                          <button
                            type="button"
                            disabled={
                              enrollmentPagination.page >= Math.max(1, Math.ceil(enrollmentPagination.total / enrollmentPagination.pageSize)) ||
                              isLoadingEnrollmentRows
                            }
                            onClick={() =>
                              void loadEnrollmentRows(
                                activeEnrollmentBatchId,
                                activeEnrollmentJob.enrollmentJobId,
                                enrollmentPagination.page + 1,
                                enrollmentPagination.pageSize,
                                enrollmentRowStatusFilter,
                              )
                            }
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-50"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </BatchModal>
      ) : null}
    </div>
  );
}
