import { describe, expect, it } from "vitest";

import {
  BATCH_ENROLLMENT_PURPOSE_MULTI,
  BATCH_ENROLLMENT_PURPOSE_SINGLE,
  buildBatchEnrollmentWorkbook,
  formatBatchEnrollmentLabel,
  parseBatchEnrollmentWorkbook,
} from "@/lib/batch-enrollment-workbook";
import { readWorkbookSheetsFromArrayBuffer } from "@/lib/spreadsheet/node";

const metadata = {
  batchCode: "BATCH-001",
  batchId: "bat_001",
  batchName: "Retail Batch",
  courseId: "course_001",
  courseName: "Retail Sales Associate",
};

const candidates = [
  {
    candidateId: "cand_001",
    centerName: "Training Center 1",
    fullName: "Asha",
    mobileNumber: "9876543210",
    sidhCandidateId: "CAN_001",
  },
  {
    candidateId: "cand_002",
    centerName: "Training Center 1",
    fullName: "Biju",
    mobileNumber: "9876543211",
    sidhCandidateId: "CAN_002",
  },
];

async function editWorkbook(
  buffer: ArrayBuffer,
  edit: (workbook: import("exceljs").Workbook) => void,
) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  edit(workbook);
  const edited = await workbook.xlsx.writeBuffer();
  const nodeBuffer = Buffer.from(edited);
  return nodeBuffer.buffer.slice(nodeBuffer.byteOffset, nodeBuffer.byteOffset + nodeBuffer.byteLength) as ArrayBuffer;
}

describe("batch enrollment workbook", () => {
  it("round-trips selected learners and protected batch metadata", async () => {
    const buffer = await buildBatchEnrollmentWorkbook(metadata, candidates);
    const edited = await editWorkbook(buffer, (workbook) => {
      workbook.getWorksheet("Learners")!.getCell("A2").value = "Yes";
      workbook.getWorksheet("Learners")!.getCell("A3").value = "No";
    });
    const parsed = parseBatchEnrollmentWorkbook(
      await readWorkbookSheetsFromArrayBuffer(edited, { defaultValue: "" }),
    );

    expect(parsed.hasLearnerSheet).toBe(true);
    expect(parsed.hasMetadataSheet).toBe(true);
    expect(parsed.metadata).toEqual({
      batchCode: "BATCH-001",
      batchId: "bat_001",
      batchName: "Retail Batch",
      centerId: "",
      centerName: "",
      courseId: "course_001",
      courseName: "Retail Sales Associate",
      purpose: BATCH_ENROLLMENT_PURPOSE_SINGLE,
    });
    expect(parsed.selectedRows).toEqual([
      { candidateId: "cand_001", errors: [], rowNumber: 2 },
    ]);
  });

  it("keeps invalid selections and missing IDs as row-level errors", async () => {
    const buffer = await buildBatchEnrollmentWorkbook(metadata, candidates);
    const edited = await editWorkbook(buffer, (workbook) => {
      const sheet = workbook.getWorksheet("Learners")!;
      sheet.getCell("A2").value = "Maybe";
      sheet.getCell("B2").value = "";
    });
    const parsed = parseBatchEnrollmentWorkbook(
      await readWorkbookSheetsFromArrayBuffer(edited, { defaultValue: "" }),
    );

    expect(parsed.selectedRows[0]).toMatchObject({
      candidateId: "(missing row 2)",
      rowNumber: 2,
    });
    expect(parsed.selectedRows[0]?.errors.map((error) => error.field)).toEqual([
      "Enroll?",
      "Candidate ID",
    ]);
  });

  it("creates a workbook with a Yes/No dropdown and readable instructions", async () => {
    const buffer = await buildBatchEnrollmentWorkbook(metadata, candidates);
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    expect(workbook.getWorksheet("Instructions")?.getCell("A1").value).toBe("Learners for one batch");
    expect(workbook.getWorksheet("Metadata")?.state).toBe("veryHidden");
    expect(workbook.getWorksheet("Learners")?.getCell("A2").dataValidation).toMatchObject({
      type: "list",
      formulae: ['"Yes,No"'],
    });
  });

  it("labels a batch from name and code", () => {
    expect(formatBatchEnrollmentLabel({ batchCode: "BFP202609107701", batchName: "FY 26-27 B1" })).toBe(
      "FY 26-27 B1 (BFP202609107701)",
    );
  });

  it("stores multi-batch purpose and center metadata", async () => {
    const buffer = await buildBatchEnrollmentWorkbook(
      {
        ...metadata,
        batchCode: "MULTI",
        batchId: "",
        batchName: "Multiple batches",
        centerId: "tc_001",
        centerName: "Training Center 1",
        purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
      },
      candidates,
    );
    const parsed = parseBatchEnrollmentWorkbook(
      await readWorkbookSheetsFromArrayBuffer(buffer, { defaultValue: "" }),
    );

    expect(parsed.metadata.purpose).toBe(BATCH_ENROLLMENT_PURPOSE_MULTI);
    expect(parsed.metadata.centerId).toBe("tc_001");
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    expect(workbook.getWorksheet("Instructions")?.getCell("A1").value).toBe("Learners for many batches");
  });
});
