import { CANDIDATE_PROGRAM_OPTIONS } from "@/lib/candidate-field-options";
import { SIDH_BATCH_DEFAULTS } from "@/lib/server/sidh-defaults";

export type DashboardProgramCategory = {
  programId: string;
  programName: string;
  programCode: string;
};

export type DashboardProgramSource = {
  name?: string | null;
  programId?: string | null;
  skillingCategoryId?: number | null;
  skillingCategoryName?: string | null;
};

export const MARKET_LED_DASHBOARD_CATEGORY: DashboardProgramCategory = {
  programId: `sidh-cat-${SIDH_BATCH_DEFAULTS.skillingCategoryId}`,
  programName: SIDH_BATCH_DEFAULTS.skillingCategoryName,
  programCode: "MLP",
};

const GT_CANDIDATE_PROGRAM_LABELS = new Set(
  CANDIDATE_PROGRAM_OPTIONS.map((option) => option.toLowerCase()),
);

export function isGtCandidateProgramLabel(value?: string | null) {
  const trimmed = String(value ?? "").trim().toLowerCase();
  return trimmed.length > 0 && GT_CANDIDATE_PROGRAM_LABELS.has(trimmed);
}

function toDashboardCategory(categoryId: number, categoryName: string): DashboardProgramCategory {
  if (categoryId === SIDH_BATCH_DEFAULTS.skillingCategoryId) {
    return {
      programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
      programName: categoryName.trim() || MARKET_LED_DASHBOARD_CATEGORY.programName,
      programCode: MARKET_LED_DASHBOARD_CATEGORY.programCode,
    };
  }

  return {
    programId: `sidh-cat-${categoryId}`,
    programName: categoryName.trim() || `Category ${categoryId}`,
    programCode: `CAT_${categoryId}`,
  };
}

export function resolveDashboardProgramCategory(
  source?: DashboardProgramSource | string | null,
): DashboardProgramCategory {
  if (typeof source === "string") {
    return MARKET_LED_DASHBOARD_CATEGORY;
  }

  if (!source) {
    return MARKET_LED_DASHBOARD_CATEGORY;
  }

  if (isGtCandidateProgramLabel(source.programId) || isGtCandidateProgramLabel(source.name)) {
    return MARKET_LED_DASHBOARD_CATEGORY;
  }

  const categoryId = source.skillingCategoryId ?? SIDH_BATCH_DEFAULTS.skillingCategoryId;
  const categoryName =
    source.skillingCategoryName?.trim() || SIDH_BATCH_DEFAULTS.skillingCategoryName;

  return toDashboardCategory(categoryId, categoryName);
}

export function resolveCourseDashboardCategories(
  programIds: string[] | undefined,
  programById: Map<string, DashboardProgramSource>,
): DashboardProgramCategory[] {
  const categories = new Map<string, DashboardProgramCategory>();
  const ids = programIds ?? [];

  if (ids.length === 0) {
    categories.set(MARKET_LED_DASHBOARD_CATEGORY.programId, MARKET_LED_DASHBOARD_CATEGORY);
    return [...categories.values()];
  }

  for (const programId of ids) {
    const program = programById.get(programId);
    const category = program
      ? resolveDashboardProgramCategory(program)
      : resolveDashboardProgramCategory(programId);
    categories.set(category.programId, category);
  }

  return [...categories.values()];
}

export function courseMatchesDashboardProgram(
  programIds: string[] | undefined,
  programById: Map<string, DashboardProgramSource>,
  filterProgramId: string,
) {
  return resolveCourseDashboardCategories(programIds, programById).some(
    (category) => category.programId === filterProgramId,
  );
}
