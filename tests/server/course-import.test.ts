import { beforeEach, describe, expect, it, vi } from "vitest";

import { writeWorkbookToArrayBuffer } from "@/lib/spreadsheet/node";

const mocks = vi.hoisted(() => ({
  connectToDatabase: vi.fn(),
  courseFindOne: vi.fn(),
  createCourse: vi.fn(),
  importJobCreate: vi.fn(),
  importJobFindOne: vi.fn(),
  importRowExists: vi.fn(),
  importRowFind: vi.fn(),
  importRowInsertMany: vi.fn(),
  importRowUpdateOne: vi.fn(),
  programFind: vi.fn(),
  schemeFind: vi.fn(),
  sectorFind: vi.fn(),
  updateCourse: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: mocks.connectToDatabase }));
vi.mock("@/lib/server/services/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/server/services/masters", () => ({
  createCourse: mocks.createCourse,
  updateCourse: mocks.updateCourse,
}));
vi.mock("@/lib/server/models/sector", () => ({ SectorModel: { find: mocks.sectorFind } }));
vi.mock("@/lib/server/models/program", () => ({ ProgramModel: { find: mocks.programFind } }));
vi.mock("@/lib/server/models/scheme", () => ({ SchemeModel: { find: mocks.schemeFind } }));
vi.mock("@/lib/server/models/course", () => ({ CourseModel: { findOne: mocks.courseFindOne } }));
vi.mock("@/lib/server/models/course-import-job", () => ({
  CourseImportJobModel: { create: mocks.importJobCreate, findOne: mocks.importJobFindOne },
}));
vi.mock("@/lib/server/models/course-import-row", () => ({
  CourseImportRowModel: {
    exists: mocks.importRowExists,
    find: mocks.importRowFind,
    insertMany: mocks.importRowInsertMany,
    updateOne: mocks.importRowUpdateOne,
  },
}));

import { commitCourseImportJob, createCourseImportJob } from "@/lib/server/services/course-import";

const actor = {
  permissions: [],
  sessionId: "ses_001",
  user: {
    centerIds: [],
    email: "admin@example.com",
    id: "usr_001",
    name: "Platform Admin",
    role: "platform_admin",
    roles: ["platform_admin"],
    status: "active",
  },
};

function leanQuery<T>(value: T) {
  return { select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(value) }) };
}

function existingCourseQuery(value: unknown) {
  return { sort: vi.fn().mockReturnValue({ select: vi.fn().mockResolvedValue(value) }) };
}

function buildRow(overrides: Record<string, unknown> = {}) {
  return {
    "Sector Name": "Agriculture",
    "Linked Program": "Skill Development Program",
    "Linked Scheme": "PMKVY",
    "Course Name": "Certificate in Maize Cultivator",
    "SIDH Course ID": "FeeSchCor_96662",
    "Associated QP/Job Role": "Qp-Nos Not Matching",
    "NSQF Level": "N/A",
    "Training Per Day (Hours)": 6,
    "Approval Status": "Approved",
    "Approval Date": "12/11/2026",
    "Total Hours": 12,
    "Valid From": "19/10/2026",
    "Valid Until": "19/01/2027",
    "Short Form": "MC",
    ...overrides,
  };
}

async function stage(rows: Array<Record<string, unknown>>) {
  const buffer = await writeWorkbookToArrayBuffer([{ name: "Course Import Template", rows }]);
  await createCourseImportJob(actor as never, "courses.xlsx", buffer);
  return mocks.importRowInsertMany.mock.calls.flatMap((call) => call[0] as Array<Record<string, unknown>>);
}

describe("course import validity dates", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.sectorFind.mockReturnValue(leanQuery([{ sectorId: "sec_agri", name: "Agriculture" }]));
    mocks.programFind.mockReturnValue(leanQuery([{ programId: "prg_001", name: "Skill Development Program" }]));
    mocks.schemeFind.mockReturnValue(leanQuery([{ schemeId: "sch_001", name: "PMKVY", sidhSchemeId: "" }]));
    mocks.courseFindOne.mockReturnValue(existingCourseQuery(null));
    mocks.importJobCreate.mockImplementation(async (doc: Record<string, unknown>) => doc);
    mocks.importRowInsertMany.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it("maps the Valid From column to the course validity start, separate from the approval date", async () => {
    const [row] = await stage([buildRow()]);

    expect(row.status).toBe("valid");
    expect(row.normalized).toMatchObject({
      approvalDate: "2026-11-12",
      validityStartDate: "2026-10-19",
      validityEndDate: "2027-01-19",
    });
  });

  it("rejects rows without Valid From instead of falling back to the approval date", async () => {
    const [row] = await stage([buildRow({ "Valid From": "" })]);

    expect(row.status).toBe("invalid");
    expect(row.validationErrors).toEqual([expect.objectContaining({ message: expect.stringContaining("Valid From is required") })]);
  });

  it("stages a validity update when an existing course has different SIDH dates, and a duplicate when unchanged", async () => {
    mocks.courseFindOne
      .mockReturnValueOnce(
        existingCourseQuery({
          courseId: "cor_maize",
          validityStartDate: new Date("2026-11-12T00:00:00.000Z"),
          validityEndDate: new Date("2027-01-19T00:00:00.000Z"),
        }),
      )
      .mockReturnValueOnce(
        existingCourseQuery({
          courseId: "cor_dairy",
          validityStartDate: new Date("2026-10-19T00:00:00.000Z"),
          validityEndDate: new Date("2027-01-19T00:00:00.000Z"),
        }),
      );

    const rows = await stage([
      buildRow(),
      buildRow({ "Course Name": "Certificate in Dairy Farming", "SIDH Course ID": "FeeSchCor_96675", "Short Form": "DF" }),
    ]);

    expect(rows[0]).toMatchObject({ status: "update", duplicateOfCourseId: "cor_maize" });
    expect(rows[1]).toMatchObject({ status: "duplicate", duplicateOfCourseId: "cor_dairy" });
    expect(mocks.importJobCreate).toHaveBeenCalledWith(expect.objectContaining({ duplicateRows: 1, updateRows: 1, validRows: 0 }));
  });

  it("commits update rows by renewing validity dates on the matched course and creates new rows", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    mocks.importJobFindOne.mockResolvedValue({ importJobId: "imp_001", status: "staged", totalRows: 2, save });
    mocks.importRowExists.mockResolvedValue({ _id: "x" });
    const normalized = {
      approvalDate: "2026-11-12",
      approvalStatus: "approved",
      courseName: "Certificate in Maize Cultivator",
      jobRole: "Qp-Nos Not Matching",
      nsqfLevel: "N/A",
      programIds: ["prg_001"],
      schemeIds: ["sch_001"],
      sectorId: "sec_agri",
      shortForm: "MC",
      sidhCourseId: "FeeSchCor_96662",
      totalHours: 12,
      trainingPerDayHours: 6,
      validityEndDate: "2027-01-19",
      validityStartDate: "2026-10-19",
    };
    const pending = [
      { rowId: "impr_update", status: "update", duplicateOfCourseId: "cor_maize", normalized },
      { rowId: "impr_new", status: "valid", duplicateOfCourseId: null, normalized: { ...normalized, sidhCourseId: "FeeSchCor_96669" } },
    ];
    mocks.importRowFind
      .mockReturnValueOnce({ sort: () => ({ limit: () => ({ lean: vi.fn().mockResolvedValue(pending) }) }) })
      .mockReturnValueOnce({ sort: () => ({ limit: () => ({ lean: vi.fn().mockResolvedValue([]) }) }) });
    mocks.updateCourse.mockResolvedValue({ courseId: "cor_maize" });
    mocks.createCourse.mockResolvedValue({ courseId: "cor_new" });

    const result = await commitCourseImportJob(actor as never, "imp_001");

    expect(mocks.importRowFind).toHaveBeenCalledWith({ importJobId: "imp_001", status: { $in: ["valid", "update"] } });
    expect(mocks.updateCourse).toHaveBeenCalledWith(actor, "cor_maize", {
      approvalDate: "2026-11-12",
      validityEndDate: "2027-01-19",
      validityStartDate: "2026-10-19",
    });
    expect(mocks.createCourse).toHaveBeenCalledTimes(1);
    expect(mocks.importRowUpdateOne).toHaveBeenCalledWith({ rowId: "impr_update" }, { $set: { status: "updated", courseId: "cor_maize" } });
    expect(mocks.importRowUpdateOne).toHaveBeenCalledWith({ rowId: "impr_new" }, { $set: { status: "committed", courseId: "cor_new" } });
    expect(result.committedRows).toBe(2);
  });
});
