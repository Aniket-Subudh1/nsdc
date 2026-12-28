import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeWorkbookToArrayBuffer } from "@/lib/spreadsheet/node";

const mocks = vi.hoisted(() => ({
  attendanceRecordDeleteMany: vi.fn(),
  attendanceRecordFind: vi.fn(),
  attendanceRecordFindOne: vi.fn(),
  attendanceRecordInsertMany: vi.fn(),
  attendanceUploadCreate: vi.fn(),
  attendanceUploadFindOne: vi.fn(),
  batchCandidateAggregate: vi.fn(),
  batchCandidateCountDocuments: vi.fn(),
  batchCandidateDeleteOne: vi.fn(),
  batchCandidateFind: vi.fn(),
  batchCandidateInsertMany: vi.fn(),
  batchCandidateUpdateMany: vi.fn(),
  batchDailySessionFind: vi.fn(),
  batchDailySessionUpdateOne: vi.fn(),
  batchFind: vi.fn(),
  batchFindOne: vi.fn(),
  batchCreate: vi.fn(),
  batchCountDocuments: vi.fn(),
  batchUpdateOne: vi.fn(),
  batchSyncStateCreate: vi.fn(),
  batchSyncStateFind: vi.fn(),
  batchSyncStateFindOne: vi.fn(),
  batchSyncStateFindOneAndUpdate: vi.fn(),
  candidateFind: vi.fn(),
  candidateTrainingStatusDeleteMany: vi.fn(),
  candidateTrainingStatusFind: vi.fn(),
  candidateTrainingStatusInsertMany: vi.fn(),
  candidateUpdateMany: vi.fn(),
  candidateUpdateOne: vi.fn(),
  connectToDatabase: vi.fn(),
  courseFind: vi.fn(),
  courseFindOne: vi.fn(),
  programFindOne: vi.fn(),
  schemeFindOne: vi.fn(),
  trainingCenterFindOne: vi.fn(),
  writeAuditLog: vi.fn(),
  sidhTxnFindOne: vi.fn(),
  bustDashboardCaches: vi.fn(),
}));

vi.mock("@/lib/server/mongodb", () => ({
  connectToDatabase: mocks.connectToDatabase,
}));

vi.mock("@/lib/server/cache/invalidation", () => ({
  bustDashboardCaches: mocks.bustDashboardCaches,
}));

vi.mock("@/lib/server/services/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
}));

vi.mock("@/lib/server/models/batch", () => ({
  BatchModel: {
    countDocuments: mocks.batchCountDocuments,
    create: mocks.batchCreate,
    find: mocks.batchFind,
    findOne: mocks.batchFindOne,
    updateOne: mocks.batchUpdateOne,
  },
}));

vi.mock("@/lib/server/models/batch-candidate", () => ({
  BatchCandidateModel: {
    aggregate: mocks.batchCandidateAggregate,
    countDocuments: mocks.batchCandidateCountDocuments,
    deleteOne: mocks.batchCandidateDeleteOne,
    find: mocks.batchCandidateFind,
    insertMany: mocks.batchCandidateInsertMany,
    updateMany: mocks.batchCandidateUpdateMany,
  },
}));

vi.mock("@/lib/server/models/batch-sync-state", () => ({
  BatchSyncStateModel: {
    create: mocks.batchSyncStateCreate,
    find: mocks.batchSyncStateFind,
    findOne: mocks.batchSyncStateFindOne,
    findOneAndUpdate: mocks.batchSyncStateFindOneAndUpdate,
  },
}));

vi.mock("@/lib/server/models/attendance-upload", () => ({
  AttendanceUploadModel: {
    create: mocks.attendanceUploadCreate,
    findOne: mocks.attendanceUploadFindOne,
  },
}));

vi.mock("@/lib/server/models/attendance-record", () => ({
  AttendanceRecordModel: {
    deleteMany: mocks.attendanceRecordDeleteMany,
    find: mocks.attendanceRecordFind,
    findOne: mocks.attendanceRecordFindOne,
    insertMany: mocks.attendanceRecordInsertMany,
  },
}));

vi.mock("@/lib/server/models/batch-daily-session", () => ({
  BatchDailySessionModel: {
    find: mocks.batchDailySessionFind,
    updateOne: mocks.batchDailySessionUpdateOne,
  },
}));

vi.mock("@/lib/server/models/candidate-training-status-history", () => ({
  CandidateTrainingStatusHistoryModel: {
    deleteMany: mocks.candidateTrainingStatusDeleteMany,
    find: mocks.candidateTrainingStatusFind,
    insertMany: mocks.candidateTrainingStatusInsertMany,
  },
}));

vi.mock("@/lib/server/models/candidate", () => ({
  CandidateModel: {
    find: mocks.candidateFind,
    updateMany: mocks.candidateUpdateMany,
    updateOne: mocks.candidateUpdateOne,
  },
}));

vi.mock("@/lib/server/models/course", () => ({
  CourseModel: {
    find: mocks.courseFind,
    findOne: mocks.courseFindOne,
  },
}));

vi.mock("@/lib/server/models/program", () => ({
  ProgramModel: {
    findOne: mocks.programFindOne,
  },
}));

vi.mock("@/lib/server/models/scheme", () => ({
  SchemeModel: {
    findOne: mocks.schemeFindOne,
  },
}));

vi.mock("@/lib/server/models/training-center", () => ({
  TrainingCenterModel: {
    findOne: mocks.trainingCenterFindOne,
  },
}));

vi.mock("@/lib/server/models/sidh-api-transaction", () => ({
  SidhApiTransactionModel: {
    findOne: mocks.sidhTxnFindOne,
  },
  truncateTransactionPayload: (value: unknown) => value,
}));

import {
  createAttendanceImport,
  createBatch,
  describeEnrollmentRosterWait,
  evaluateCandidateBatchAssignment,
  getBatchAttendanceSummary,
  listConflictingCandidateIdsForBatch,
  markBatchAssessedOnSidh,
  refreshBatchSidhLifecycleStatus,
  linkBatchToSidh,
  listBatches,
  processQueuedBatchSyncJobs,
  processQueuedEnrollmentSyncJobs,
  queueBatchSync,
  queueEnrollmentSync,
} from "@/lib/server/services/batches";
import { SidhConnectorError } from "@/lib/server/services/sidh-connector";

function createSelectQuery<T>(value: T) {
  return {
    select: vi.fn().mockResolvedValue(value),
  };
}

function createSortQuery<T>(value: T) {
  return {
    sort: vi.fn().mockResolvedValue(value),
  };
}

async function buildWorkbook(rows: Array<Record<string, unknown>>) {
  return writeWorkbookToArrayBuffer([{ name: "Attendance", rows }]);
}

function createBatchDocument(overrides: Record<string, unknown> = {}) {
  return {
    assessmentDate: new Date("2026-02-05T00:00:00.000Z"),
    assessmentEligibilityThreshold: 70,
    allowAssessmentBeforeBatchEnd: false,
    allowCandidateOverlap: false,
    batchCode: "BAT-001",
    batchId: "bat_001",
    batchName: "Retail Batch",
    batchSize: 80,
    candidateCount: 2,
    centerId: "tc_001",
    courseId: "course_001",
    endDate: new Date("2026-02-01T00:00:00.000Z"),
    endTime: "17:00",
    fee: 500,
    save: vi.fn().mockResolvedValue(undefined),
    schemeId: "scheme_001",
    sidhAssessmentMode: "Self",
    sidhBatchId: "BATCH_REMOTE_001",
    sidhBatchType: "Regular",
    sidhCategoryType: "Fee Based",
    sidhCreatedSource: "Created for NSDC Academy Partners",
    sidhFeePaidBy: "Self-Paid",
    sidhTpId: "TP054997",
    startDate: new Date("2026-01-01T00:00:00.000Z"),
    startTime: "09:00",
    status: "draft",
    syncEnabled: true,
    trainingHoursPerDay: 8,
    updatedByUserId: null,
    ...overrides,
  };
}

function createSyncState(overrides: Record<string, unknown> = {}) {
  return {
    batchId: "bat_001",
    batchSync: {
      attempts: [],
      lastJobId: "bsjob_001",
      retryCount: 0,
      status: "synced",
    },
    batchSyncStateId: "bsst_001",
    enrollmentSync: {
      attempts: [],
      lastJobId: "enjob_001",
      retryCount: 0,
      status: "not_synced",
    },
    save: vi.fn().mockResolvedValue(undefined),
    sidhBatchId: "BATCH_REMOTE_001",
    ...overrides,
  };
}

function createQueuedMembership(index: number) {
  const suffix = String(index).padStart(3, "0");

  return {
    batchCandidateId: `batc_${suffix}`,
    batchId: "bat_001",
    candidateId: `cand_${suffix}`,
    enrollmentStatus: "queued",
    save: vi.fn().mockResolvedValue(undefined),
  };
}

function createEligibleCandidate(index: number) {
  const suffix = String(index).padStart(3, "0");

  return {
    candidateId: `cand_${suffix}`,
    fullName: `Learner ${suffix}`,
    mobileNumber: `9876543${suffix}`,
    registrationMode: "internal_registration",
    sidhCandidateId: `CAN_${suffix}`,
  };
}

describe("batch services", () => {
  const actor = {
    permissions: [],
    sessionId: "ses_001",
    user: {
      centerIds: ["tc_001"],
      email: "admin@example.com",
      id: "usr_001",
      lastLoginAt: null,
      mobileNumber: "9876543210",
      mustChangePassword: false,
      name: "Platform Admin",
      role: "training_partner_admin",
      roles: ["training_partner_admin"],
      status: "active",
    },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.batchCandidateCountDocuments.mockResolvedValue(2);
    mocks.batchCandidateAggregate.mockResolvedValue([{ _id: "queued", count: 1 }]);
    mocks.batchSyncStateFind.mockResolvedValue([]);
    mocks.batchUpdateOne.mockResolvedValue(undefined);
    mocks.attendanceRecordDeleteMany.mockResolvedValue(undefined);
    mocks.attendanceRecordInsertMany.mockResolvedValue(undefined);
    mocks.batchDailySessionUpdateOne.mockResolvedValue(undefined);
    mocks.candidateTrainingStatusInsertMany.mockResolvedValue(undefined);
    mocks.candidateUpdateOne.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);

    mocks.trainingCenterFindOne.mockReturnValue(
      createSelectQuery({
        centerCode: "TC-001",
        centerId: "tc_001",
        centerName: "Center One",
        programIds: ["prg_001"],
        sidhTcId: "SIDH_TC_001",
        status: "active",
        verifiedForSidh: true,
      }),
    );
    mocks.schemeFindOne.mockReturnValue(
      createSelectQuery({
        assessmentMode: "Self",
        batchCategoryType: "Fee Based",
        batchType: "Regular",
        beneficiaryType: "general",
        createdSource: "Created for NSDC Academy Partners",
        fundingType: "Self-Paid",
        name: "Scheme One",
        schemeId: "scheme_001",
        sidhSchemeId: "Scheme_2",
        sidhSchemeReferenceId: "Scheme_2",
        sidhSchemeType: "feeBased",
        status: "active",
        syncEnabled: true,
        validFrom: new Date("2025-01-01T00:00:00.000Z"),
        validTo: new Date("2026-12-31T00:00:00.000Z"),
      }),
    );
    mocks.programFindOne.mockResolvedValue({
      name: "NSDC Market led programme",
      programId: "prg_001",
      skillingCategoryId: 1,
      skillingCategoryName: "NSDC Market led programme",
      skillingCategoryScheme: "Fee Based",
    });
  });

  it("returns the linked course name in batch lists even after the course validity expired", async () => {
    const batches = [
      createBatchDocument({ batchId: "bat_expired", courseId: "cor_expired" }),
      createBatchDocument({ batchId: "bat_missing", courseId: "cor_missing" }),
    ];
    mocks.batchFind.mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue(batches) }),
      }),
    });
    mocks.batchCountDocuments.mockResolvedValue(batches.length);
    mocks.courseFind.mockReturnValue(
      createSelectQuery([
        {
          courseId: "cor_expired",
          courseName: "Certificate in Mushroom Farming",
          sidhCourseId: "FeeSchCor_96678",
          validityEndDate: new Date("2026-09-30T00:00:00.000Z"),
        },
      ]),
    );

    const result = await listBatches(actor as never, { page: 1, pageSize: 25 } as never);

    expect(mocks.courseFind).toHaveBeenCalledWith({ courseId: { $in: ["cor_expired", "cor_missing"] } });
    expect(result.items[0]).toMatchObject({
      courseId: "cor_expired",
      courseName: "Certificate in Mushroom Farming",
      sidhCourseId: "FeeSchCor_96678",
      courseValidityEndDate: "2026-09-30",
    });
    expect(result.items[1]).toMatchObject({ courseId: "cor_missing", courseName: null, sidhCourseId: null });
  });

  it("counts learners per enrollment status for each batch in the list", async () => {
    const batches = [
      createBatchDocument({ batchId: "bat_review", courseId: "cor_rice" }),
      createBatchDocument({ batchId: "bat_done", courseId: "cor_rice" }),
    ];
    mocks.batchFind.mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue(batches) }),
      }),
    });
    mocks.batchCountDocuments.mockResolvedValue(batches.length);
    mocks.courseFind.mockReturnValue(createSelectQuery([]));
    mocks.batchCandidateAggregate.mockResolvedValue([
      { _id: { batchId: "bat_review", status: "manual_review" }, count: 80 },
      { _id: { batchId: "bat_done", status: "synced" }, count: 78 },
      { _id: { batchId: "bat_done", status: "queued" }, count: 2 },
    ]);

    const result = await listBatches(actor as never, { page: 1, pageSize: 25 } as never);

    const pipeline = mocks.batchCandidateAggregate.mock.calls.at(-1)?.[0];
    expect(pipeline[0]).toEqual({
      $match: { batchId: { $in: ["bat_review", "bat_done"] }, enrollmentStatus: { $ne: "cancelled" } },
    });
    expect(result.items[0]?.enrollmentCounts).toEqual({
      failed: 0,
      manual_review: 80,
      not_enrolled: 0,
      processing: 0,
      queued: 0,
      synced: 0,
    });
    expect(result.items[1]?.enrollmentCounts).toMatchObject({ queued: 2, synced: 78 });
  });

  it("rejects invalid course validity windows during batch creation", async () => {
    mocks.batchFindOne.mockReturnValue(createSelectQuery(null));
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-01-15T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );

    await expect(
      createBatch(actor as never, {
        assessmentDate: "2026-02-05",
        assessmentEligibilityThreshold: 70,
        allowAssessmentBeforeBatchEnd: false,
        allowCandidateOverlap: false,
        batchCode: "BAT-001",
        batchName: "Retail Batch",
        batchSize: 80,
        candidateIds: [],
        centerId: "tc_001",
        courseId: "course_001",
        endDate: "2026-02-01",
        endTime: "17:00",
        fee: 500,
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        startTime: "09:00",
        status: "draft",
        syncEnabled: true,
        trainingHoursPerDay: 8,
      }),
    ).rejects.toThrow("Selected course mapping is not valid for the requested batch dates");
  });

  it("rejects sync-enabled batch creation without an assigned center", async () => {
    await expect(
      createBatch(actor as never, {
        assessmentDate: "2026-02-05",
        assessmentEligibilityThreshold: 70,
        allowAssessmentBeforeBatchEnd: false,
        allowCandidateOverlap: false,
        batchCode: "BAT-001",
        batchName: "Retail Batch",
        batchSize: 80,
        candidateIds: [],
        centerId: "",
        courseId: "course_001",
        endDate: "2026-02-01",
        endTime: "17:00",
        fee: 500,
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        startTime: "09:00",
        status: "ready",
        syncEnabled: true,
        trainingHoursPerDay: 8,
      }),
    ).rejects.toThrow("Select a training center before enabling SIDH sync");

    expect(mocks.batchCreate).not.toHaveBeenCalled();
    expect(mocks.batchSyncStateCreate).not.toHaveBeenCalled();
  });

  it("does not create a batch when candidate assignment validation fails during creation", async () => {
    mocks.batchFindOne.mockReturnValue(createSelectQuery(null));
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-12-31T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );
    mocks.batchCandidateFind.mockReturnValue(createSelectQuery([]));
    mocks.batchFind.mockReturnValue(createSelectQuery([]));
    mocks.candidateFind.mockReturnValue(
      createSelectQuery([
        {
          candidateId: "cand_001",
          centerId: "tc_999",
          dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
          fullName: "Asha",
          mobileNumber: "9876543210",
          programId: "prg_001",
          registrationMode: "internal_registration",
          sidhCandidateId: "CAN_001",
          syncState: { status: "synced" },
          trainingStatus: "ongoing",
        },
      ]),
    );

    await expect(
      createBatch(actor as never, {
        assessmentDate: "2026-02-05",
        assessmentEligibilityThreshold: 70,
        allowAssessmentBeforeBatchEnd: false,
        allowCandidateOverlap: false,
        batchCode: "BAT-001",
        batchName: "Retail Batch",
        batchSize: 80,
        candidateIds: ["cand_001"],
        centerId: "tc_001",
        courseId: "course_001",
        endDate: "2026-02-01",
        endTime: "17:00",
        fee: 500,
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        startTime: "09:00",
        status: "draft",
        syncEnabled: true,
        trainingHoursPerDay: 8,
      }),
    ).rejects.toThrow("Candidate cand_001: Learner is assigned to a different training center");

    expect(mocks.batchCreate).not.toHaveBeenCalled();
    expect(mocks.batchCandidateInsertMany).not.toHaveBeenCalled();
    expect(mocks.batchSyncStateCreate).not.toHaveBeenCalled();
  });

  it("saves the learner program on the enrollment", async () => {
    mocks.batchFindOne.mockReturnValue(createSelectQuery(null));
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-12-31T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );
    mocks.batchCandidateFind.mockReturnValue(createSelectQuery([]));
    mocks.batchFind.mockReturnValue(createSelectQuery([]));
    mocks.candidateFind.mockReturnValue(
      createSelectQuery([
        {
          candidateId: "cand_001",
          centerId: "tc_001",
          dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
          fullName: "Asha",
          mobileNumber: "9876543210",
          programId: "Farmer - Upskilling",
          registrationMode: "internal_registration",
          sidhCandidateId: "CAN_001",
          syncState: { status: "synced" },
          trainingStatus: "ongoing",
        },
      ]),
    );

    mocks.programFindOne.mockReturnValue(createSelectQuery(null));
    mocks.batchCreate.mockResolvedValue(createBatchDocument());
    mocks.batchCandidateInsertMany.mockRejectedValue(new Error("stop after insert"));

    await expect(
      createBatch(actor as never, {
        assessmentDate: "2026-02-05",
        assessmentEligibilityThreshold: 70,
        allowAssessmentBeforeBatchEnd: false,
        allowCandidateOverlap: false,
        batchCode: "BAT-001",
        batchName: "Retail Batch",
        batchSize: 80,
        candidateIds: ["cand_001"],
        centerId: "tc_001",
        courseId: "course_001",
        endDate: "2026-02-01",
        endTime: "17:00",
        fee: 500,
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        startTime: "09:00",
        status: "draft",
        syncEnabled: false,
        trainingHoursPerDay: 8,
      }),
    ).rejects.toThrow("stop after insert");

    expect(mocks.batchCandidateInsertMany.mock.calls[0][0]).toEqual([
      expect.objectContaining({ candidateId: "cand_001", programId: "Farmer - Upskilling" }),
    ]);
  });

  it("builds SIDH batch creation payloads with default NSDC metadata", async () => {
    const batch = createBatchDocument({ sidhBatchId: null });
    const claimedState = createSyncState({
      batchSync: {
        attempts: [],
        lastJobId: "bsjob_001",
        retryCount: 0,
        status: "processing",
      },
      sidhBatchId: null,
    });

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-12-31T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );
    mocks.batchCandidateFind.mockReturnValueOnce(createSortQuery([]));

    const connector = {
      createBatch: vi.fn().mockResolvedValue({ remoteBatchId: "BATCH_REMOTE_002", responseBody: {}, responseStatus: 201 }),
    };

    const result = await processQueuedBatchSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(result.succeededCount).toBe(1);
    expect(connector.createBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          assessmentMode: "Self",
          assessmentEndDate: "2026-02-05T00:00:00Z",
          assessmentStartDate: "2026-02-05T00:00:00Z",
          batchEndDate: "2026-02-01T00:00:00Z",
          batchEndTime: "2026-02-01T17:00:00Z",
          batchFee: { totalFees: 500 },
          batchStartDate: "2026-01-01T00:00:00Z",
          batchStartTime: "2026-01-01T09:00:00Z",
          batchType: "Regular",
          createdSource: "Created for NSDC Academy Partners",
          feePaidBy: "Self-Paid",
          schemeId: "Scheme_2",
          schemeReferenceId: "Scheme_2",
          schemeType: "feeBased",
          tpId: "TP054997",
          skillingcategory: { id: 1, name: "NSDC Market led programme", scheme: "Fee Based" },
          trainingHoursPerDay: 8,
          type: "Fee Based",
        }),
      }),
    );
  });

  it("reconciles SIDH conflict responses that include an existing numeric batch id", async () => {
    const batch = createBatchDocument({ sidhBatchId: null, save: vi.fn().mockResolvedValue(undefined) });
    const claimedState = createSyncState({
      batchSync: {
        attempts: [],
        lastJobId: "bsjob_001",
        retryCount: 0,
        status: "processing",
      },
      sidhBatchId: null,
    });

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-12-31T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );
    mocks.batchCandidateFind.mockReturnValueOnce(createSortQuery([]));

    const connector = {
      createBatch: vi.fn().mockRejectedValue(
        new SidhConnectorError({
          code: "SIDH_CONFLICT",
          message: "Batch already exists",
          remoteBatchId: "3873236",
          status: 400,
        }),
      ),
    };

    const result = await processQueuedBatchSyncJobs(actor as never, { limit: 1 }, {
      connector: connector as never,
      now: () => new Date("2026-01-15T00:00:00.000Z"),
    });

    expect(result.succeededCount).toBe(1);
    expect(batch.sidhBatchId).toBe("3873236");
    expect(claimedState.batchSync.status).toBe("synced");
    expect(claimedState.sidhBatchId).toBe("3873236");
  });

  it("re-queues push when status is synced but sidhBatchId is missing", async () => {
    const batch = createBatchDocument({ sidhBatchId: null, save: vi.fn().mockResolvedValue(undefined) });
    const syncState = createSyncState({
      batchSync: {
        attempts: [],
        lastJobId: "bsjob_old",
        retryCount: 2,
        status: "synced",
      },
      sidhBatchId: null,
    });

    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(syncState);
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-12-31T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );
    mocks.batchCandidateAggregate.mockResolvedValue([]);
    // No queued job claimed — we only assert that incomplete synced state is re-queued.
    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(null);

    const result = await queueBatchSync(actor as never, "bat_001", { forceResync: false }, "req_resync");

    expect(syncState.batchSync.status).toBe("queued");
    expect(syncState.batchSync.retryCount).toBe(0);
    expect(result.batchSync.status).toBe("queued");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "batch.sync.queued",
        metadata: expect.objectContaining({ previousStatus: "synced", previousSidhBatchId: null }),
      }),
    );
  });

  it("links an existing SIDH batch id without calling create", async () => {
    const batch = createBatchDocument({ sidhBatchId: null, save: vi.fn().mockResolvedValue(undefined) });
    const syncState = createSyncState({
      batchSync: {
        attempts: [],
        lastJobId: "bsjob_001",
        retryCount: 0,
        status: "processing",
      },
      sidhBatchId: null,
    });

    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(syncState);
    mocks.courseFindOne.mockReturnValue(
      createSelectQuery({
        approvalStatus: "approved",
        associatedQpOrJobRole: "Retail Sales Associate",
        courseId: "course_001",
        courseName: "Retail Course",
        minimumAge: 18,
        nsqfLevel: 4,
        programIds: ["prg_001"],
        qpCode: "QP001",
        schemeIds: ["scheme_001"],
        sidhCourseId: "SIDH_COURSE_001",
        status: "active",
        trainingHours: 240,
        validityEndDate: new Date("2026-12-31T00:00:00.000Z"),
        validityStartDate: new Date("2025-01-01T00:00:00.000Z"),
      }),
    );
    mocks.batchCandidateAggregate.mockResolvedValue([]);

    const result = await linkBatchToSidh(actor as never, "bat_001", { sidhBatchId: 3873236 }, "req_link");

    expect(result.sidhBatchId).toBe("3873236");
    expect(result.batchSync.status).toBe("synced");
    expect(batch.sidhBatchId).toBe("3873236");
    expect(syncState.batchSync.status).toBe("synced");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "batch.sync.linked",
        metadata: expect.objectContaining({ remoteBatchId: "3873236" }),
      }),
    );
  });

  it("moves unassigned sync-enabled batches to manual review during sync processing", async () => {
    const batch = createBatchDocument({ centerId: "unassigned", sidhBatchId: null });
    const claimedState = createSyncState({
      batchSync: {
        attempts: [],
        lastJobId: "bsjob_001",
        retryCount: 0,
        status: "processing",
      },
      sidhBatchId: null,
    });

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);

    const connector = {
      createBatch: vi.fn(),
    };

    const result = await processQueuedBatchSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(result.manualReviewCount).toBe(1);
    expect(result.succeededCount).toBe(0);
    expect(result.jobs[0]?.status).toBe("manual_review");
    expect(result.jobs[0]?.message).toBe("Select a training center before enabling SIDH sync");
    expect(connector.createBatch).not.toHaveBeenCalled();
  });

  it("allows enrollment sync only for sync-eligible batches and candidates", async () => {
    const batch = createBatchDocument({ batchSize: 1, candidateCount: 1 });
    const syncState = createSyncState();

    mocks.batchFindOne.mockResolvedValueOnce(batch).mockResolvedValueOnce(batch);
    mocks.batchCandidateFind.mockResolvedValue([{ batchCandidateId: "batc_001", batchId: "bat_001", candidateId: "cand_001", enrollmentStatus: "not_enrolled" }]);
    mocks.batchSyncStateFindOne.mockResolvedValue(syncState);
    mocks.candidateFind.mockReturnValue(createSelectQuery([{ candidateId: "cand_001", sidhCandidateId: "CAN_001" }]));
    mocks.batchCandidateUpdateMany.mockResolvedValue(undefined);
    mocks.batchCandidateAggregate.mockResolvedValue([{ _id: "queued", count: 1 }]);

    const result = await queueEnrollmentSync(actor as never, "bat_001", { forceResync: false }, "req_001");

    expect(result.batchId).toBe("bat_001");
    expect(mocks.batchCandidateUpdateMany).toHaveBeenCalledTimes(1);
    expect(syncState.enrollmentSync.status).toBe("queued");
  });

  it("stages attendance imports and computes attendance percentages correctly", async () => {
    const batch = createBatchDocument();
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchCandidateFind
      .mockReturnValueOnce(createSortQuery([
        { batchCandidateId: "batc_001", batchId: "bat_001", candidateId: "cand_001", enrollmentStatus: "synced" },
        { batchCandidateId: "batc_002", batchId: "bat_001", candidateId: "cand_002", enrollmentStatus: "synced" },
      ]))
      .mockReturnValueOnce(createSortQuery([
        { batchCandidateId: "batc_001", batchId: "bat_001", candidateId: "cand_001", enrollmentStatus: "synced" },
        { batchCandidateId: "batc_002", batchId: "bat_001", candidateId: "cand_002", enrollmentStatus: "synced" },
      ]));
    mocks.candidateFind
      .mockReturnValueOnce(createSelectQuery([
        {
          candidateId: "cand_001",
          centerId: "tc_001",
          dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
          fullName: "Asha",
          mobileNumber: "9876543210",
          programId: "prg_001",
          registrationMode: "internal_registration",
          sidhCandidateId: "CAN_001",
          trainingStatus: "ongoing",
        },
        {
          candidateId: "cand_002",
          centerId: "tc_001",
          dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
          fullName: "Biju",
          mobileNumber: "9876500000",
          programId: "prg_001",
          registrationMode: "internal_registration",
          sidhCandidateId: "CAN_002",
          trainingStatus: "ongoing",
        },
      ]))
      .mockReturnValueOnce(createSelectQuery([
        {
          candidateId: "cand_001",
          centerId: "tc_001",
          dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
          fullName: "Asha",
          mobileNumber: "9876543210",
          programId: "prg_001",
          registrationMode: "internal_registration",
          sidhCandidateId: "CAN_001",
          trainingStatus: "ongoing",
        },
        {
          candidateId: "cand_002",
          centerId: "tc_001",
          dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
          fullName: "Biju",
          mobileNumber: "9876500000",
          programId: "prg_001",
          registrationMode: "internal_registration",
          sidhCandidateId: "CAN_002",
          trainingStatus: "ongoing",
        },
      ]));
    mocks.attendanceUploadCreate.mockImplementation(async (value: Record<string, unknown>) => value);
    mocks.batchDailySessionFind.mockReturnValue({ sort: vi.fn().mockResolvedValue([
      { absentCount: 1, expectedCandidateCount: 2, presentCount: 1, sessionDate: new Date("2026-01-10T00:00:00.000Z") },
      { absentCount: 0, expectedCandidateCount: 2, presentCount: 2, sessionDate: new Date("2026-01-11T00:00:00.000Z") },
    ]) });
    mocks.attendanceRecordFind.mockReturnValue({ sort: vi.fn().mockResolvedValue([
      { attendanceStatus: "present", candidateId: "cand_001" },
      { attendanceStatus: "absent", candidateId: "cand_001" },
      { attendanceStatus: "present", candidateId: "cand_002" },
      { attendanceStatus: "present", candidateId: "cand_002" },
    ]) });
    mocks.candidateTrainingStatusFind.mockReturnValue({ sort: vi.fn().mockResolvedValue([]) });

    const workbook = await buildWorkbook([
      { CandidateId: "cand_001", AttendanceDate: "10/01/2026", AttendanceStatus: "Present", TrainingStatus: "ongoing" },
      { CandidateId: "cand_002", AttendanceDate: "10/01/2026", AttendanceStatus: "Absent", TrainingStatus: "ongoing" },
    ]);

    const upload = await createAttendanceImport(actor as never, "bat_001", "attendance.xlsx", workbook as ArrayBuffer);
    const summary = await getBatchAttendanceSummary(actor as never, "bat_001");

    expect(upload.validRows).toBe(2);
    expect(upload.invalidRows).toBe(0);
    expect(summary.totalSessions).toBe(2);
    expect(summary.candidates.find((candidate) => candidate.candidateId === "cand_001")?.attendancePercentage).toBe(50);
    expect(summary.candidates.find((candidate) => candidate.candidateId === "cand_002")?.attendancePercentage).toBe(100);
  });
});

describe("listConflictingCandidateIdsForBatch", () => {
  const targetBatch = {
    allowCandidateOverlap: true,
    batchId: "bat_target",
    batchSize: 80,
    centerId: "tc_001",
    courseId: "course_001",
    endDate: new Date("2027-02-01T00:00:00.000Z"),
    startDate: new Date("2027-01-01T00:00:00.000Z"),
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T18:30:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("blocks unique learners in every other batch that has not ended, even when overlap was allowed", async () => {
    mocks.batchFind.mockReturnValue(createSelectQuery([
      { batchId: "bat_current" },
      { batchId: "bat_future" },
    ]));
    mocks.batchCandidateFind.mockReturnValue(createSelectQuery([
      { candidateId: "cand_001" },
      { candidateId: "cand_001" },
      { candidateId: "cand_002" },
    ]));

    await expect(listConflictingCandidateIdsForBatch(targetBatch)).resolves.toEqual(["cand_001", "cand_002"]);

    expect(mocks.batchFind).toHaveBeenCalledWith({
      batchId: { $ne: "bat_target" },
      endDate: { $gte: new Date("2026-09-07T00:00:00.000Z") },
      status: { $ne: "cancelled" },
    });
    expect(mocks.batchCandidateFind).toHaveBeenCalledWith({
      batchId: { $in: ["bat_current", "bat_future"] },
      enrollmentStatus: { $ne: "cancelled" },
    });
  });

  it("allows learners when no non-cancelled batch remains on or after today", async () => {
    mocks.batchFind.mockReturnValue(createSelectQuery([]));

    await expect(listConflictingCandidateIdsForBatch(targetBatch)).resolves.toEqual([]);

    expect(mocks.batchFind).toHaveBeenCalledWith({
      batchId: { $ne: "bat_target" },
      endDate: { $gte: new Date("2026-09-07T00:00:00.000Z") },
      status: { $ne: "cancelled" },
    });
    expect(mocks.batchCandidateFind).not.toHaveBeenCalled();
  });
});

describe("evaluateCandidateBatchAssignment", () => {
  const batch = {
    allowCandidateOverlap: false,
    batchId: "bat_001",
    batchSize: 80,
    centerId: "tc_001",
    courseId: "course_001",
    endDate: new Date("2026-02-01T00:00:00.000Z"),
    startDate: new Date("2026-01-01T00:00:00.000Z"),
  };
  const course = { minimumAge: 18, programIds: ["prg_001"] };
  const context = {
    conflictingCandidateIds: new Set<string>(),
    existingBatchCandidateIds: new Set<string>(),
  };

  it("refuses a learner whose NSDC_SIDH ID someone in the batch already has", () => {
    const result = evaluateCandidateBatchAssignment(
      batch,
      course,
      {
        candidateId: "cand_new",
        centerId: "tc_001",
        dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
        fullName: "Rajarao Sabar",
        mobileNumber: "9860179000",
        programId: "NSQF School",
        registrationMode: "internal_registration",
        sidhCandidateId: "CAN_42095131",
        syncState: { status: "synced" },
      } as never,
      {
        ...context,
        sidhIdHolders: new Map([["CAN_42095131", { candidateId: "cand_old", fullName: "Rajarao Sabar", mobileNumber: "8260417646" }]]),
      },
    );

    expect(result.status).toBe("invalid");
    expect(result.errors).toEqual([
      expect.objectContaining({
        field: "sidhCandidateId",
        message: expect.stringContaining("same NSDC_SIDH ID (CAN_42095131) as Rajarao Sabar (mobile 8260417646)"),
      }),
    ]);
  });

  it("accepts synced registration-center learners with SIDH program labels", () => {
    const result = evaluateCandidateBatchAssignment(
      batch,
      course,
      {
        candidateId: "cand_reg",
        centerId: "candidate_registration",
        dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
        fullName: "Rohit Kumar",
        mobileNumber: "9876543210",
        programId: "NSQF School",
        registrationMode: "internal_registration",
        sidhCandidateId: "CAN_40903126",
        syncState: { status: "synced" },
      },
      context,
    );

    expect(result).toEqual({ status: "valid", errors: [] });
  });

  it("still rejects learners assigned to a different real training center", () => {
    const result = evaluateCandidateBatchAssignment(
      batch,
      course,
      {
        candidateId: "cand_other",
        centerId: "tc_999",
        dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
        fullName: "Other Center",
        mobileNumber: "9876543211",
        programId: "prg_001",
        registrationMode: "internal_registration",
        sidhCandidateId: "CAN_002",
        syncState: { status: "synced" },
      },
      context,
    );

    expect(result.status).toBe("invalid");
    expect(result.errors[0]?.field).toBe("centerId");
  });

  it("rejects internal program mismatches but ignores SIDH labels", () => {
    const mismatched = evaluateCandidateBatchAssignment(
      batch,
      course,
      {
        candidateId: "cand_prg",
        centerId: "tc_001",
        dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
        fullName: "Wrong Program",
        mobileNumber: "9876543212",
        programId: "prg_999",
        registrationMode: "internal_registration",
        sidhCandidateId: "CAN_003",
        syncState: { status: "synced" },
      },
      context,
    );

    expect(mismatched.status).toBe("invalid");
    expect(mismatched.errors[0]?.field).toBe("programId");
  });

  it("rejects learners enrolled in another batch that has not ended", () => {
    const result = evaluateCandidateBatchAssignment(
      batch,
      course,
      {
        candidateId: "cand_current",
        centerId: "tc_001",
        dateOfBirth: new Date("2000-01-01T00:00:00.000Z"),
        fullName: "Current Learner",
        mobileNumber: "9876543213",
        programId: "prg_001",
        registrationMode: "internal_registration",
        sidhCandidateId: "CAN_004",
        syncState: { status: "synced" },
      },
      {
        ...context,
        conflictingCandidateIds: new Set(["cand_current"]),
      },
    );

    expect(result).toEqual({
      status: "invalid",
      errors: [{
        field: "candidateId",
        message: "Learner is already enrolled in a batch that has not ended",
      }],
    });
  });
});

describe("enrollment sync worker", () => {
  const actor = {
    permissions: [],
    sessionId: "ses_002",
    user: {
      centerIds: [],
      email: "platform@example.com",
      id: "usr_002",
      lastLoginAt: null,
      mobileNumber: null,
      mustChangePassword: false,
      name: "Platform Admin",
      role: "platform_admin",
      roles: ["platform_admin"],
      status: "active",
    },
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("handles remote 406 cancelled batch responses", async () => {
    const batch = createBatchDocument({ batchSize: 1, candidateCount: 1 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_001",
        retryCount: 0,
        status: "processing",
      },
    });

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue([{ batchCandidateId: "batc_001", batchId: "bat_001", candidateId: "cand_001", enrollmentStatus: "queued" }]);
    mocks.candidateFind.mockReturnValue(
      createSelectQuery([{ candidateId: "cand_001", fullName: "Asha", mobileNumber: "9876543210", registrationMode: "internal_registration", sidhCandidateId: "CAN_001" }]),
    );
    mocks.batchCandidateUpdateMany.mockResolvedValue(undefined);
    mocks.batchCandidateCountDocuments.mockResolvedValue(1);

    const connector = {
      enrollCandidate: vi.fn().mockRejectedValue(
        new SidhConnectorError({
          code: "SIDH_REMOTE_BATCH_CANCELLED",
          manualReview: true,
          message: "Remote batch cancelled",
          status: 406,
        }),
      ),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(result.cancelledCount).toBe(1);
    expect(result.jobs[0]?.status).toBe("cancelled");
    expect(claimedState.enrollmentSync.status).toBe("cancelled");
    expect(mocks.batchCandidateUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("enrolls a 120-learner batch in one SIDH request", async () => {
    const batch = createBatchDocument({ batchSize: 120, candidateCount: 120 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_120",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 120 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockResolvedValue({ remoteEnrollmentId: "ENROLL_REMOTE_120", responseBody: {}, responseStatus: 201 }),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).toHaveBeenCalledTimes(1);
    expect(connector.enrollCandidate.mock.calls[0]?.[0].payload.candidateIds).toHaveLength(120);
    expect(result.jobs[0]?.succeededCount).toBe(120);
    expect(result.jobs[0]?.status).toBe("succeeded");
    expect(memberships.every((membership) => membership.enrollmentStatus === "synced")).toBe(true);
  });

  it("enrolls an 80-learner batch in one SIDH request", async () => {
    const batch = createBatchDocument({ batchSize: 80, candidateCount: 80 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_080",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 80 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockResolvedValue({ remoteEnrollmentId: "ENROLL_REMOTE_080", responseBody: {}, responseStatus: 201 }),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).toHaveBeenCalledTimes(1);
    expect(connector.enrollCandidate.mock.calls[0]?.[0].payload.candidateIds).toEqual(candidates.map((candidate) => candidate.sidhCandidateId));
    expect(result.jobs[0]?.succeededCount).toBe(80);
    expect(result.jobs[0]?.status).toBe("succeeded");
    expect(memberships.every((membership) => membership.enrollmentStatus === "synced")).toBe(true);
    expect(claimedState.enrollmentSync.status).toBe("synced");
    expect(mocks.bustDashboardCaches).toHaveBeenCalled();
  });

  it("enrolls a 500-learner batch in one SIDH request", async () => {
    const batch = createBatchDocument({ batchSize: 500, candidateCount: 500 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_500",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 500 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockResolvedValue({ remoteEnrollmentId: "ENROLL_REMOTE_500", responseBody: {}, responseStatus: 201 }),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).toHaveBeenCalledTimes(1);
    expect(connector.enrollCandidate.mock.calls[0]?.[0].payload.candidateIds).toHaveLength(500);
    expect(result.jobs[0]?.succeededCount).toBe(500);
    expect(result.jobs[0]?.status).toBe("succeeded");
    expect(memberships.every((membership) => membership.enrollmentStatus === "synced")).toBe(true);
  });

  it("enrolls a 1-learner batch in one SIDH request", async () => {
    const batch = createBatchDocument({ batchSize: 1, candidateCount: 1 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_001",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = [createQueuedMembership(1)];
    const candidates = [createEligibleCandidate(1)];

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockResolvedValue({ remoteEnrollmentId: "ENROLL_REMOTE_001", responseBody: {}, responseStatus: 201 }),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).toHaveBeenCalledTimes(1);
    expect(connector.enrollCandidate.mock.calls[0]?.[0].payload.candidateIds).toEqual(["CAN_001"]);
    expect(result.jobs[0]?.succeededCount).toBe(1);
    expect(result.jobs[0]?.status).toBe("succeeded");
  });

  it("waits when a size-80 batch only has 30 learners", async () => {
    const batch = createBatchDocument({ batchSize: 80, candidateCount: 30 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_wait",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 30 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn(),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).not.toHaveBeenCalled();
    expect(result.jobs[0]?.status).toBe("not_synced");
    expect(result.jobs[0]?.message).toBe(describeEnrollmentRosterWait(80, 30));
    expect(memberships.every((membership) => membership.enrollmentStatus === "queued")).toBe(true);
    expect(claimedState.enrollmentSync.status).toBe("not_synced");
    expect(claimedState.enrollmentSync).toHaveProperty("lastFailureMessage", describeEnrollmentRosterWait(80, 30));
  });

  it("enrolls a 30-learner batch in one SIDH request when the batch size is 30", async () => {
    const batch = createBatchDocument({ batchSize: 30, candidateCount: 30 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_030",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 30 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockResolvedValue({ remoteEnrollmentId: "ENROLL_REMOTE_030", responseBody: {}, responseStatus: 201 }),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).toHaveBeenCalledTimes(1);
    expect(connector.enrollCandidate.mock.calls[0]?.[0].payload.candidateIds).toEqual(candidates.map((candidate) => candidate.sidhCandidateId));
    expect(result.jobs[0]?.succeededCount).toBe(30);
    expect(result.jobs[0]?.status).toBe("succeeded");
    expect(memberships.every((membership) => membership.enrollmentStatus === "synced")).toBe(true);
    expect(claimedState.enrollmentSync.status).toBe("synced");
  });

  it("keeps the full roster queued when SIDH enrollment is retryable", async () => {
    const batch = createBatchDocument({ batchSize: 30, candidateCount: 30 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_retry",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 30 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockRejectedValue(
        new SidhConnectorError({
          code: "SIDH_TIMEOUT",
          message: "SIDH enrollment timed out",
          retryable: true,
          status: 504,
        }),
      ),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).toHaveBeenCalledTimes(1);
    expect(memberships.every((membership) => membership.enrollmentStatus === "queued")).toBe(true);
    expect(result.jobs[0]?.queuedCount).toBe(30);
    expect(result.jobs[0]?.status).toBe("queued");
    expect(claimedState.enrollmentSync.status).toBe("queued");
    expect(claimedState.enrollmentSync.retryCount).toBe(1);
  });

  it("marks the full roster for manual review when SIDH rejects enrollment", async () => {
    const batch = createBatchDocument({ batchSize: 30, candidateCount: 30 });
    const claimedState = createSyncState({
      enrollmentSync: {
        attempts: [],
        lastJobId: "enjob_review",
        retryCount: 0,
        status: "processing",
      },
    });
    const memberships = Array.from({ length: 30 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));

    const connector = {
      enrollCandidate: vi.fn().mockRejectedValue(
        new SidhConnectorError({
          code: "SIDH_REQUEST_REJECTED",
          message: "The number of candidates (12) is not equal to the batch size (80)",
          retryable: false,
          status: 400,
        }),
      ),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(memberships.every((membership) => membership.enrollmentStatus === "manual_review")).toBe(true);
    expect(result.jobs[0]?.failedCount).toBe(30);
    expect(result.jobs[0]?.status).toBe("manual_review");
    expect(claimedState.enrollmentSync.status).toBe("manual_review");
  });

  it("does not record anyone as enrolled when SIDH refuses the list because the batch already has learners", async () => {
    // Batch 4049550: SIDH held 79 learners, a new one was added here, and SIDH refused the push.
    const batch = createBatchDocument({ batchSize: 5, candidateCount: 5 });
    const claimedState = createSyncState({
      enrollmentSync: { attempts: [], lastJobId: "enjob_refused", retryCount: 0, status: "processing" },
    });
    const memberships = Array.from({ length: 5 }, (_, index) => ({
      ...createQueuedMembership(index + 1),
      // Four were recorded as enrolled by an earlier push; the fifth is new.
      enrolledAt: index < 4 ? new Date("2026-01-10T00:00:00.000Z") : null,
    }));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));
    const connector = {
      enrollCandidate: vi.fn().mockRejectedValue(
        new SidhConnectorError({
          code: "SIDH_CONFLICT",
          manualReview: true,
          message: "Batch already has candidates, cannot enroll more",
          status: 400,
        }),
      ),
    };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(result.jobs[0]).toMatchObject({ failedCount: 1, status: "manual_review", succeededCount: 0 });
    expect(memberships.slice(0, 4).every((membership) => membership.enrollmentStatus === "synced")).toBe(true);
    expect(memberships[4]).toMatchObject({
      enrollmentStatus: "manual_review",
      lastEnrollmentFailureCode: "SIDH_BATCH_ALREADY_ENROLLED",
      lastEnrollmentFailureMessage: "Batch already has candidates, cannot enroll more",
    });
    expect(claimedState.enrollmentSync).toMatchObject({ lastFailureCode: "SIDH_BATCH_ALREADY_ENROLLED", status: "manual_review" });
  });

  it("accepts 'already has learners' as success only for the same list sent again after an unanswered try", async () => {
    const batch = createBatchDocument({ batchSize: 5, candidateCount: 5 });
    const claimedState = createSyncState({
      enrollmentSync: { attempts: [], lastJobId: "enjob_lost", retryCount: 0, status: "processing" },
    });
    const memberships = Array.from({ length: 5 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));

    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));
    const connector = {
      enrollCandidate: vi
        .fn()
        // SIDH took the list, but the answer was lost.
        .mockRejectedValueOnce(new SidhConnectorError({ code: "SIDH_TIMEOUT", message: "SIDH enrollment timed out", retryable: true, status: 504 }))
        .mockRejectedValueOnce(
          new SidhConnectorError({ code: "SIDH_CONFLICT", manualReview: true, message: "Batch already has candidates, cannot enroll more", status: 400 }),
        ),
    };
    const run = () => {
      // Each run claims this one job, then finds the queue empty.
      mocks.batchSyncStateFindOneAndUpdate.mockReset();
      mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValue(null);
      return processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });
    };

    const first = await run();
    expect(first.jobs[0]?.status).toBe("queued");

    const second = await run();
    expect(second.jobs[0]).toMatchObject({ status: "succeeded", succeededCount: 5 });
    expect(memberships.every((membership) => membership.enrollmentStatus === "synced")).toBe(true);
    expect(claimedState.enrollmentSync.status).toBe("synced");
  });

  it("does not send a batch where two learners share an NSDC_SIDH ID, and names them", async () => {
    // Batch B7: 80 learners, two of them one person on SIDH, so SIDH would count 79.
    const batch = createBatchDocument({ batchSize: 80, candidateCount: 80 });
    const claimedState = createSyncState({
      enrollmentSync: { attempts: [], lastJobId: "enjob_dup", retryCount: 0, status: "processing" },
    });
    const memberships = Array.from({ length: 80 }, (_, index) => createQueuedMembership(index + 1));
    const candidates = memberships.map((_, index) => createEligibleCandidate(index + 1));
    candidates[0] = { ...candidates[0]!, fullName: "Rajarao Sabar", mobileNumber: "8260417646", sidhCandidateId: "CAN_42095131" };
    candidates[1] = { ...candidates[1]!, fullName: "Rajarao Sabar", mobileNumber: "9860179000", sidhCandidateId: "CAN_42095131" };

    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValueOnce(claimedState).mockResolvedValueOnce(null);
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(claimedState);
    mocks.batchCandidateFind.mockResolvedValue(memberships);
    mocks.candidateFind.mockReturnValue(createSelectQuery(candidates));
    const connector = { enrollCandidate: vi.fn() };

    const result = await processQueuedEnrollmentSyncJobs(actor as never, { limit: 1 }, { connector: connector as never, now: () => new Date("2026-01-15T00:00:00.000Z") });

    expect(connector.enrollCandidate).not.toHaveBeenCalled();
    expect(result.jobs[0]?.status).toBe("manual_review");
    expect(claimedState.enrollmentSync).toMatchObject({ lastFailureCode: "ENROLLMENT_DUPLICATE_SIDH_ID", status: "manual_review" });
    const batchMessage = (claimedState.enrollmentSync as { lastFailureMessage?: string }).lastFailureMessage;
    expect(batchMessage).toContain("Rajarao Sabar (mobile 8260417646) and Rajarao Sabar (mobile 9860179000) share CAN_42095131");
    expect(batchMessage).toContain("count 79 learners instead of 80");
    // The two learners are flagged and each names the other; the rest wait.
    expect(memberships[0]).toMatchObject({ enrollmentStatus: "manual_review", lastEnrollmentFailureCode: "ENROLLMENT_DUPLICATE_SIDH_ID" });
    expect((memberships[0] as { lastEnrollmentFailureMessage?: string }).lastEnrollmentFailureMessage).toContain("9860179000");
    expect((memberships[1] as { lastEnrollmentFailureMessage?: string }).lastEnrollmentFailureMessage).toContain("8260417646");
    expect(memberships.slice(2).every((membership) => membership.enrollmentStatus === "queued")).toBe(true);
  });
});

describe("describeEnrollmentRosterWait", () => {
  it("explains a short roster without marking SIDH IDs missing", () => {
    expect(describeEnrollmentRosterWait(80, 30)).toBe("SIDH requires exactly 80 learners in one enrollment. This batch has 30.");
  });
});

describe("SIDH assessment status sync", () => {
  const actor = {
    permissions: [],
    sessionId: "ses_001",
    user: {
      centerIds: ["tc_001"],
      email: "admin@example.com",
      id: "usr_001",
      lastLoginAt: null,
      mobileNumber: "9876543210",
      mustChangePassword: false,
      name: "Platform Admin",
      role: "training_partner_admin",
      roles: ["training_partner_admin"],
      status: "active",
    },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.batchCandidateAggregate.mockResolvedValue([]);
    mocks.batchUpdateOne.mockResolvedValue(undefined);
    mocks.batchSyncStateFindOneAndUpdate.mockResolvedValue(createSyncState());
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it("marks a synced batch completed and assessed after SIDH accepts assessment", async () => {
    const batch = createBatchDocument({ status: "draft" });
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(createSyncState());

    const status = await markBatchAssessedOnSidh(actor as never, "bat_001");

    expect(mocks.batchUpdateOne).toHaveBeenCalledWith(
      { batchId: "bat_001" },
      { $set: { status: "completed", updatedByUserId: "usr_001" } },
    );
    expect(mocks.batchSyncStateFindOneAndUpdate).toHaveBeenCalledWith(
      { batchId: "bat_001" },
      { $set: { "batchSync.remoteStatus": "assessed" } },
    );
    expect(status.sidhBatchId).toBe("BATCH_REMOTE_001");
  });

  it("refreshes lifecycle status from successful SIDH assessment transactions", async () => {
    const batch = createBatchDocument({ status: "draft" });
    mocks.batchFindOne.mockResolvedValue(batch);
    mocks.batchSyncStateFindOne.mockResolvedValue(createSyncState());
    mocks.sidhTxnFindOne
      .mockReturnValueOnce({ sort: vi.fn().mockResolvedValue({ transactionId: "txn_assess" }) })
      .mockReturnValueOnce({ sort: vi.fn().mockResolvedValue(null) });

    const status = await refreshBatchSidhLifecycleStatus(actor as never, "bat_001");

    expect(mocks.batchUpdateOne).toHaveBeenCalledWith(
      { batchId: "bat_001" },
      { $set: { status: "completed", updatedByUserId: "usr_001" } },
    );
    expect(mocks.batchSyncStateFindOneAndUpdate).toHaveBeenCalledWith(
      { batchId: "bat_001" },
      { $set: { "batchSync.remoteStatus": "assessed" } },
    );
    expect(status.batchId).toBe("bat_001");
  });
});