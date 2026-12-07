import { beforeEach, describe, expect, it, vi } from "vitest";

import { CANDIDATE_PROGRAM_OPTIONS } from "@/lib/candidate-field-options";
import type { AuthSession } from "@/lib/server/services/session";

const mocks = vi.hoisted(() => ({
  batchCandidateAggregate: vi.fn(),
  batchFind: vi.fn(),
  connectToDatabase: vi.fn(),
  courseFind: vi.fn(),
  programFind: vi.fn(),
  sectorFind: vi.fn(),
  trainingCenterFind: vi.fn(),
}));

vi.mock("@/lib/server/services/learner-programs", async () => {
  const { CANDIDATE_PROGRAM_OPTIONS } = await import("@/lib/candidate-field-options");
  return { listLearnerProgramNames: async () => [...CANDIDATE_PROGRAM_OPTIONS, "Women SHG"] };
});

vi.mock("@/lib/server/mongodb", () => ({
  connectToDatabase: mocks.connectToDatabase,
}));

vi.mock("@/lib/server/models/batch", () => ({
  BatchModel: {
    find: mocks.batchFind,
  },
}));

vi.mock("@/lib/server/models/batch-candidate", () => ({
  BatchCandidateModel: {
    aggregate: mocks.batchCandidateAggregate,
  },
}));

vi.mock("@/lib/server/models/candidate", () => ({
  CandidateModel: {
    collection: { name: "candidates" },
  },
}));

vi.mock("@/lib/server/models/course", () => ({
  CourseModel: {
    find: mocks.courseFind,
  },
}));

vi.mock("@/lib/server/models/program", () => ({
  ProgramModel: {
    find: mocks.programFind,
  },
}));

vi.mock("@/lib/server/models/sector", () => ({
  SectorModel: {
    find: mocks.sectorFind,
  },
}));

vi.mock("@/lib/server/models/training-center", () => ({
  TrainingCenterModel: {
    find: mocks.trainingCenterFind,
  },
}));

import { computeDashboardEnrollmentAnalytics } from "@/lib/server/services/enrollment-analytics";

function createLeanQuery<T>(value: T) {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(value),
    }),
  };
}

const actor: AuthSession = {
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

function createBatch(batchId: string, overrides: Record<string, unknown> = {}) {
  return {
    batchId,
    courseId: "crs_001",
    centerId: "tc_001",
    schemeId: "sch_001",
    startDate: new Date("2025-06-01T00:00:00.000Z"),
    batchSize: 40,
    status: "active",
    ...overrides,
  };
}

function enrollmentRow(batchId: string, programId: string | null, enrolled: number, synced = enrolled) {
  return { _id: { batchId, programId }, enrolled, synced };
}

describe("enrollment analytics by learner program", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connectToDatabase.mockResolvedValue(undefined);
    mocks.batchFind.mockReturnValue(
      createLeanQuery([
        createBatch("bat_mixed"),
        createBatch("bat_farmer", { batchSize: 30, centerId: "tc_002", startDate: new Date("2026-06-01T00:00:00.000Z") }),
        createBatch("bat_empty", { batchSize: 20 }),
      ]),
    );
    mocks.courseFind.mockReturnValue(
      createLeanQuery([{ courseId: "crs_001", courseName: "Mushroom Farming", sectorId: "sec_001" }]),
    );
    mocks.sectorFind.mockReturnValue(
      createLeanQuery([{ sectorId: "sec_001", name: "Agriculture", code: "AGR" }]),
    );
    mocks.trainingCenterFind.mockReturnValue(
      createLeanQuery([
        { centerId: "tc_001", centerName: "GTET Jatni", district: "KHORDHA", state: "ODISHA" },
        { centerId: "tc_002", centerName: "Balangir", district: "BALANGIR", state: "ODISHA" },
      ]),
    );
    mocks.programFind.mockReturnValue(createLeanQuery([]));
    mocks.batchCandidateAggregate.mockResolvedValue([
      enrollmentRow("bat_mixed", "Farmer", 10, 8),
      enrollmentRow("bat_mixed", "Farmer - Upskilling", 25, 20),
      enrollmentRow("bat_farmer", "Farmer", 30),
    ]);
  });

  it("splits a mixed batch between its programs and lists every program", async () => {
    const data = await computeDashboardEnrollmentAnalytics(actor, { financialYear: "all" });

    expect(data.programwise.slice(0, 2)).toEqual([
      { programId: "Farmer", programName: "Farmer", enrolled: 40, synced: 38, batches: 2 },
      { programId: "Farmer - Upskilling", programName: "Farmer - Upskilling", enrolled: 25, synced: 20, batches: 1 },
    ]);
    expect(data.programwise).toHaveLength(CANDIDATE_PROGRAM_OPTIONS.length + 1);
    expect(data.availablePrograms.map((program) => program.programId)).toEqual([...CANDIDATE_PROGRAM_OPTIONS, "Women SHG"]);
    expect(data).toMatchObject({ totalEnrolled: 65, totalSynced: 58, totalBatchSize: 90, totalOccupied: 65 });
    expect(data.programwise.reduce((sum, program) => sum + program.enrolled, 0)).toBe(data.totalEnrolled);
  });

  it("counts only the selected program's learners in every section", async () => {
    const data = await computeDashboardEnrollmentAnalytics(actor, { programId: "Farmer - Upskilling" });

    expect(data).toMatchObject({ totalEnrolled: 25, totalSynced: 20, totalBatchSize: 40 });
    // 10 Farmer learners share the batch, so only 5 of its 40 seats are free.
    expect(data.totalOccupied).toBe(35);
    expect(data.programwise.map((program) => program.programId)).toEqual(["Farmer - Upskilling"]);
    expect(data.districtSummary).toEqual([{ district: "KHORDHA", enrolled: 25, synced: 20, batchSize: 40, batches: 1 }]);
    expect(data.sectorwise[0].enrolled).toBe(25);
    expect(data.coursewise[0].enrolled).toBe(25);
    expect(data.centerwise.map((center) => [center.centerId, center.enrolled])).toEqual([["tc_001", 25]]);
    expect(data.availablePrograms).toHaveLength(CANDIDATE_PROGRAM_OPTIONS.length + 1);
  });

  it("keeps other years in the trend when a year and program are selected", async () => {
    const data = await computeDashboardEnrollmentAnalytics(actor, { financialYear: "2026-27", programId: "Farmer" });

    expect(data.totalEnrolled).toBe(30);
    expect(data.districtTrend.map((row) => [row.district, row.total])).toEqual([
      ["BALANGIR", 30],
      ["KHORDHA", 10],
    ]);
  });

  it("prefers the program saved on the enrollment over the learner's current one", async () => {
    await computeDashboardEnrollmentAnalytics(actor, {});

    const group = mocks.batchCandidateAggregate.mock.calls[0][0].find((stage: object) => "$group" in stage).$group;
    expect(group._id.programId).toEqual({ $ifNull: ["$programId", { $arrayElemAt: ["$candidate.programId", 0] }] });
  });

  it("maps Master Data programs by name and groups the rest as Other / not set", async () => {
    mocks.programFind.mockReturnValue(
      createLeanQuery([
        { programId: "prg_farmer", name: "FARMER" },
        { programId: "prg_market", name: "NSDC Market led programme" },
      ]),
    );
    mocks.batchCandidateAggregate.mockResolvedValue([
      enrollmentRow("bat_mixed", "prg_farmer", 4),
      enrollmentRow("bat_mixed", "Farmer", 6),
      enrollmentRow("bat_mixed", "prg_market", 3),
      enrollmentRow("bat_mixed", "candidate_registration", 2),
      enrollmentRow("bat_mixed", null, 1),
      enrollmentRow("bat_mixed", "Women SHG", 5),
    ]);

    const data = await computeDashboardEnrollmentAnalytics(actor, {});

    expect(data.programwise.slice(0, 2)).toEqual([
      { programId: "Farmer", programName: "Farmer", enrolled: 10, synced: 10, batches: 1 },
      { programId: "other", programName: "Other / not set", enrolled: 6, synced: 6, batches: 1 },
    ]);
    expect(data.programwise[2]).toMatchObject({ programId: "Women SHG", enrolled: 5 });
    expect(data.availablePrograms.at(-1)).toEqual({ programId: "other", programName: "Other / not set" });
  });
});
