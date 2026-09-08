import { beforeEach, describe, expect, it, vi } from "vitest";

import { CANDIDATE_PROGRAM_OPTIONS } from "@/lib/candidate-field-options";
import { MARKET_LED_DASHBOARD_CATEGORY } from "@/lib/dashboard-program-category";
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

describe("enrollment analytics program rollup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connectToDatabase.mockResolvedValue(undefined);
    mocks.sectorFind.mockReturnValue(
      createLeanQuery([{ sectorId: "sec_001", name: "Agriculture", code: "AGR" }]),
    );
    mocks.trainingCenterFind.mockReturnValue(
      createLeanQuery([
        {
          centerId: "tc_001",
          centerName: "GTET Jatni",
          district: "KHORDHA",
          state: "ODISHA",
          programIds: [],
        },
      ]),
    );
  });

  it("rolls GT program masters and candidate labels into one Market Led row", async () => {
    mocks.batchFind.mockReturnValue(
      createLeanQuery([
        {
          batchId: "bat_nsqf",
          courseId: "crs_nsqf",
          centerId: "tc_001",
          schemeId: "sch_001",
          startDate: new Date("2025-06-01T00:00:00.000Z"),
          batchSize: 40,
          status: "active",
        },
        {
          batchId: "bat_csr",
          courseId: "crs_csr",
          centerId: "tc_001",
          schemeId: "sch_001",
          startDate: new Date("2025-07-01T00:00:00.000Z"),
          batchSize: 30,
          status: "active",
        },
      ]),
    );
    mocks.courseFind.mockReturnValue(
      createLeanQuery([
        {
          courseId: "crs_nsqf",
          courseName: "Bamboo Cultivator",
          sectorId: "sec_001",
          programIds: ["prg_nsqf"],
        },
        {
          courseId: "crs_csr",
          courseName: "Retail Sales Associate",
          sectorId: "sec_001",
          programIds: [...CANDIDATE_PROGRAM_OPTIONS],
        },
      ]),
    );
    mocks.programFind.mockReturnValue(
      createLeanQuery([
        {
          programId: "prg_nsqf",
          name: "NSQF School",
          code: "NSQF_SCHOOL",
          skillingCategoryId: 1,
          skillingCategoryName: null,
        },
        {
          programId: "prg_fee",
          name: "Fee-Based",
          code: "FEE_BASED",
          skillingCategoryId: 1,
          skillingCategoryName: "NSDC Market led programme",
        },
      ]),
    );
    mocks.batchCandidateAggregate.mockResolvedValue([
      { _id: "bat_nsqf", enrolled: 20, synced: 18 },
      { _id: "bat_csr", enrolled: 15, synced: 15 },
    ]);

    const data = await computeDashboardEnrollmentAnalytics(actor, { financialYear: "all" });

    expect(data.programwise).toEqual([
      {
        programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
        programName: MARKET_LED_DASHBOARD_CATEGORY.programName,
        programCode: MARKET_LED_DASHBOARD_CATEGORY.programCode,
        enrolled: 35,
        synced: 33,
        batchSize: 70,
        batches: 2,
      },
    ]);
    expect(data.availablePrograms).toEqual([
      {
        programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
        programName: MARKET_LED_DASHBOARD_CATEGORY.programName,
      },
    ]);
    expect(data.totalEnrolled).toBe(35);
    expect(data.totalSynced).toBe(33);
  });

  it("counts unassigned courses under Market Led", async () => {
    mocks.batchFind.mockReturnValue(
      createLeanQuery([
        {
          batchId: "bat_open",
          courseId: "crs_open",
          centerId: "tc_001",
          schemeId: "sch_001",
          startDate: new Date("2025-05-01T00:00:00.000Z"),
          batchSize: 50,
          status: "active",
        },
      ]),
    );
    mocks.courseFind.mockReturnValue(
      createLeanQuery([
        {
          courseId: "crs_open",
          courseName: "Open Course",
          sectorId: "sec_001",
          programIds: [],
        },
      ]),
    );
    mocks.programFind.mockReturnValue(createLeanQuery([]));
    mocks.batchCandidateAggregate.mockResolvedValue([{ _id: "bat_open", enrolled: 12, synced: 10 }]);

    const data = await computeDashboardEnrollmentAnalytics(actor, { financialYear: "all" });

    expect(data.programwise).toHaveLength(1);
    expect(data.programwise[0]).toMatchObject({
      programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
      programName: "NSDC Market led programme",
      enrolled: 12,
      synced: 10,
      batchSize: 50,
      batches: 1,
    });
  });

  it("does not double-count a course linked to multiple GT programs", async () => {
    mocks.batchFind.mockReturnValue(
      createLeanQuery([
        {
          batchId: "bat_multi",
          courseId: "crs_multi",
          centerId: "tc_001",
          schemeId: "sch_001",
          startDate: new Date("2025-08-01T00:00:00.000Z"),
          batchSize: 25,
          status: "active",
        },
      ]),
    );
    mocks.courseFind.mockReturnValue(
      createLeanQuery([
        {
          courseId: "crs_multi",
          courseName: "Multi Program Course",
          sectorId: "sec_001",
          programIds: ["prg_nsqf", "prg_csr", "Farmer"],
        },
      ]),
    );
    mocks.programFind.mockReturnValue(
      createLeanQuery([
        {
          programId: "prg_nsqf",
          name: "NSQF School",
          code: "NSQF",
          skillingCategoryId: 1,
          skillingCategoryName: null,
        },
        {
          programId: "prg_csr",
          name: "CSR",
          code: "CSR",
          skillingCategoryId: 1,
          skillingCategoryName: null,
        },
      ]),
    );
    mocks.batchCandidateAggregate.mockResolvedValue([{ _id: "bat_multi", enrolled: 8, synced: 8 }]);

    const data = await computeDashboardEnrollmentAnalytics(actor, { financialYear: "all" });

    expect(data.programwise).toHaveLength(1);
    expect(data.programwise[0]).toMatchObject({
      programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
      enrolled: 8,
      synced: 8,
      batchSize: 25,
      batches: 1,
    });
    expect(data.totalEnrolled).toBe(8);
    expect(data.totalBatchSize).toBe(25);
  });

  it("filters batches by the SIDH Market Led category key", async () => {
    mocks.batchFind.mockReturnValue(
      createLeanQuery([
        {
          batchId: "bat_gt",
          courseId: "crs_gt",
          centerId: "tc_001",
          schemeId: "sch_001",
          startDate: new Date("2025-04-15T00:00:00.000Z"),
          batchSize: 20,
          status: "active",
        },
      ]),
    );
    mocks.courseFind.mockReturnValue(
      createLeanQuery([
        {
          courseId: "crs_gt",
          courseName: "GT Course",
          sectorId: "sec_001",
          programIds: ["prg_nsqf"],
        },
      ]),
    );
    mocks.programFind.mockReturnValue(
      createLeanQuery([
        {
          programId: "prg_nsqf",
          name: "NSQF School",
          code: "NSQF",
          skillingCategoryId: 1,
          skillingCategoryName: null,
        },
      ]),
    );
    mocks.batchCandidateAggregate.mockResolvedValue([{ _id: "bat_gt", enrolled: 6, synced: 6 }]);

    const matched = await computeDashboardEnrollmentAnalytics(actor, {
      programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
    });
    expect(matched.programwise).toHaveLength(1);
    expect(matched.totalEnrolled).toBe(6);

    const missed = await computeDashboardEnrollmentAnalytics(actor, {
      programId: "prg_nsqf",
    });
    expect(missed.programwise).toEqual([]);
    expect(missed.totalEnrolled).toBe(0);
    expect(missed.availablePrograms).toEqual([
      {
        programId: MARKET_LED_DASHBOARD_CATEGORY.programId,
        programName: MARKET_LED_DASHBOARD_CATEGORY.programName,
      },
    ]);
  });
});
