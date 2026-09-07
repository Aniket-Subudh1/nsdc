import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildBatchEnrollmentWorkbook } from "@/lib/batch-enrollment-workbook";

const mocks = vi.hoisted(() => ({
  batchCandidateFind: vi.fn(),
  batchFindOne: vi.fn(),
  candidateCountDocuments: vi.fn(),
  candidateFind: vi.fn(),
  connectToDatabase: vi.fn(),
  courseFindOne: vi.fn(),
  enrollmentJobCreate: vi.fn(),
  enrollmentRowInsertMany: vi.fn(),
  evaluateCandidateBatchAssignment: vi.fn(),
  listConflictingCandidateIdsForBatch: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/server/mongodb", () => ({
  connectToDatabase: mocks.connectToDatabase,
}));

vi.mock("@/lib/server/models/batch", () => ({
  BatchModel: {
    findOne: mocks.batchFindOne,
  },
}));

vi.mock("@/lib/server/models/course", () => ({
  CourseModel: {
    findOne: mocks.courseFindOne,
  },
}));

vi.mock("@/lib/server/models/candidate", () => ({
  CandidateModel: {
    countDocuments: mocks.candidateCountDocuments,
    find: mocks.candidateFind,
  },
}));

vi.mock("@/lib/server/models/batch-candidate", () => ({
  BatchCandidateModel: {
    find: mocks.batchCandidateFind,
  },
}));

vi.mock("@/lib/server/models/batch-enrollment-job", () => ({
  BatchEnrollmentJobModel: {
    create: mocks.enrollmentJobCreate,
  },
}));

vi.mock("@/lib/server/models/batch-enrollment-row", () => ({
  BatchEnrollmentRowModel: {
    insertMany: mocks.enrollmentRowInsertMany,
  },
}));

vi.mock("@/lib/server/services/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
}));

vi.mock("@/lib/server/services/batches", () => ({
  addCandidatesToBatch: vi.fn(),
  evaluateCandidateBatchAssignment: mocks.evaluateCandidateBatchAssignment,
  listConflictingCandidateIdsForBatch: mocks.listConflictingCandidateIdsForBatch,
}));

import {
  buildBatchEnrollmentTemplate,
  createBatchEnrollmentJobFromWorkbook,
} from "@/lib/server/services/batch-enrollment-jobs";

const actor = {
  permissions: [],
  sessionId: "ses_001",
  user: {
    centerIds: [],
    email: "admin@example.com",
    id: "usr_001",
    lastLoginAt: null,
    mobileNumber: null,
    mustChangePassword: false,
    name: "Platform Admin",
    role: "platform_admin",
    roles: ["platform_admin"],
    status: "active",
  },
};

const batch = {
  allowCandidateOverlap: false,
  batchCode: "BATCH-001",
  batchId: "bat_001",
  batchName: "Retail Batch",
  batchSize: 2,
  candidateCount: 0,
  centerId: "tc_001",
  courseId: "course_001",
  endDate: new Date("2026-02-01"),
  startDate: new Date("2026-01-01"),
};

const course = {
  courseId: "course_001",
  courseName: "Retail Sales Associate",
  minimumAge: 18,
  programIds: ["prg_001"],
};

function candidate(index: number) {
  const suffix = String(index).padStart(3, "0");
  return {
    candidateId: `cand_${suffix}`,
    centerId: "tc_001",
    dateOfBirth: new Date("2000-01-01"),
    fullName: `Learner ${suffix}`,
    mobileNumber: `9876543${suffix}`,
    programId: "prg_001",
    registrationMode: "internal_registration",
    sidhCandidateId: `CAN_${suffix}`,
    syncState: { status: "synced" },
  };
}

function selectQuery<T>(value: T) {
  return { select: vi.fn().mockResolvedValue(value) };
}

function sortedLimitedLeanQuery<T>(value: T) {
  return {
    sort: vi.fn().mockReturnValue({
      limit: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue(value),
      }),
    }),
  };
}

async function selectedWorkbook(
  workbookBatchId = "bat_001",
  workbookCandidates = [candidate(1)],
) {
  const buffer = await buildBatchEnrollmentWorkbook(
    {
      batchCode: "BATCH-001",
      batchId: workbookBatchId,
      batchName: "Retail Batch",
      courseId: "course_001",
      courseName: "Retail Sales Associate",
    },
    workbookCandidates,
  );
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet("Learners")!;
  workbookCandidates.forEach((_, index) => {
    sheet.getCell(index + 2, 1).value = "Yes";
  });
  const output = await workbook.xlsx.writeBuffer();
  const nodeBuffer = Buffer.from(output);
  return nodeBuffer.buffer.slice(nodeBuffer.byteOffset, nodeBuffer.byteOffset + nodeBuffer.byteLength) as ArrayBuffer;
}

describe("batch enrollment workbook service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.courseFindOne.mockReturnValue(selectQuery(course));
    mocks.batchCandidateFind.mockReturnValue(selectQuery([]));
    mocks.candidateCountDocuments.mockResolvedValue(0);
    mocks.listConflictingCandidateIdsForBatch.mockResolvedValue([]);
    mocks.evaluateCandidateBatchAssignment.mockReturnValue({ status: "valid", errors: [] });
    mocks.enrollmentJobCreate.mockImplementation(async (value: Record<string, unknown>) => ({
      ...value,
      committedAt: null,
      createdAt: new Date("2026-09-07"),
      updatedAt: new Date("2026-09-07"),
    }));
    mocks.enrollmentRowInsertMany.mockResolvedValue([]);
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it("downloads every learner allowed by the shared batch eligibility filter", async () => {
    const learner = candidate(1);
    mocks.batchCandidateFind.mockReturnValue(selectQuery([{ candidateId: "cand_existing" }]));
    mocks.listConflictingCandidateIdsForBatch.mockResolvedValue(["cand_current_batch"]);
    mocks.candidateCountDocuments.mockResolvedValue(1);
    mocks.candidateFind.mockReturnValue(sortedLimitedLeanQuery([learner]));

    const template = await buildBatchEnrollmentTemplate(actor as never, "bat_001");
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(template.buffer);
    const learners = workbook.getWorksheet("Learners")!;

    expect(template.total).toBe(1);
    expect(learners.getCell(2, 2).value).toBe("cand_001");
    expect(learners.getCell(2, 4).value).toBe("Learner 001");
    expect(mocks.candidateCountDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: { $nin: ["cand_existing", "cand_current_batch"] },
        sidhCandidateId: { $exists: true, $ne: null, $nin: [""] },
      }),
    );
    expect(mocks.candidateFind).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: { $nin: ["cand_existing", "cand_current_batch"] },
      }),
    );
  });

  it("stages selected learners from a workbook", async () => {
    const learner = candidate(1);
    mocks.candidateFind.mockReturnValue(selectQuery([learner]));

    const job = await createBatchEnrollmentJobFromWorkbook(
      actor as never,
      "bat_001",
      "batch_enrollment.xlsx",
      await selectedWorkbook(),
      "req_001",
    );

    expect(job).toMatchObject({
      batchId: "bat_001",
      duplicateRows: 0,
      invalidRows: 0,
      totalRows: 1,
      validRows: 1,
    });
    expect(mocks.enrollmentRowInsertMany).toHaveBeenCalledWith([
      expect.objectContaining({
        candidateId: "cand_001",
        rowNumber: 2,
        status: "valid",
      }),
    ]);
  });

  it("revalidates uploaded learners against current batch conflicts", async () => {
    const learner = candidate(1);
    mocks.candidateFind.mockReturnValue(selectQuery([learner]));
    mocks.listConflictingCandidateIdsForBatch.mockResolvedValue(["cand_001"]);
    mocks.evaluateCandidateBatchAssignment.mockImplementation((
      _batch: unknown,
      _course: unknown,
      selectedCandidate: { candidateId: string },
      context: { conflictingCandidateIds: Set<string> },
    ) => context.conflictingCandidateIds.has(selectedCandidate.candidateId)
      ? {
          status: "invalid",
          errors: [{ field: "candidateId", message: "Learner is already enrolled in a batch that has not ended" }],
        }
      : { status: "valid", errors: [] });

    const job = await createBatchEnrollmentJobFromWorkbook(
      actor as never,
      "bat_001",
      "conflict.xlsx",
      await selectedWorkbook(),
    );

    expect(job).toMatchObject({ invalidRows: 1, validRows: 0 });
    expect(mocks.enrollmentRowInsertMany).toHaveBeenCalledWith([
      expect.objectContaining({
        candidateId: "cand_001",
        status: "invalid",
        validationErrors: [
          expect.objectContaining({ field: "candidateId" }),
        ],
      }),
    ]);
  });

  it("rejects a workbook downloaded for another batch", async () => {
    await expect(
      createBatchEnrollmentJobFromWorkbook(
        actor as never,
        "bat_001",
        "wrong_batch.xlsx",
        await selectedWorkbook("bat_other"),
      ),
    ).rejects.toMatchObject({
      errorCode: "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
    });

    expect(mocks.enrollmentJobCreate).not.toHaveBeenCalled();
  });

  it("reports duplicate selections and capacity overflow per row", async () => {
    const first = candidate(1);
    const second = candidate(2);
    mocks.candidateFind.mockReturnValue(selectQuery([first, second]));
    mocks.batchFindOne.mockResolvedValue({ ...batch, batchSize: 1 });

    const job = await createBatchEnrollmentJobFromWorkbook(
      actor as never,
      "bat_001",
      "capacity.xlsx",
      await selectedWorkbook("bat_001", [first, first, second]),
    );

    expect(job).toMatchObject({
      duplicateRows: 1,
      invalidRows: 1,
      totalRows: 3,
      validRows: 1,
    });
    expect(mocks.enrollmentRowInsertMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ candidateId: "cand_001", status: "duplicate" }),
        expect.objectContaining({ candidateId: "cand_002", status: "invalid" }),
      ]),
    );
  });
});
