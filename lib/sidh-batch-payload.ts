import { resolveBatchSize } from "@/lib/batch-size";
import { SIDH_BATCH_DEFAULTS } from "@/lib/server/sidh-defaults";
import { formatSidhInstant, formatSidhMidnight } from "@/lib/server/sidh-payload";
import {
  resolveSidhBatchFieldSelection,
  type SidhBatchFieldSelection,
  type SidhProgramBatchDefaults,
  type SidhSchemeBatchDefaults,
} from "@/lib/sidh-batch-field-options";

export type SidhBatchPayloadSource = {
  assessmentDate?: Date | string | null;
  batchName: string;
  batchSize: number;
  candidateCount?: number;
  configuredTpId?: string | null;
  course: {
    /** The mode the course has on NSDC_SIDH, when recorded. */
    assessmentMode?: string | null;
    sidhCourseId: string;
    trainingPerDayHours?: number | null;
  };
  endDate: Date | string;
  endTime?: string | null;
  fee?: number | null;
  options?: Partial<SidhBatchFieldSelection> | null;
  program?: ({
    name?: string | null;
    skillingCategoryId?: number | null;
    skillingCategoryName?: string | null;
    skillingCategoryScheme?: string | null;
  } & SidhProgramBatchDefaults) | null;
  scheme: SidhSchemeBatchDefaults & {
    sidhSchemeId?: string | null;
    sidhSchemeReferenceId?: string | null;
    sidhSchemeType?: string | null;
  };
  startDate: Date | string;
  startTime?: string | null;
  tcId?: string | null;
};

export const MIN_ASSESSMENT_DAYS_AFTER_BATCH_END = 1;
export const MIN_ASSESSMENT_DATE_ERROR = "Assessment date must be at least 1 day after the batch end date";
export const BATCH_FEE_MIN_ERROR = "Enter the batch fee: 0 if learners pay nothing, otherwise the amount in rupees";

/** A fee of 0 is allowed (learners pay nothing); it only has to be stated, never negative. */
export function isValidBatchFee(fee?: number | null): fee is number {
  return typeof fee === "number" && Number.isFinite(fee) && fee >= 0;
}

export function assertValidBatchFee(fee?: number | null): asserts fee is number {
  if (!isValidBatchFee(fee)) {
    throw new Error(BATCH_FEE_MIN_ERROR);
  }
}

export function addDaysToDateInput(dateInput: string, days: number) {
  const date = new Date(`${dateInput}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function calculateMinimumAssessmentDate(endDate: string) {
  return addDaysToDateInput(endDate, MIN_ASSESSMENT_DAYS_AFTER_BATCH_END);
}

export function resolveAssessmentDate(endDate: string, assessmentDate?: string | null) {
  if (!endDate.trim()) {
    return assessmentDate?.trim() ?? "";
  }

  const minimumAssessmentDate = calculateMinimumAssessmentDate(endDate);
  const normalizedAssessmentDate = assessmentDate?.trim();

  if (!normalizedAssessmentDate || normalizedAssessmentDate < minimumAssessmentDate) {
    return minimumAssessmentDate;
  }

  return normalizedAssessmentDate;
}

export function calculateBatchEndDate(startDate: string, totalHours: number, trainingHoursPerDay: number) {
  const hoursPerDay = Math.max(1, trainingHoursPerDay);
  const trainingDays = Math.max(1, Math.ceil(Math.max(1, totalHours) / hoursPerDay));
  const start = new Date(`${startDate}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() + trainingDays - 1);
  return start.toISOString().slice(0, 10);
}

function looksLikeSchemeReference(value: string) {
  return value.startsWith("Scheme_");
}

/** Resolve a single SIDH scheme key for both schemeId and schemeReferenceId. */
export function resolveSidhSchemeKey(scheme: {
  sidhSchemeId?: string | null;
  sidhSchemeReferenceId?: string | null;
}): string | null {
  const sidhSchemeId = scheme.sidhSchemeId?.trim() || "";
  const sidhSchemeReferenceId = scheme.sidhSchemeReferenceId?.trim() || "";

  if (sidhSchemeReferenceId && looksLikeSchemeReference(sidhSchemeReferenceId)) {
    return sidhSchemeReferenceId;
  }

  if (sidhSchemeId && looksLikeSchemeReference(sidhSchemeId)) {
    return sidhSchemeId;
  }

  if (sidhSchemeReferenceId) {
    return sidhSchemeReferenceId;
  }

  if (sidhSchemeId) {
    return sidhSchemeId;
  }

  return null;
}

export function buildSidhBatchPayload(source: SidhBatchPayloadSource) {
  assertValidBatchFee(source.fee);

  const assessmentDate = source.assessmentDate ?? source.endDate;
  const batchStartDate = formatSidhMidnight(source.startDate);
  const batchEndDate = formatSidhMidnight(source.endDate);
  const assessmentStartDate = formatSidhMidnight(assessmentDate);
  const assessmentEndDate = assessmentStartDate;
  const batchStartTime = formatSidhInstant(source.startDate, source.startTime, "09:00");
  const batchEndTime = formatSidhInstant(source.endDate, source.endTime, "17:00");
  const fields = resolveSidhBatchFieldSelection({
    batch: source.options,
    configuredTpId: source.configuredTpId,
    course: source.course,
    defaults: {
      assessmentMode: SIDH_BATCH_DEFAULTS.assessmentMode,
      batchType: SIDH_BATCH_DEFAULTS.batchType,
      categoryType: SIDH_BATCH_DEFAULTS.type,
      createdSource: SIDH_BATCH_DEFAULTS.createdSource,
      feePaidBy: SIDH_BATCH_DEFAULTS.feePaidBy,
    },
    program: source.program,
    scheme: source.scheme,
  });

  const skillingCategoryId = source.program?.skillingCategoryId ?? SIDH_BATCH_DEFAULTS.skillingCategoryId;
  const skillingCategoryName =
    source.program?.skillingCategoryName?.trim() ||
    source.program?.name?.trim() ||
    SIDH_BATCH_DEFAULTS.skillingCategoryName;
  const skillingCategoryScheme = source.program?.skillingCategoryScheme?.trim() || SIDH_BATCH_DEFAULTS.scheme;
  const schemeKey = resolveSidhSchemeKey(source.scheme) ?? SIDH_BATCH_DEFAULTS.schemeId;

  return {
    batchName: source.batchName,
    size: resolveBatchSize(source.batchSize),
    batchStartDate,
    batchEndDate,
    courseId: source.course.sidhCourseId,
    trainingHoursPerDay: source.course.trainingPerDayHours ?? 8,
    batchStartTime,
    batchEndTime,
    batchFee: {
      totalFees: source.fee,
    },
    feePaidBy: fields.feePaidBy,
    assessmentStartDate,
    assessmentEndDate,
    assessmentMode: fields.assessmentMode,
    batchType: fields.batchType,
    type: fields.categoryType,
    skillingcategory: {
      name: skillingCategoryName,
      id: skillingCategoryId,
      scheme: skillingCategoryScheme,
    },
    schemeId: schemeKey,
    schemeReferenceId: schemeKey,
    schemeType: source.scheme.sidhSchemeType ?? SIDH_BATCH_DEFAULTS.schemeType,
    tcId: source.tcId?.trim() ?? "",
    tpId: fields.tpId,
    createdSource: fields.createdSource,
  };
}

export function resolveBatchSchemeId(
  courseSchemeIds: string[],
  schemes: Array<{
    schemeId: string;
    sidhSchemeId?: string | null;
    sidhSchemeReferenceId?: string | null;
    syncEnabled?: boolean;
  }>,
) {
  const isSidhReadyScheme = (scheme: (typeof schemes)[number]) =>
    Boolean(scheme.syncEnabled && scheme.sidhSchemeId && scheme.sidhSchemeReferenceId);

  const linkedSchemeId = courseSchemeIds.find((schemeId) =>
    schemes.some((scheme) => scheme.schemeId === schemeId && isSidhReadyScheme(scheme)),
  );

  if (linkedSchemeId) {
    return linkedSchemeId;
  }

  return schemes.find((scheme) => isSidhReadyScheme(scheme))?.schemeId ?? null;
}

export { resolveSidhBatchFieldSelection, type SidhBatchFieldSelection, type SidhProgramBatchDefaults, type SidhSchemeBatchDefaults };
