import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildBatchEnrollmentWorkbook } from "@/lib/batch-enrollment-workbook";

const mocks = vi.hoisted(() => ({
  addLearners: vi.fn(),
  applyCompletedCourseEligibility: vi.fn(),
  batchCandidateFind: vi.fn(),
  batchFindOne: vi.fn(),
  candidateCountDocuments: vi.fn(),
  candidateFind: vi.fn(),
  connectToDatabase: vi.fn(),
  courseFindOne: vi.fn(),
  enrollmentJobCreate: vi.fn(),
  enrollmentJobDeleteMany: vi.fn(),
  enrollmentJobFindOne: vi.fn(),
  enrollmentRowDeleteMany: vi.fn(),
  enrollmentRowFind: vi.fn(),
  enrollmentRowInsertMany: vi.fn(),
  enrollmentRowUpdateMany: vi.fn(),
  evaluateCandidateBatchAssignment: vi.fn(),
  listConflictingCandidateIdsForBatch: vi.fn(),
  loadConflictingBatches: vi.fn(),
  trainingCenterFindOne: vi.fn(),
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
    deleteMany: mocks.enrollmentJobDeleteMany,
    findOne: mocks.enrollmentJobFindOne,
    updateOne: vi.fn(),
  },
}));

vi.mock("@/lib/server/models/batch-enrollment-row", () => ({
  BatchEnrollmentRowModel: {
    deleteMany: mocks.enrollmentRowDeleteMany,
    find: mocks.enrollmentRowFind,
    insertMany: mocks.enrollmentRowInsertMany,
    updateMany: mocks.enrollmentRowUpdateMany,
  },
}));

vi.mock("@/lib/server/models/training-center", () => ({
  TrainingCenterModel: {
    findOne: mocks.trainingCenterFindOne,
  },
}));

vi.mock("@/lib/server/services/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
}));

vi.mock("@/lib/server/services/batches", () => ({
  addLearners: mocks.addLearners,
  evaluateCandidateBatchAssignment: mocks.evaluateCandidateBatchAssignment,
  assertRosterCanChange: vi.fn(),
  listConflictingCandidateIdsForBatch: mocks.listConflictingCandidateIdsForBatch,
  loadConflictingBatches: mocks.loadConflictingBatches,
  loadBatchSidhIdHolders: vi.fn(async () => new Map()),
  // Same as the real helper: remember the first learner seen with each ID.
  rememberSidhIdHolder: (holders: Map<string, unknown> | undefined, learner: { sidhCandidateId?: string | null }) => {
    const id = (learner.sidhCandidateId ?? "").trim().toUpperCase();
    if (holders && id && !holders.has(id)) {
      holders.set(id, learner);
    }
  },
}));

vi.mock("@/lib/server/services/completed-course-learners", () => ({
  applyCompletedCourseEligibility: mocks.applyCompletedCourseEligibility,
}));

import { applyCompletedCourseListFilter } from "@/lib/completed-course-list-filter";
import { BATCH_ENROLLMENT_PURPOSE_MULTI } from "@/lib/batch-enrollment-workbook";
import {
  buildBatchEnrollmentTemplate,
  buildMultiBatchEnrollmentTemplate,
  commitMultiBatchEnrollmentJobs,
  createBatchEnrollmentJobFromWorkbook,
  createMultiBatchEnrollmentJobsFromWorkbook,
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
  extras: {
    batchCode?: string;
    batchName?: string;
    centerId?: string;
    courseId?: string;
    purpose?: "multi-batch" | "single-batch";
  } = {},
) {
  const buffer = await buildBatchEnrollmentWorkbook(
    {
      batchCode:
        extras.batchCode ?? (extras.purpose === BATCH_ENROLLMENT_PURPOSE_MULTI ? "MULTI" : "BATCH-001"),
      batchId: workbookBatchId,
      batchName:
        extras.batchName ?? (extras.purpose === BATCH_ENROLLMENT_PURPOSE_MULTI ? "Multiple batches" : "Retail Batch"),
      centerId: extras.centerId,
      centerName: extras.centerId ? "Training Center 1" : undefined,
      courseId: extras.courseId ?? "course_001",
      courseName: "Retail Sales Associate",
      purpose: extras.purpose,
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
    mocks.enrollmentJobDeleteMany.mockResolvedValue({ deletedCount: 0 });
    mocks.enrollmentRowDeleteMany.mockResolvedValue({ deletedCount: 0 });
    mocks.enrollmentRowUpdateMany.mockResolvedValue({ modifiedCount: 1 });
    mocks.addLearners.mockImplementation(async (_actor: unknown, _batchId: string, input: { candidateIds: string[] }) => ({ addedIds: input.candidateIds }));
    mocks.loadConflictingBatches.mockResolvedValue(new Map());
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.trainingCenterFindOne.mockReturnValue(selectQuery({ centerName: "Training Center 1" }));
    mocks.applyCompletedCourseEligibility.mockImplementation(
      async (filter: Record<string, unknown>, _andConditions: Array<Record<string, unknown>>, mode?: "exclude" | "only" | "include") => {
        applyCompletedCourseListFilter(filter, mode);
      },
    );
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
        trainingStatus: { $ne: "completed" },
      }),
    );
    expect(mocks.candidateFind).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: { $nin: ["cand_existing", "cand_current_batch"] },
        trainingStatus: { $ne: "completed" },
      }),
    );
  });

  it("downloads only learners who already completed a course when asked", async () => {
    const learner = candidate(1);
    mocks.candidateCountDocuments.mockResolvedValue(1);
    mocks.candidateFind.mockReturnValue(sortedLimitedLeanQuery([learner]));

    await buildBatchEnrollmentTemplate(actor as never, "bat_001", { completedCourse: "only" });

    expect(mocks.candidateCountDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        trainingStatus: "completed",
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
    mocks.loadConflictingBatches.mockResolvedValue(new Map([["cand_001", { batchCode: "OTHER" }]]));
    mocks.evaluateCandidateBatchAssignment.mockImplementation((
      _batch: unknown,
      _course: unknown,
      selectedCandidate: { candidateId: string },
      context: { conflictingBatches: Map<string, unknown> },
    ) => context.conflictingBatches.has(selectedCandidate.candidateId)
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
        await selectedWorkbook("bat_other", [candidate(1)], {
          batchCode: "BATCH-OTHER",
          batchName: "Other Batch",
        }),
      ),
    ).rejects.toMatchObject({
      errorCode: "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
      message:
        "This list was downloaded for Other Batch (BATCH-OTHER). You selected Retail Batch (BATCH-001). Download a fresh list for the selected batch.",
      errors: [{ field: "canRetarget", message: "true" }],
    });

    expect(mocks.enrollmentJobCreate).not.toHaveBeenCalled();
  });

  it("retargets a same-course workbook only when the operator confirms", async () => {
    const otherBatch = { ...batch, batchId: "bat_002", batchCode: "BATCH-002", batchName: "Retail Batch 2" };
    mocks.batchFindOne.mockImplementation(async (query: { batchId?: string }) =>
      query.batchId === "bat_002" ? otherBatch : batch,
    );
    mocks.candidateFind.mockReturnValue(selectQuery([candidate(1)]));

    const job = await createBatchEnrollmentJobFromWorkbook(
      actor as never,
      "bat_002",
      "retarget.xlsx",
      await selectedWorkbook("bat_001"),
      "req_retarget",
      { retargetToSelectedBatch: true },
    );

    expect(job).toMatchObject({ batchId: "bat_002", validRows: 1 });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          batchId: "bat_002",
          fileBatchCode: "BATCH-001",
          retargetedFromBatchId: "bat_001",
        }),
      }),
    );
  });

  it("does not retarget a workbook from a different course", async () => {
    await expect(
      createBatchEnrollmentJobFromWorkbook(
        actor as never,
        "bat_001",
        "other_course.xlsx",
        await selectedWorkbook("bat_other", [candidate(1)], { courseId: "course_other" }),
        undefined,
        { retargetToSelectedBatch: true },
      ),
    ).rejects.toMatchObject({
      errorCode: "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
      errors: [{ field: "canRetarget", message: "false" }],
    });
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

  it("flags a later row whose NSDC_SIDH ID an earlier row already took", async () => {
    const first = { ...candidate(1), fullName: "Rajarao Sabar", sidhCandidateId: "CAN_42095131" };
    const second = { ...candidate(2), fullName: "Rajarao Sabar", sidhCandidateId: "CAN_42095131" };
    mocks.candidateFind.mockReturnValue(selectQuery([first, second]));
    mocks.evaluateCandidateBatchAssignment.mockImplementation(
      (_batch: unknown, _course: unknown, learner: { sidhCandidateId: string }, context: { sidhIdHolders?: Map<string, unknown> }) =>
        context.sidhIdHolders?.has(learner.sidhCandidateId)
          ? { status: "invalid", errors: [{ field: "sidhCandidateId", message: "Same NSDC_SIDH ID" }] }
          : { status: "valid", errors: [] },
    );

    const job = await createBatchEnrollmentJobFromWorkbook(
      actor as never,
      "bat_001",
      "shared.xlsx",
      await selectedWorkbook("bat_001", [first, second]),
    );

    expect(job).toMatchObject({ invalidRows: 1, validRows: 1 });
    expect(mocks.enrollmentRowInsertMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ candidateId: "cand_001", status: "valid" }),
        expect.objectContaining({ candidateId: "cand_002", status: "invalid" }),
      ]),
    );
  });

  it("builds a multi-batch workbook bound to course and center", async () => {
    const second = { ...batch, batchId: "bat_002", batchCode: "BATCH-002", batchName: "Retail Batch 2" };
    mocks.batchFindOne.mockImplementation(async (query: { batchId?: string }) =>
      query.batchId === "bat_002" ? second : batch,
    );
    mocks.candidateCountDocuments.mockResolvedValue(2);
    mocks.candidateFind.mockReturnValue(sortedLimitedLeanQuery([candidate(1), candidate(2)]));

    const template = await buildMultiBatchEnrollmentTemplate(actor as never, ["bat_001", "bat_002"]);
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(template.buffer);

    expect(template.total).toBe(2);
    expect(workbook.getWorksheet("Instructions")?.getCell("A1").value).toBe("Fill multiple batches");
    expect(workbook.getWorksheet("Metadata")?.getCell("B2").value).toBe(BATCH_ENROLLMENT_PURPOSE_MULTI);
    expect(mocks.candidateCountDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ trainingStatus: { $ne: "completed" } }),
    );
  });

  it("allocates selected learners across remaining batch seats", async () => {
    const second = { ...batch, batchId: "bat_002", batchCode: "BATCH-002", batchName: "Retail Batch 2", batchSize: 1 };
    mocks.batchFindOne.mockImplementation(async (query: { batchId?: string }) =>
      query.batchId === "bat_002" ? second : { ...batch, batchSize: 1 },
    );
    mocks.candidateFind.mockReturnValue(selectQuery([candidate(1), candidate(2), candidate(3)]));

    const result = await createMultiBatchEnrollmentJobsFromWorkbook(
      actor as never,
      ["bat_001", "bat_002"],
      "multi.xlsx",
      await selectedWorkbook("", [candidate(1), candidate(2), candidate(3)], {
        centerId: "tc_001",
        purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
      }),
    );

    expect(result.leftoverCount).toBe(1);
    expect(result.allocations).toEqual([
      expect.objectContaining({ batchId: "bat_001", selectedRows: 1 }),
      expect.objectContaining({ batchId: "bat_002", selectedRows: 1 }),
    ]);
    expect(mocks.enrollmentJobCreate).toHaveBeenCalledTimes(2);
  });

  it("rejects a single-batch workbook on the multi-batch import", async () => {
    await expect(
      createMultiBatchEnrollmentJobsFromWorkbook(
        actor as never,
        ["bat_001"],
        "single.xlsx",
        await selectedWorkbook(),
      ),
    ).rejects.toMatchObject({
      errorCode: "BATCH_ENROLLMENT_WORKBOOK_INVALID",
    });
  });

  it("rejects a multi-batch workbook from a different course or center", async () => {
    await expect(
      createMultiBatchEnrollmentJobsFromWorkbook(
        actor as never,
        ["bat_001"],
        "other_center.xlsx",
        await selectedWorkbook("", [candidate(1)], {
          centerId: "tc_other",
          purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
        }),
      ),
    ).rejects.toMatchObject({
      errorCode: "BATCH_ENROLLMENT_WORKBOOK_MISMATCH",
    });
  });

  it("seats a duplicate candidate only once across batches", async () => {
    const second = { ...batch, batchId: "bat_002", batchCode: "BATCH-002", batchName: "Retail Batch 2", batchSize: 1 };
    mocks.batchFindOne.mockImplementation(async (query: { batchId?: string }) =>
      query.batchId === "bat_002" ? second : { ...batch, batchSize: 1 },
    );
    mocks.candidateFind.mockReturnValue(selectQuery([candidate(1), candidate(2)]));

    const result = await createMultiBatchEnrollmentJobsFromWorkbook(
      actor as never,
      ["bat_001", "bat_002"],
      "duplicates.xlsx",
      await selectedWorkbook("", [candidate(1), candidate(1), candidate(2)], {
        centerId: "tc_001",
        purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
      }),
    );

    expect(result.leftoverCount).toBe(1);
    expect(result.leftoverCandidateIds).toEqual(["cand_001"]);
    expect(result.allocations).toEqual([
      expect.objectContaining({ batchId: "bat_001", selectedRows: 1 }),
      expect.objectContaining({ batchId: "bat_002", selectedRows: 1 }),
    ]);
  });

  it("does not let an invalid learner consume a seat a later valid learner can fill", async () => {
    const second = { ...batch, batchId: "bat_002", batchCode: "BATCH-002", batchName: "Retail Batch 2", batchSize: 1 };
    mocks.batchFindOne.mockImplementation(async (query: { batchId?: string }) =>
      query.batchId === "bat_002" ? second : { ...batch, batchSize: 1 },
    );
    mocks.candidateFind.mockReturnValue(selectQuery([candidate(1), candidate(2), candidate(3)]));
    mocks.evaluateCandidateBatchAssignment.mockImplementation((
      _selectedBatch: unknown,
      _selectedCourse: unknown,
      selectedCandidate: { candidateId: string },
    ) =>
      selectedCandidate.candidateId === "cand_001"
        ? { status: "invalid", errors: [{ message: "Learner is not eligible" }] }
        : { status: "valid", errors: [] },
    );

    const result = await createMultiBatchEnrollmentJobsFromWorkbook(
      actor as never,
      ["bat_001", "bat_002"],
      "invalid-first.xlsx",
      await selectedWorkbook("", [candidate(1), candidate(2), candidate(3)], {
        centerId: "tc_001",
        purpose: BATCH_ENROLLMENT_PURPOSE_MULTI,
      }),
    );

    expect(result.leftoverCount).toBe(1);
    expect(result.leftoverCandidateIds).toEqual(["cand_001"]);
    expect(result.allocations).toEqual([
      expect.objectContaining({ batchId: "bat_001", selectedRows: 1 }),
      expect.objectContaining({ batchId: "bat_002", selectedRows: 1 }),
    ]);
    expect(mocks.enrollmentRowInsertMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ candidateId: "cand_002", status: "valid" }),
      ]),
    );
    expect(mocks.enrollmentRowInsertMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ candidateId: "cand_003", status: "valid" }),
      ]),
    );
  });

  it("continues later multi-batch commits after an earlier failure", async () => {
    const firstJob = {
      enrollmentJobId: "bejob_001",
      batchId: "bat_001",
      status: "staged",
      totalRows: 1,
      validRows: 1,
      invalidRows: 0,
      duplicateRows: 0,
      committedRows: 0,
      committedAt: null,
      createdAt: new Date("2026-09-07"),
      updatedAt: new Date("2026-09-07"),
      createdByUserId: "usr_001",
      save: vi.fn().mockResolvedValue(undefined),
    };
    const secondJob = {
      ...firstJob,
      enrollmentJobId: "bejob_002",
      batchId: "bat_002",
      save: vi.fn().mockResolvedValue(undefined),
    };
    mocks.batchFindOne.mockImplementation(async (query: { batchId?: string }) =>
      query.batchId === "bat_002" ? { ...batch, batchId: "bat_002", batchCode: "BATCH-002" } : batch,
    );
    mocks.enrollmentJobFindOne.mockImplementation(async (query: { enrollmentJobId?: string }) =>
      query.enrollmentJobId === "bejob_002" ? secondJob : firstJob,
    );
    mocks.enrollmentRowFind.mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([{ candidateId: "cand_001" }]),
      }),
    });
    mocks.addLearners
      .mockRejectedValueOnce(new Error("SIDH rejected the first batch"))
      .mockResolvedValueOnce({ addedIds: ["cand_001"] });

    const result = await commitMultiBatchEnrollmentJobs(
      actor as never,
      [
        { batchId: "bat_001", enrollmentJobId: "bejob_001" },
        { batchId: "bat_002", enrollmentJobId: "bejob_002" },
      ],
      "req_partial",
    );

    expect(result.failed).toEqual([
      expect.objectContaining({
        batchId: "bat_001",
        enrollmentJobId: "bejob_001",
        message: "SIDH rejected the first batch",
      }),
    ]);
    expect(result.jobs).toEqual([
      expect.objectContaining({
        batchId: "bat_002",
        enrollmentJobId: "bejob_002",
        status: "committed",
        committedRows: 1,
      }),
    ]);
    expect(secondJob.status).toBe("committed");
  });
});
