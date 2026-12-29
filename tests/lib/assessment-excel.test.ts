import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { type AssessmentEntry, EMPTY_ASSESSMENT_ENTRY, USUAL_ASSESSMENT_ENTRY } from "@/lib/assessment-entry";
import {
  applyAssessmentExcelRows,
  type AssessmentExcelLearner,
  extractSidhResponseMessage,
  formatSidhLifecycleLabel,
  parseAssessmentExcelObjects,
} from "@/lib/assessment-excel";
import { buildAssessmentExcelWorkbook, readAssessmentWorksheet } from "@/lib/assessment-excel-workbook";

const learner = (index: number, entry: Partial<AssessmentEntry> = {}): AssessmentExcelLearner => ({
  candidateId: `cand_${index}`,
  candidateName: `Learner ${index}`,
  entry: { ...EMPTY_ASSESSMENT_ENTRY, certificateName: "Mushroom Farming", ...entry },
  sidhCandidateId: `CAN_${index}`,
});

const row = (index: number, cells: Record<string, unknown> = {}) => ({
  "Candidate ID": `cand_${index}`,
  "SIDH Candidate ID": `CAN_${index}`,
  "Learner name": `Learner ${index}`,
  "Training status": "completed",
  "Attendance %": "90",
  Result: "Pass",
  "Score %": "88",
  Grade: "A",
  Certified: "Yes",
  "Certificate name": "Mushroom Farming",
  ...cells,
});

describe("assessment excel", () => {
  it("extracts the SIDH acceptance message", () => {
    expect(extractSidhResponseMessage({ message: "Updated batch with candidate in candidate collection" })).toBe(
      "Updated batch with candidate in candidate collection",
    );
  });

  it("formats SIDH lifecycle badges", () => {
    expect(formatSidhLifecycleLabel("assessed")).toBe("Assessed / Placement-ready");
    expect(formatSidhLifecycleLabel("certified")).toBe("Certified");
  });

  it("applies rows to the learners they belong to", () => {
    const result = applyAssessmentExcelRows([learner(1), learner(2)], parseAssessmentExcelObjects([row(1)]));
    expect(result.applied).toBe(1);
    expect(result.problems).toEqual([]);
    expect(result.rows[0]!.entry).toMatchObject({ attendance: "90", certified: "yes", result: "Pass", score: "88", trainingStatus: "completed" });
    expect(result.rows[1]!.entry).toEqual(learner(2).entry);
  });

  it("leaves blank cells blank: never Pass, never 100, never completed", () => {
    const [parsed] = parseAssessmentExcelObjects([row(1, { "Attendance %": "", Certified: "", Grade: "", Result: "", "Score %": "", "Training status": "" })]);
    expect(parsed!.entry).toMatchObject({ attendance: "", certified: "", grade: "", result: "", score: "", trainingStatus: "" });
    expect(parsed!.problems).toEqual([]);
  });

  it("names cells it does not understand instead of guessing", () => {
    const rows = parseAssessmentExcelObjects([row(1, { "Attendance %": "150", Certified: "maybe", Result: "Pas", "Score %": "87.5", "Training status": "ongoing" })]);
    const result = applyAssessmentExcelRows([learner(1)], rows);
    expect(result.rows[0]!.entry).toMatchObject({ attendance: "", certified: "", result: "", score: "", trainingStatus: "" });
    expect(result.problems).toEqual([
      'Row 2 (Learner 1): Attendance "150" must be a whole number from 0 to 100',
      'Row 2 (Learner 1): Certified "maybe" is not Yes or No',
      'Row 2 (Learner 1): Result "Pas" is not Pass or Fail',
      'Row 2 (Learner 1): Score "87.5" must be a whole number from 0 to 100',
      'Row 2 (Learner 1): Training status "ongoing" is not completed or dropout',
    ]);
  });

  it("does not use rows for strangers, repeated rows, or rows whose two IDs disagree", () => {
    const result = applyAssessmentExcelRows(
      [learner(1), learner(2)],
      parseAssessmentExcelObjects([row(1), row(1, { "Score %": "10" }), row(9), row(1, { "SIDH Candidate ID": "CAN_2" })]),
    );
    expect(result.applied).toBe(1);
    expect(result.rows[0]!.entry.score).toBe("88");
    expect(result.rows[1]!.entry.score).toBe("");
    expect(result.problems).toEqual([
      "Row 3 (Learner 1): this learner is already in row 2, so the row was not used",
      "Row 4 (Learner 9): this learner is not enrolled in this batch, so the row was not used",
      "Row 5 (Learner 1): Candidate ID and SIDH Candidate ID do not belong to the same learner, so the row was not used",
    ]);
  });

  it("refuses a file without the needed columns", () => {
    const { Result: _result, ...withoutResult } = row(1);
    expect(_result).toBe("Pass");
    expect(() => parseAssessmentExcelObjects([withoutResult])).toThrow(/no column "Result"/);
  });

  it("exports the draft defaults and lets Excel edits replace them", () => {
    const draft = { ...USUAL_ASSESSMENT_ENTRY, certificateName: "Mushroom Farming" };
    const learners = [learner(1, draft), learner(2, draft)];
    const workbook = buildAssessmentExcelWorkbook(new ExcelJS.Workbook(), learners);
    const sheet = workbook.getWorksheet("Assessment")!;
    expect([sheet.getCell("E2").value, sheet.getCell("G2").value, sheet.getCell("H2").value]).toEqual([100, 100, "A"]);
    sheet.getCell("E2").value = 85;
    sheet.getCell("G2").value = 65;
    sheet.getCell("H2").value = "B";

    const { rows, problems } = applyAssessmentExcelRows(learners, readAssessmentWorksheet(workbook));
    expect(problems).toEqual([]);
    expect(rows[0]!.entry).toMatchObject({ attendance: "85", score: "65", grade: "B" });
    expect(rows[1]!.entry).toMatchObject({ attendance: "100", score: "100", grade: "A" });
  });

  it("survives a round trip through Excel, including percentage cells, formulas and cleared rows", async () => {
    const workbook = buildAssessmentExcelWorkbook(new ExcelJS.Workbook(), [learner(1), learner(2, { attendance: "75", score: "0" }), learner(3)]);
    const sheet = workbook.getWorksheet("Assessment")!;
    for (const column of [4, 5, 6, 7, 9]) {
      expect(sheet.getCell(2, column).value === null || sheet.getCell(2, column).value === "").toBe(true);
    }
    sheet.getCell("D2").value = "completed";
    sheet.getCell("E2").value = 0.85;
    sheet.getCell("E2").numFmt = "0%";
    sheet.getCell("F2").value = "Pass";
    sheet.getCell("G2").value = { formula: "80+8", result: 88 } as ExcelJS.CellFormulaValue;
    sheet.getCell("I2").value = "Yes";
    for (let column = 1; column <= 10; column += 1) {
      sheet.getCell(4, column).value = null;
    }

    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
    const rows = readAssessmentWorksheet(reopened);
    expect(rows.map((item) => item.rowNumber)).toEqual([2, 3]);
    expect(rows[0]!.entry).toMatchObject({ attendance: "85", certified: "yes", result: "Pass", score: "88", trainingStatus: "completed" });
    expect(rows[1]!.entry).toMatchObject({ attendance: "75", result: "", score: "0" });
  });
});
