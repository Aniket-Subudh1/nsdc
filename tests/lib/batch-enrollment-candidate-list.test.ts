import { describe, expect, it } from "vitest";

import {
  buildBatchEnrollmentCandidateQuery,
  EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS,
  updateCandidatePageSelection,
} from "@/lib/batch-enrollment-candidate-list";

describe("batch enrollment candidate list", () => {
  it("builds a paginated eligibility query with stored candidate program values", () => {
    const params = buildBatchEnrollmentCandidateQuery({
      batchId: "bat_001",
      filters: {
        ...EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS,
        district: "GAJAPATI",
        programId: "Farmer",
        registeredFrom: "2026-09-07",
        registrationMode: "internal_registration",
        state: "ODISHA",
        syncStatus: "synced",
      },
      page: 3,
      pageSize: 50,
      search: "  Asha  ",
    });

    expect(Object.fromEntries(params)).toEqual({
      completedCourse: "exclude",
      district: "GAJAPATI",
      eligibleForBatchId: "bat_001",
      page: "3",
      pageSize: "50",
      programId: "Farmer",
      registeredFrom: "2026-09-07",
      registrationMode: "internal_registration",
      search: "Asha",
      state: "ODISHA",
      syncStatus: "synced",
    });
    expect(params.has("centerId")).toBe(false);
  });

  it("omits cleared search and filter values", () => {
    const params = buildBatchEnrollmentCandidateQuery({
      batchId: "bat_001",
      filters: EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS,
      page: 1,
      search: "   ",
    });

    expect(Object.fromEntries(params)).toEqual({
      completedCourse: "exclude",
      eligibleForBatchId: "bat_001",
      page: "1",
      pageSize: "50",
    });
  });

  it("asks for learners who already completed a course", () => {
    const params = buildBatchEnrollmentCandidateQuery({
      batchId: "bat_001",
      completedCourse: "only",
      filters: EMPTY_BATCH_ENROLLMENT_CANDIDATE_FILTERS,
      page: 1,
      search: "",
    });

    expect(params.get("completedCourse")).toBe("only");
  });

  it("merges and removes only the current page selection", () => {
    expect(updateCandidatePageSelection(["cand_001"], ["cand_002", "cand_003"], true)).toEqual([
      "cand_001",
      "cand_002",
      "cand_003",
    ]);
    expect(
      updateCandidatePageSelection(
        ["cand_001", "cand_002", "cand_003"],
        ["cand_002", "cand_003"],
        false,
      ),
    ).toEqual(["cand_001"]);
  });
});
