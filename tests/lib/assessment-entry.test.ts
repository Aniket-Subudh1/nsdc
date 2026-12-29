import { describe, expect, it } from "vitest";

import {
  applyBatchNumber,
  type AssessmentEntry,
  EMPTY_ASSESSMENT_ENTRY,
  gradeFromPercentage,
  listAssessmentEntryProblems,
  markOwnNumbers,
  readWholePercentage,
  summarizeAssessmentEntries,
  updateAssessmentEntry,
  USUAL_ASSESSMENT_ENTRY,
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

  it("prefills a new draft with 100% attendance, 100% score and grade A", () => {
    const draft = { ...USUAL_ASSESSMENT_ENTRY, certificateName: "Rice" };
    expect(draft).toEqual({ attendance: "100", certificateName: "Rice", certified: "yes", grade: "A", result: "Pass", score: "100", trainingStatus: "completed" });
    expect(listAssessmentEntryProblems(draft)).toEqual([]);
    expect(updateAssessmentEntry(USUAL_ASSESSMENT_ENTRY, { trainingStatus: "dropout" })).toMatchObject({ certified: "no", result: "Fail" });
  });

  it("gives everyone the batch's number except learners who have their own", () => {
    const row = { entry: USUAL_ASSESSMENT_ENTRY, own: { attendance: false, score: false } };
    const typed = markOwnNumbers({ ...row, entry: { ...row.entry, attendance: "62" } }, { attendance: "62" });
    const numbers = (rows: Array<typeof row>) => rows.map(({ entry }) => entry.attendance);
    const first = applyBatchNumber([row, typed], "attendance", "9");
    expect(numbers(applyBatchNumber(first, "attendance", "91"))).toEqual(["91", "62"]);
    // Another change leaves it theirs; emptying the box gives it back.
    expect(markOwnNumbers(typed, { result: "Fail" }).own.attendance).toBe(true);
    expect(numbers(applyBatchNumber([markOwnNumbers(typed, { attendance: " " })], "attendance", "90"))).toEqual(["90"]);
    expect(applyBatchNumber([typed], "score", "70")[0]!.entry).toMatchObject({ attendance: "62", score: "70" });
    const scoreChange = { score: "0" };
    const ownScore = markOwnNumbers({ ...typed, entry: updateAssessmentEntry(typed.entry, scoreChange) }, scoreChange);
    expect(applyBatchNumber([row, ownScore], "score", "74").map(({ entry }) => [entry.score, entry.grade])).toEqual([["74", "B"], ["0", "D"]]);
  });

  it("fills in the grade from the score, and keeps a grade someone chose", () => {
    const scored = updateAssessmentEntry(USUAL_ASSESSMENT_ENTRY, { score: "66" });
    expect(scored.grade).toBe("B");
    expect(updateAssessmentEntry(scored, { score: "85" }).grade).toBe("A");
    expect(updateAssessmentEntry(scored, { score: "" }).grade).toBe("");
    const chosen = updateAssessmentEntry(scored, { grade: "A+" });
    expect(updateAssessmentEntry(chosen, { score: "45" }).grade).toBe("A+");
    expect(updateAssessmentEntry(scored, { grade: "C", score: "90" }).grade).toBe("C");
    expect(applyBatchNumber([{ entry: USUAL_ASSESSMENT_ENTRY, own: { attendance: false, score: false } }], "score", "72")[0]!.entry.grade).toBe("B");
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
