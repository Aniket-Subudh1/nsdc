import { describe, expect, it } from "vitest";

import {
  fillEmptyAssessmentFields,
  type AssessmentEntry,
  EMPTY_ASSESSMENT_ENTRY,
  gradeFromPercentage,
  listAssessmentEntryProblems,
  readWholePercentage,
  summarizeAssessmentEntries,
  updateAssessmentEntry,
} from "@/lib/assessment-entry";

const complete: AssessmentEntry = {
  attendance: "92",
  certificateName: "Certificate in Modern Rice Farming",
  certified: "yes",
  grade: "",
  result: "Pass",
  score: "78",
  trainingStatus: "completed",
};

describe("assessment entry", () => {
  it("names everything that is missing on a blank learner", () => {
    expect(listAssessmentEntryProblems(EMPTY_ASSESSMENT_ENTRY)).toEqual([
      "training status is missing",
      "attendance is missing",
      "result is missing",
      "score is missing",
      "certified is missing",
      "certificate name is missing",
    ]);
  });

  it("accepts a complete learner, with or without a grade", () => {
    expect(listAssessmentEntryProblems(complete)).toEqual([]);
    expect(listAssessmentEntryProblems({ ...complete, grade: "B" })).toEqual([]);
  });

  it.each(["101", "-1", "87.5", "9o", "1000"])("refuses %s as a percentage instead of correcting it", (value) => {
    expect(readWholePercentage(value)).toBeNull();
    expect(listAssessmentEntryProblems({ ...complete, attendance: value })).toEqual([`attendance "${value}" must be a whole number from 0 to 100`]);
  });

  it("accepts 0, which is not the same as blank", () => {
    expect(listAssessmentEntryProblems({ ...complete, certified: "no", result: "Fail", score: "0" })).toEqual([]);
  });

  it("refuses values that contradict each other", () => {
    expect(listAssessmentEntryProblems({ ...complete, trainingStatus: "dropout" })).toEqual(["a dropout cannot have the result Pass"]);
    expect(listAssessmentEntryProblems({ ...complete, result: "Fail" })).toEqual(["a learner with the result Fail cannot be certified"]);
  });

  it("carries over what follows by definition, and nothing else", () => {
    const dropout = updateAssessmentEntry(EMPTY_ASSESSMENT_ENTRY, { trainingStatus: "dropout" });
    expect(dropout).toMatchObject({ attendance: "", certified: "no", result: "Fail", score: "" });
    expect(updateAssessmentEntry(complete, { result: "Fail" }).certified).toBe("no");
    expect(updateAssessmentEntry(EMPTY_ASSESSMENT_ENTRY, { trainingStatus: "completed" })).toMatchObject({ certified: "", result: "" });
  });

  it("keeps a learner who passed but is not certified that way", () => {
    const entry = updateAssessmentEntry({ ...complete, certified: "no" }, { result: "Pass" });
    expect(entry.certified).toBe("no");
    expect(updateAssessmentEntry(complete, { certified: "no" }).certified).toBe("no");
  });

  it("fills only empty boxes when it fills everyone", () => {
    const shared = { attendance: "90", result: "Pass", score: "70", trainingStatus: "completed" } as const;
    const typed = { ...EMPTY_ASSESSMENT_ENTRY, attendance: "62", certified: "no", score: "41" } as const;
    expect(fillEmptyAssessmentFields(typed, shared)).toMatchObject({ attendance: "62", certified: "no", result: "Pass", score: "41", trainingStatus: "completed" });
    const dropout = updateAssessmentEntry(EMPTY_ASSESSMENT_ENTRY, { trainingStatus: "dropout" });
    expect(fillEmptyAssessmentFields(dropout, shared)).toMatchObject({ certified: "no", result: "Fail", trainingStatus: "dropout" });
    // A contradiction is left for the person to see, not settled for them.
    const passed = { ...EMPTY_ASSESSMENT_ENTRY, result: "Pass" } as const;
    expect(listAssessmentEntryProblems(fillEmptyAssessmentFields(passed, { trainingStatus: "dropout" }))).toContain("a dropout cannot have the result Pass");
    expect(fillEmptyAssessmentFields(typed, { score: "99" })).toBe(typed);
  });

  it("grades and sums up", () => {
    expect([80, 79, 60, 59, 40, 39].map(gradeFromPercentage)).toEqual(["A", "B", "B", "C", "C", "D"]);
    expect(summarizeAssessmentEntries([complete, { ...complete, attendance: "40", certified: "no", result: "Fail", trainingStatus: "dropout" }])).toEqual({
      certified: 1,
      dropout: 1,
      fail: 1,
      highestAttendance: 92,
      lowestAttendance: 40,
      pass: 1,
    });
  });
});
