import type { Cell, Workbook } from "exceljs";

import { type AssessmentEntry, readWholePercentage } from "@/lib/assessment-entry";
import { ASSESSMENT_EXCEL_HEADERS, parseAssessmentExcelObjects, type AssessmentExcelRow } from "@/lib/assessment-excel";
import { addListValidation, buildInlineListFormula, downloadExcelWorkbook } from "@/lib/spreadsheet/excel-template";

export type AssessmentTemplateLearner = {
  candidateId: string;
  candidateName: string | null;
  entry: AssessmentEntry;
  sidhCandidateId: string | null;
};

/** The text a person sees in the cell. A percentage cell holds 0.85 for "85%", which must not be read as 0.85 or 1. */
export function assessmentCellText(cell: Pick<Cell, "numFmt" | "value">): string {
  const raw = cell.value;
  if (raw === null || raw === undefined) {
    return "";
  }
  if (typeof raw === "object" && "result" in raw) {
    return assessmentCellText({ numFmt: cell.numFmt, value: raw.result ?? null } as Pick<Cell, "numFmt" | "value">);
  }
  if (typeof raw === "object" && "richText" in raw) {
    return raw.richText.map((part) => part.text).join("").trim();
  }
  if (typeof raw === "object" && "text" in raw) {
    return String(raw.text ?? "").trim();
  }
  if (typeof raw === "number" && /%/.test(cell.numFmt ?? "")) {
    return String(Number((raw * 100).toFixed(4)));
  }
  return String(raw).trim();
}

/** A number where it is one, so Excel can sum it; anything else exactly as typed. */
const asNumberOrText = (value: string) => readWholePercentage(value) ?? value;

export function buildAssessmentExcelWorkbook(workbook: Workbook, learners: AssessmentTemplateLearner[]) {
  const sheet = workbook.addWorksheet("Assessment");
  sheet.addRow([...ASSESSMENT_EXCEL_HEADERS]);
  sheet.getRow(1).font = { bold: true };

  for (const { candidateId, candidateName, entry, sidhCandidateId } of learners) {
    sheet.addRow([
      candidateId,
      sidhCandidateId ?? "",
      candidateName ?? "",
      entry.trainingStatus,
      asNumberOrText(entry.attendance),
      entry.result,
      asNumberOrText(entry.score),
      entry.grade,
      entry.certified === "yes" ? "Yes" : entry.certified === "no" ? "No" : "",
      entry.certificateName,
    ]);
  }

  const lastRow = Math.max(learners.length + 1, 2);
  addListValidation(sheet, `D2:D${lastRow}`, buildInlineListFormula(["completed", "dropout"]), { allowBlank: false });
  addListValidation(sheet, `F2:F${lastRow}`, buildInlineListFormula(["Pass", "Fail"]), { allowBlank: false });
  addListValidation(sheet, `I2:I${lastRow}`, buildInlineListFormula(["Yes", "No"]), { allowBlank: false });

  sheet.columns = ASSESSMENT_EXCEL_HEADERS.map((header) => ({
    header,
    width: Math.max(18, header.length + 4),
  }));

  return workbook;
}

export async function downloadAssessmentExcelWorkbook(fileName: string, learners: AssessmentTemplateLearner[]) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = buildAssessmentExcelWorkbook(new ExcelJS.Workbook(), learners);
  await downloadExcelWorkbook(fileName, workbook);
}

export function readAssessmentWorksheet(workbook: Workbook): AssessmentExcelRow[] {
  const sheet = workbook.getWorksheet("Assessment") ?? workbook.worksheets[0];
  if (!sheet) {
    return [];
  }

  const headers: string[] = [];
  sheet.getRow(1).eachCell((cell, column) => {
    headers[column] = assessmentCellText(cell);
  });

  const objects: Array<Record<string, unknown>> = [];
  const rowNumbers: number[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      return;
    }
    const record: Record<string, unknown> = {};
    headers.forEach((header, column) => {
      if (header) {
        record[header] = assessmentCellText(row.getCell(column));
      }
    });
    // Rows someone cleared still exist in the file.
    if (Object.values(record).some((value) => value !== "")) {
      objects.push(record);
      rowNumbers.push(rowNumber);
    }
  });

  return parseAssessmentExcelObjects(objects).map((row, index) => ({ ...row, rowNumber: rowNumbers[index]! }));
}

export async function parseAssessmentExcelFile(file: File): Promise<AssessmentExcelRow[]> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  return readAssessmentWorksheet(workbook);
}
