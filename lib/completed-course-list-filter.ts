export const COMPLETED_COURSE_LIST_MODES = ["exclude", "only", "include"] as const;

export type CompletedCourseListMode = (typeof COMPLETED_COURSE_LIST_MODES)[number];

export const DEFAULT_COMPLETED_COURSE_LIST_MODE: CompletedCourseListMode = "exclude";

export function applyCompletedCourseListFilter(
  filter: Record<string, unknown>,
  mode: CompletedCourseListMode = DEFAULT_COMPLETED_COURSE_LIST_MODE,
) {
  if (mode === "only") {
    filter.trainingStatus = "completed";
    return;
  }

  if (mode === "exclude") {
    filter.trainingStatus = { $ne: "completed" };
  }
}
