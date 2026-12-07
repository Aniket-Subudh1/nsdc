import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ batchFind: vi.fn(), aggregate: vi.fn() }));

function selectLean<T>(value: T) {
  return () => ({ select: () => ({ lean: async () => value }) });
}

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/services/learner-programs", () => ({
  listLearnerProgramNames: async () => ["Farmer", "Farmer - Upskilling"],
}));
vi.mock("@/lib/server/models/batch", () => ({ BatchModel: { find: mocks.batchFind } }));
vi.mock("@/lib/server/models/batch-candidate", () => ({ BatchCandidateModel: { aggregate: mocks.aggregate } }));
vi.mock("@/lib/server/models/candidate", () => ({ CandidateModel: { collection: { name: "candidates" } } }));
vi.mock("@/lib/server/models/program", () => ({ ProgramModel: { find: selectLean([]) } }));
vi.mock("@/lib/server/models/course", () => ({
  CourseModel: { find: selectLean([{ courseId: "crs_1", courseName: "Mushroom Farming", sidhCourseId: "FeeSchCor_1" }]) },
}));
vi.mock("@/lib/server/models/scheme", () => ({ SchemeModel: { find: selectLean([{ schemeId: "sch_1", name: "Fee Based" }]) } }));
vi.mock("@/lib/server/models/training-center", () => ({
  TrainingCenterModel: { find: selectLean([{ centerId: "tc_1", centerName: "GTET Jatni", district: "KHORDHA" }]) },
}));
vi.mock("@/lib/server/models/batch-sync-state", () => ({
  BatchSyncStateModel: {
    find: selectLean([
      { batchId: "b1", sidhBatchId: "4093", batchSync: { status: "synced" } },
      { batchId: "b2", sidhBatchId: null, batchSync: { status: "synced" } },
    ]),
  },
}));

import { exportBatches } from "@/lib/server/services/batch-export";

function createActor(role: string) {
  return { permissions: [], sessionId: "s", user: { centerIds: ["tc_1"], id: "u", role, roles: [role] } } as never;
}

const batch = {
  batchCode: "BAT-1",
  batchId: "b1",
  batchName: "Mushroom 1",
  batchSize: 40,
  centerId: "tc_1",
  courseId: "crs_1",
  endDate: new Date("2026-07-01T00:00:00.000Z"),
  schemeId: "sch_1",
  startDate: new Date("2026-06-01T00:00:00.000Z"),
  status: "active",
};

beforeEach(() => {
  mocks.batchFind.mockReset().mockReturnValue({
    sort: () => ({ lean: async () => [batch, { ...batch, batchCode: "BAT-2", batchId: "b2" }, { ...batch, batchCode: "BAT-3", batchId: "b3" }] }),
  });
  mocks.aggregate.mockReset().mockResolvedValue([
    { _id: { batchId: "b1", programId: "Farmer" }, enrolled: 10, synced: 8 },
    { _id: { batchId: "b1", programId: "Farmer - Upskilling" }, enrolled: 25, synced: 25 },
    { _id: { batchId: "b2", programId: "Farmer" }, enrolled: 40, synced: 0 },
  ]);
});

describe("batch list export", () => {
  it("writes one row per batch with names, dates, seats and programs", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await exportBatches(createActor("platform_admin"))) as never);
    const sheet = workbook.getWorksheet("Batches")!;
    const headers = (sheet.getRow(1).values as string[]).slice(1);
    const readRow = (rowNumber: number) =>
      Object.fromEntries(headers.map((header, index) => [header, sheet.getCell(rowNumber, index + 1).value]));

    expect(mocks.batchFind).toHaveBeenCalledWith({});
    expect(sheet.rowCount).toBe(4);
    expect(readRow(2)).toMatchObject({
      "Batch Code": "BAT-1",
      "SIDH Batch ID": "4093",
      Course: "Mushroom Farming",
      Program: "Farmer - Upskilling (25), Farmer (10)",
      "Training Center": "GTET Jatni",
      Scheme: "Fee Based",
      "Start Date": new Date("2026-06-01T00:00:00.000Z"),
      Enrolled: 35,
      "Seats Left": 5,
      "Learners Synced to SIDH": 33,
      "Batch Status": "Active",
      "SIDH Sync Status": "Synced",
    });
    expect(readRow(3)).toMatchObject({ Program: "Farmer", "Seats Left": 0, "SIDH Sync Status": "Missing SIDH ID" });
    expect(readRow(4)).toMatchObject({ Enrolled: 0, "SIDH Sync Status": "Not synced" });
  });

  it("limits center users to their own centers", async () => {
    await exportBatches(createActor("center_manager"));

    expect(mocks.batchFind).toHaveBeenCalledWith({ centerId: { $in: ["tc_1"] } });
  });
});
