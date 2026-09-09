import { describe, expect, it } from "vitest";

import { applyCompletedCourseListFilter } from "@/lib/completed-course-list-filter";

describe("applyCompletedCourseListFilter", () => {
  it("excludes completed learners by default", () => {
    const filter: Record<string, unknown> = { centerId: "tc_001" };

    applyCompletedCourseListFilter(filter);

    expect(filter).toEqual({
      centerId: "tc_001",
      trainingStatus: { $ne: "completed" },
    });
  });

  it("returns only completed learners when asked", () => {
    const filter: Record<string, unknown> = {};

    applyCompletedCourseListFilter(filter, "only");

    expect(filter).toEqual({ trainingStatus: "completed" });
  });

  it("leaves the filter unchanged when include is selected", () => {
    const filter: Record<string, unknown> = { centerId: "tc_001" };

    applyCompletedCourseListFilter(filter, "include");

    expect(filter).toEqual({ centerId: "tc_001" });
  });
});
