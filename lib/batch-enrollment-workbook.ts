import type { Workbook, Worksheet } from "exceljs";

import { addListValidation, workbookToArrayBuffer } from "@/lib/spreadsheet/excel-template";
import { excelRowNumber } from "@/lib/spreadsheet/shared";

export const BATCH_ENROLLMENT_SHEET = "Learners";
export const BATCH_ENROLLMENT_METADATA_SHEET = "Metadata";
export const BATCH_ENROLLMENT_PURPOSE_SINGLE = "single-batch";
export const BATCH_ENROLLMENT_PURPOSE_MULTI = "multi-batch";
export const BATCH_ENROLLMENT_HEADERS = [
  "Enroll?",
  "Candidate ID",
  "SIDH Candidate ID",
  "Learner Name",
  "Phone",
  "Center",
  "Course",
] as const;

export type BatchEnrollmentWorkbookCandidate = {
  candidateId: string;
  centerName?: string | null;
  fullName: string;
  mobileNumber: string;
  sidhCandidateId?: string | null;
};

export type BatchEnrollmentWorkbookPurpose =
  | typeof BATCH_ENROLLMENT_PURPOSE_MULTI
  | typeof BATCH_ENROLLMENT_PURPOSE_SINGLE;

export type BatchEnrollmentWorkbookMetadata = {
  batchCode: string;
  batchId: string;
  batchName: string;
  centerId?: string;
  centerName?: string;
  courseId: string;
  courseName: string;
  purpose?: BatchEnrollmentWorkbookPurpose;
};

export type ParsedBatchEnrollmentMetadata = {
  batchCode: string;
  batchId: string;
  batchName: string;
  centerId: string;
  centerName: string;
  courseId: string;
  courseName: string;
  purpose: BatchEnrollmentWorkbookPurpose;
};

export type ParsedBatchEnrollmentRow = {
  candidateId: string;
  errors: Array<{ field?: string; message: string }>;
  rowNumber: number;
};

type WorkbookSheet = {
  name: string;
  rows: Array<Record<string, unknown>>;
};

function styleHeader(sheet: Worksheet, rowNumber = 1) {
  const row = sheet.getRow(rowNumber);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  row.alignment = { vertical: "middle" };
}

export function formatBatchEnrollmentLabel(input: {
  batchCode?: string | null;
  batchId?: string | null;
  batchName?: string | null;
}) {
  const name = String(input.batchName ?? "").trim();
  const code = String(input.batchCode ?? "").trim();
  const id = String(input.batchId ?? "").trim();
  if (name && code && name !== code) {
    return `${name} (${code})`;
  }
  return name || code || id || "unknown batch";
}

export function isMultiBatchEnrollmentWorkbook(metadata: Pick<ParsedBatchEnrollmentMetadata, "purpose">) {
  return metadata.purpose === BATCH_ENROLLMENT_PURPOSE_MULTI;
}

function setupInstructionsSheet(workbook: Workbook, metadata: BatchEnrollmentWorkbookMetadata) {
  const sheet = workbook.addWorksheet("Instructions");
  const isMulti = metadata.purpose === BATCH_ENROLLMENT_PURPOSE_MULTI;
  sheet.addRow([isMulti ? "Fill multiple batches" : "Bulk batch enrollment"]);
  sheet.addRow(["Course", metadata.courseName]);
  if (isMulti) {
    sheet.addRow(["Training center", metadata.centerName || metadata.centerId || ""]);
  } else {
    sheet.addRow(["Batch", `${metadata.batchName} (${metadata.batchCode})`]);
  }
  sheet.addRow([]);
  sheet.addRow(["How to use"]);
  sheet.addRow(['1. Open the "Learners" sheet.']);
  sheet.addRow(['2. Set "Enroll?" to Yes only for learners you want to add.']);
  sheet.addRow(["3. Do not change Candidate ID or workbook metadata."]);
  sheet.addRow(
    isMulti
      ? ["4. Upload this workbook on Fill multiple batches. Learners fill remaining seats in the batch order you selected."]
      : ["4. Upload this workbook and review validation before committing."],
  );
  sheet.getColumn(1).width = 72;
  sheet.getColumn(2).width = 40;
  sheet.getRow(1).font = { bold: true, size: 16 };
  sheet.getRow(5).font = { bold: true };
}

function setupMetadataSheet(workbook: Workbook, metadata: BatchEnrollmentWorkbookMetadata) {
  const sheet = workbook.addWorksheet(BATCH_ENROLLMENT_METADATA_SHEET);
  sheet.addRow(["Field", "Value"]);
  sheet.addRow(["Purpose", metadata.purpose ?? BATCH_ENROLLMENT_PURPOSE_SINGLE]);
  sheet.addRow(["Batch ID", metadata.batchId]);
  sheet.addRow(["Batch Code", metadata.batchCode]);
  sheet.addRow(["Batch Name", metadata.batchName]);
  sheet.addRow(["Course ID", metadata.courseId]);
  sheet.addRow(["Course Name", metadata.courseName]);
  sheet.addRow(["Center ID", metadata.centerId ?? ""]);
  sheet.addRow(["Center Name", metadata.centerName ?? ""]);
  sheet.state = "veryHidden";
}

export async function buildBatchEnrollmentWorkbook(
  metadata: BatchEnrollmentWorkbookMetadata,
  candidates: BatchEnrollmentWorkbookCandidate[],
) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "NSDC";
  workbook.created = new Date();

  setupInstructionsSheet(workbook, metadata);
  setupMetadataSheet(workbook, metadata);

  const sheet = workbook.addWorksheet(BATCH_ENROLLMENT_SHEET, {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  sheet.addRow([...BATCH_ENROLLMENT_HEADERS]);

  for (const candidate of candidates) {
    sheet.addRow([
      "",
      candidate.candidateId,
      candidate.sidhCandidateId ?? "",
      candidate.fullName,
      candidate.mobileNumber,
      candidate.centerName ?? "",
      metadata.courseName,
    ]);
  }

  styleHeader(sheet);
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, candidates.length + 1), column: BATCH_ENROLLMENT_HEADERS.length },
  };
  sheet.columns = [
    { width: 13 },
    { width: 26 },
    { width: 24 },
    { width: 32 },
    { width: 18 },
    { width: 28 },
    { width: 32 },
  ];
  addListValidation(sheet, `A2:A${Math.max(candidates.length + 1, 500)}`, '"Yes,No"', { allowBlank: true });

  return workbookToArrayBuffer(workbook);
}

function normalize(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeKey(value: unknown) {
  return normalize(value).toLowerCase();
}

export function parseBatchEnrollmentWorkbook(sheets: WorkbookSheet[]): {
  hasLearnerSheet: boolean;
  hasMetadataSheet: boolean;
  metadata: ParsedBatchEnrollmentMetadata;
  selectedRows: ParsedBatchEnrollmentRow[];
} {
  const learnerSheet = sheets.find((sheet) => normalizeKey(sheet.name) === BATCH_ENROLLMENT_SHEET.toLowerCase());
  const metadataSheet = sheets.find(
    (sheet) => normalizeKey(sheet.name) === BATCH_ENROLLMENT_METADATA_SHEET.toLowerCase(),
  );

  const metadata = new Map<string, string>();
  for (const row of metadataSheet?.rows ?? []) {
    const field = normalizeKey(row.Field);
    if (field) {
      metadata.set(field, normalize(row.Value));
    }
  }

  const selectedRows: ParsedBatchEnrollmentRow[] = [];
  for (const [index, row] of (learnerSheet?.rows ?? []).entries()) {
    const selection = normalizeKey(row["Enroll?"]);
    if (!selection || selection === "no" || selection === "n" || selection === "false" || selection === "0") {
      continue;
    }

    const rowNumber = excelRowNumber(row, index);
    const candidateId = normalize(row["Candidate ID"]);
    const errors: ParsedBatchEnrollmentRow["errors"] = [];

    if (!["yes", "y", "true", "1"].includes(selection)) {
      errors.push({ field: "Enroll?", message: 'Enroll? must be "Yes" or "No"' });
    }
    if (!candidateId) {
      errors.push({ field: "Candidate ID", message: "Candidate ID is required for selected learners" });
    }

    selectedRows.push({
      candidateId: candidateId || `(missing row ${rowNumber})`,
      errors,
      rowNumber,
    });
  }

  return {
    hasLearnerSheet: Boolean(learnerSheet),
    hasMetadataSheet: Boolean(metadataSheet),
    metadata: {
      batchCode: metadata.get("batch code") ?? "",
      batchId: metadata.get("batch id") ?? "",
      batchName: metadata.get("batch name") ?? "",
      centerId: metadata.get("center id") ?? "",
      centerName: metadata.get("center name") ?? "",
      courseId: metadata.get("course id") ?? "",
      courseName: metadata.get("course name") ?? "",
      purpose:
        metadata.get("purpose") === BATCH_ENROLLMENT_PURPOSE_MULTI
          ? BATCH_ENROLLMENT_PURPOSE_MULTI
          : BATCH_ENROLLMENT_PURPOSE_SINGLE,
    },
    selectedRows,
  };
}
