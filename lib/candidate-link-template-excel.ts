import type { Workbook } from "exceljs";

import { addLocationAndCourseValidations, setupCandidateListSources } from "@/lib/candidate-excel-workbook";
import type { CandidateImportTemplateOptions } from "@/lib/candidate-import-template-workbook";
import { addListValidation, downloadExcelWorkbook } from "@/lib/spreadsheet/excel-template";

export const MAX_CANDIDATE_LINK_ROWS = 2_000;

/** Help the person filling the file identify learners. The upload ignores them: nothing is saved or sent to SIDH. */
export const CANDIDATE_LINK_REFERENCE_HEADERS = [
  "State",
  "District",
  "Sector (reference only)",
  "Course (reference only)",
] as const;

export const CANDIDATE_LINK_TEMPLATE_HEADERS = [
  "SIDH Candidate ID",
  "Full Name",
  "Mobile",
  "DOB (DD/MM/YYYY)",
  "Program",
  "Center Name",
  ...CANDIDATE_LINK_REFERENCE_HEADERS,
] as const;

const REFERENCE_NOTE = "For your reference only. This column is not saved and is not sent to SIDH.";

// No sample row: every filled row is a real learner, so a left-over sample would be linked as one.
export function buildCandidateLinkTemplateWorkbook(workbook: Workbook, options: CandidateImportTemplateOptions) {
  const sheet = workbook.addWorksheet("Link Learners", { views: [{ state: "frozen", ySplit: 1 }] });
  const listsSheet = workbook.addWorksheet("Lists");
  listsSheet.state = "veryHidden";

  const sources = setupCandidateListSources(workbook, listsSheet, options);

  sheet.addRow([...CANDIDATE_LINK_TEMPLATE_HEADERS]);
  sheet.getRow(1).font = { bold: true };
  [22, 30, 16, 20, 26, 40, 18, 22, 28, 40].forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
  // Text format keeps IDs and mobiles as typed, and stops Excel from swapping day and month.
  for (const column of [1, 3, 4]) {
    sheet.getColumn(column).numFmt = "@";
  }

  const firstReferenceColumn = CANDIDATE_LINK_TEMPLATE_HEADERS.length - CANDIDATE_LINK_REFERENCE_HEADERS.length + 1;
  for (let column = firstReferenceColumn; column <= CANDIDATE_LINK_TEMPLATE_HEADERS.length; column += 1) {
    const cell = sheet.getCell(1, column);
    cell.note = REFERENCE_NOTE;
    cell.font = { bold: true, color: { argb: "FF475569" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
  }

  const lastRow = MAX_CANDIDATE_LINK_ROWS + 1;
  addListValidation(sheet, `E2:E${lastRow}`, sources.programSource, { allowBlank: false });
  if (sources.centerSource) {
    addListValidation(sheet, `F2:F${lastRow}`, sources.centerSource, { allowBlank: false });
  }
  addLocationAndCourseValidations(sheet, sources, { state: "G", district: "H", sector: "I", course: "J" }, lastRow);

  return workbook;
}

export async function downloadCandidateLinkTemplateWorkbook(fileName: string, options: CandidateImportTemplateOptions) {
  const ExcelJS = (await import("exceljs")).default;
  await downloadExcelWorkbook(fileName, buildCandidateLinkTemplateWorkbook(new ExcelJS.Workbook(), options));
}
