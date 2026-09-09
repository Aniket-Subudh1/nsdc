import {
  DEFAULT_COMPLETED_COURSE_LIST_MODE,
  type CompletedCourseListMode,
} from "@/lib/completed-course-list-filter";

export const BATCH_ENROLLMENT_CANDIDATE_PAGE_SIZE = 50;

export type BatchEnrollmentCandidateFilters = {
  district: string;
  gender: string;
  programId: string;
  referenceCourseId: string;
  referenceSectorName: string;
  registeredFrom: string;
  registeredTo: string;
  registrationMode: string;
  state: string;
  syncStatus: string;
};

export const EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS: BatchEnrollmentCandidateFilters = {
  district: "",
  gender: "",
  programId: "",
  referenceCourseId: "",
  referenceSectorName: "",
  registeredFrom: "",
  registeredTo: "",
  registrationMode: "",
  state: "",
  syncStatus: "",
};

export function buildBatchEnrollmentCandidateQuery(input: {
  batchId: string;
  completedCourse?: CompletedCourseListMode;
  filters: BatchEnrollmentCandidateFilters;
  page: number;
  pageSize?: number;
  search: string;
}) {
  const params = new URLSearchParams({
    eligibleForBatchId: input.batchId,
    completedCourse: input.completedCourse ?? DEFAULT_COMPLETED_COURSE_LIST_MODE,
    page: String(input.page),
    pageSize: String(input.pageSize ?? BATCH_ENROLLMENT_CANDIDATE_PAGE_SIZE),
  });

  const search = input.search.trim();
  if (search) {
    params.set("search", search);
  }

  for (const [key, value] of Object.entries(input.filters)) {
    if (value) {
      params.set(key, value);
    }
  }

  return params;
}

export function updateCandidatePageSelection(
  selectedCandidateIds: string[],
  pageCandidateIds: string[],
  selected: boolean,
) {
  const nextSelection = new Set(selectedCandidateIds);

  for (const candidateId of pageCandidateIds) {
    if (selected) {
      nextSelection.add(candidateId);
    } else {
      nextSelection.delete(candidateId);
    }
  }

  return [...nextSelection];
}
