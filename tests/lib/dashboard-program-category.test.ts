import { describe, expect, it } from "vitest";

import { CANDIDATE_PROGRAM_OPTIONS } from "@/lib/candidate-field-options";
import {
  MARKET_LED_DASHBOARD_CATEGORY,
  courseMatchesDashboardProgram,
  isGtCandidateProgramLabel,
  resolveCourseDashboardCategories,
  resolveDashboardProgramCategory,
} from "@/lib/dashboard-program-category";

describe("dashboard program category", () => {
  it("treats every GT candidate program label as Market Led", () => {
    for (const label of CANDIDATE_PROGRAM_OPTIONS) {
      expect(isGtCandidateProgramLabel(label)).toBe(true);
      expect(resolveDashboardProgramCategory(label)).toEqual(MARKET_LED_DASHBOARD_CATEGORY);
      expect(
        resolveDashboardProgramCategory({
          programId: label,
          name: label,
        }),
      ).toEqual(MARKET_LED_DASHBOARD_CATEGORY);
    }
  });

  it("defaults missing programs and unassigned courses to Market Led", () => {
    expect(resolveDashboardProgramCategory(null)).toEqual(MARKET_LED_DASHBOARD_CATEGORY);
    expect(resolveDashboardProgramCategory(undefined)).toEqual(MARKET_LED_DASHBOARD_CATEGORY);
    expect(resolveCourseDashboardCategories([], new Map())).toEqual([MARKET_LED_DASHBOARD_CATEGORY]);
    expect(resolveCourseDashboardCategories(undefined, new Map())).toEqual([
      MARKET_LED_DASHBOARD_CATEGORY,
    ]);
  });

  it("uses a program master's SIDH skilling category when set", () => {
    expect(
      resolveDashboardProgramCategory({
        programId: "prg_other",
        name: "Other Scheme",
        skillingCategoryId: 9,
        skillingCategoryName: "Special category",
      }),
    ).toEqual({
      programId: "sidh-cat-9",
      programName: "Special category",
      programCode: "CAT_9",
    });
  });

  it("collapses multiple GT program ids on one course to a single Market Led category", () => {
    const programById = new Map([
      [
        "prg_nsqf",
        {
          programId: "prg_nsqf",
          name: "NSQF School",
          skillingCategoryId: 1,
          skillingCategoryName: null,
        },
      ],
      [
        "prg_csr",
        {
          programId: "prg_csr",
          name: "CSR",
          skillingCategoryId: 1,
          skillingCategoryName: "NSDC Market led programme",
        },
      ],
    ]);

    const categories = resolveCourseDashboardCategories(
      ["prg_nsqf", "prg_csr", "Fee-Based"],
      programById,
    );

    expect(categories).toEqual([MARKET_LED_DASHBOARD_CATEGORY]);
    expect(
      courseMatchesDashboardProgram(
        ["prg_nsqf", "prg_csr"],
        programById,
        MARKET_LED_DASHBOARD_CATEGORY.programId,
      ),
    ).toBe(true);
  });
});
