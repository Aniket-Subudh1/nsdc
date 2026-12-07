import type { Workbook } from "exceljs";

import { addListValidation, downloadExcelWorkbook, writeListColumn } from "@/lib/spreadsheet/excel-template";

export const MAX_CANDIDATE_LINK_ROWS = 2_000;

export const CANDIDATE_LINK_TEMPLATE_HEADERS = [
  "SIDH Candidate ID",
  "Full Name",
  "Mobile",
  "DOB (DD/MM/YYYY)",
  "Program",
  "Center Name",
] as const;

type CandidateLinkTemplateOptions = { centerNames: string[]; programNames: string[] };

// No sample row: every filled row is a real learner, so a left-over sample would be linked as one.
export function buildCandidateLinkTemplateWorkbook(workbook: Workbook, options: CandidateLinkTemplateOptions) {
  const sheet = workbook.addWorksheet("Link Learners", { views: [{ state: "frozen", ySplit: 1 }] });
  const listsSheet = workbook.addWorksheet("Lists");
  listsSheet.state = "veryHidden";

  const programSource = writeListColumn(listsSheet, 1, options.programNames);
  const centerSource = writeListColumn(listsSheet, 2, options.centerNames);

  sheet.addRow([...CANDIDATE_LINK_TEMPLATE_HEADERS]);
  sheet.getRow(1).font = { bold: true };
  [22, 30, 16, 20, 26, 40].forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
  // Text format keeps IDs and mobiles as typed, and stops Excel from swapping day and month.
  for (const column of [1, 3, 4]) {
    sheet.getColumn(column).numFmt = "@";
  }

  const lastRow = MAX_CANDIDATE_LINK_ROWS + 1;
  addListValidation(sheet, `E2:E${lastRow}`, programSource, { allowBlank: false });
  if (centerSource) {
    addListValidation(sheet, `F2:F${lastRow}`, centerSource, { allowBlank: false });
  }

  return workbook;
}

export async function downloadCandidateLinkTemplateWorkbook(fileName: string, options: CandidateLinkTemplateOptions) {
  const ExcelJS = (await import("exceljs")).default;
  await downloadExcelWorkbook(fileName, buildCandidateLinkTemplateWorkbook(new ExcelJS.Workbook(), options));
}
