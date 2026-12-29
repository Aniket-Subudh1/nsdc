import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildCandidateLinkTemplateWorkbook, CANDIDATE_LINK_TEMPLATE_HEADERS } from "@/lib/candidate-link-template-excel";
import { workbookToArrayBuffer } from "@/lib/spreadsheet/excel-template";
import { writeWorkbookToArrayBuffer } from "@/lib/spreadsheet/node";

const mocks = vi.hoisted(() => ({
  batchCandidateUpdateMany: vi.fn(),
  bustDashboardCaches: vi.fn(),
  candidateCreate: vi.fn(),
  candidateFind: vi.fn(),
  candidateFindOne: vi.fn(),
  candidateFindOneAndUpdate: vi.fn(),
  centerFind: vi.fn(),
  centerFindOne: vi.fn(),
  programFindOne: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/server/services/learner-programs", async () => {
  const { CANDIDATE_PROGRAM_OPTIONS } = await import("@/lib/candidate-field-options");
  return { listLearnerProgramNames: async () => [...CANDIDATE_PROGRAM_OPTIONS, "Women SHG"] };
});

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/cache/invalidation", () => ({ bustDashboardCaches: mocks.bustDashboardCaches }));
vi.mock("@/lib/server/services/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/server/services/candidate-sync-worker", () => ({ notifyCandidateSyncQueue: vi.fn() }));
vi.mock("@/lib/server/models/batch-candidate", () => ({
  BatchCandidateModel: { updateMany: mocks.batchCandidateUpdateMany },
}));
vi.mock("@/lib/server/models/candidate", () => ({
  CandidateModel: {
    create: mocks.candidateCreate,
    find: mocks.candidateFind,
    findOne: mocks.candidateFindOne,
    findOneAndUpdate: mocks.candidateFindOneAndUpdate,
  },
}));
vi.mock("@/lib/server/models/program", () => ({ ProgramModel: { findOne: mocks.programFindOne } }));
vi.mock("@/lib/server/models/training-center", () => ({
  TrainingCenterModel: { find: mocks.centerFind, findOne: mocks.centerFindOne },
}));

import { bulkLinkExistingSidhCandidates, linkExistingSidhCandidate } from "@/lib/server/services/candidate-sidh-link";

function leanQuery<T>(value: T) {
  return { select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(value) }) };
}

function createActor(role: string, centerIds: string[] = []) {
  return { permissions: [], sessionId: "ses_001", user: { centerIds, id: "usr_001", role, roles: [role] } } as never;
}

const admin = createActor("platform_admin");
const centers = [
  { centerId: "tc_001", centerName: "GTET Jatni" },
  { centerId: "tc_002", centerName: "Balangir" },
];

const row = {
  "SIDH Candidate ID": "CAN_100",
  "Full Name": "Ramesh Sahu",
  Mobile: "9876543210",
  "DOB (DD/MM/YYYY)": "05/06/1985",
  Program: "Farmer - Upskilling",
  "Center Name": "GTET Jatni",
};

const learner = {
  candidateId: "cand_001",
  centerId: "tc_001",
  dateOfBirth: new Date("1985-06-05T00:00:00.000Z"),
  fullName: "Ramesh Sahu",
  mobileNumber: "9876543210",
  programId: "Farmer",
  sidhCandidateId: "CAN_100" as string | null,
  syncState: { status: "linked" },
};

async function run(
  rows: Array<Record<string, unknown>>,
  { actor = admin, learners = [], mode = "commit" }: { actor?: never; learners?: unknown[]; mode?: "preview" | "commit" } = {},
) {
  mocks.candidateFind.mockReturnValue(leanQuery(learners));
  return bulkLinkExistingSidhCandidates(actor, await writeWorkbookToArrayBuffer([{ name: "Link Learners", rows }]), mode);
}

function expectNothingSaved() {
  expect(mocks.candidateCreate).not.toHaveBeenCalled();
  expect(mocks.candidateFindOneAndUpdate).not.toHaveBeenCalled();
  expect(mocks.batchCandidateUpdateMany).not.toHaveBeenCalled();
  expect(mocks.writeAuditLog).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.centerFind.mockReturnValue(leanQuery(centers));
  mocks.centerFindOne.mockReturnValue({ select: vi.fn().mockResolvedValue(centers[0]) });
  mocks.candidateCreate.mockImplementation(async (value: unknown) => value);
  mocks.candidateFindOneAndUpdate.mockImplementation(async (filter: { candidateId: string }) => ({ ...learner, ...filter }));
});

describe("bulk SIDH link", () => {
  it("creates a linked learner when nobody matches", async () => {
    const result = await run([row]);

    expect(result.counts).toEqual({ create: 1, attach: 0, move: 0, unchanged: 0, error: 0 });
    expect(mocks.candidateCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        centerId: "tc_001",
        dateOfBirth: new Date("1985-06-05T00:00:00.000Z"),
        mobileNumber: "9876543210",
        programId: "Farmer - Upskilling",
        registrationMode: "existing_sidh_link",
        sidhCandidateId: "CAN_100",
        syncState: expect.objectContaining({ status: "linked" }),
      }),
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    expect(mocks.bustDashboardCaches).toHaveBeenCalledTimes(1);
  });

  it("saves nothing in preview", async () => {
    const other = { ...row, "SIDH Candidate ID": "CAN_200", Mobile: "9876543211" };
    const result = await run([row, other], { learners: [learner], mode: "preview" });

    expect(result.counts).toMatchObject({ create: 1, move: 1 });
    expectNothingSaved();
  });

  it("keeps the old program on earlier batches before moving a learner", async () => {
    const result = await run([{ ...row, "Center Name": "balangir" }], { learners: [learner] });

    expect(result.rows[0]).toMatchObject({
      outcome: "move",
      message: "Changes program to Farmer - Upskilling and center to Balangir",
    });
    expect(mocks.batchCandidateUpdateMany).toHaveBeenCalledWith(
      { candidateId: "cand_001", programId: null },
      { $set: { programId: "Farmer" } },
    );
    expect(mocks.batchCandidateUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.candidateFindOneAndUpdate.mock.invocationCallOrder[0],
    );
    expect(mocks.candidateFindOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      centerId: "tc_002",
      programId: "Farmer - Upskilling",
    });
  });

  it("accepts a program added by an admin, whatever the letter case", async () => {
    await run([{ ...row, Program: "women shg" }]);

    expect(mocks.candidateCreate).toHaveBeenCalledWith(expect.objectContaining({ programId: "Women SHG" }));
  });

  it("leaves a learner alone when nothing is different", async () => {
    const result = await run([{ ...row, Program: "Farmer" }], { learners: [learner] });

    expect(result.counts.unchanged).toBe(1);
    expectNothingSaved();
  });

  it("adds the SIDH ID to a learner who is in the portal without one", async () => {
    const unlinked = { ...learner, sidhCandidateId: null, syncState: { status: "failed" } };
    const result = await run([row], { learners: [unlinked] });

    expect(result.counts.attach).toBe(1);
    expect(mocks.candidateFindOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      sidhCandidateId: "CAN_100",
      "syncState.status": "linked",
    });
    expect(mocks.candidateCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["the SIDH ID belongs to someone with another DOB", { ...learner, dateOfBirth: new Date("1990-01-01") }, "This SIDH ID is saved for"],
    [
      "only the SIDH ID and DOB match",
      { ...learner, fullName: "Sita Behera", mobileNumber: "9000000000" },
      "This SIDH ID is saved for Sita Behera",
    ],
    ["the mobile belongs to another SIDH ID", { ...learner, sidhCandidateId: "CAN_999" }, "already used by Ramesh Sahu (CAN_999)"],
    [
      "a family member shares the mobile",
      { ...learner, dateOfBirth: new Date("1990-01-01"), sidhCandidateId: null },
      "who has a different date of birth",
    ],
    ["the learner is being synced", { ...learner, sidhCandidateId: null, syncState: { status: "queued" } }, "waiting to be sent to SIDH"],
  ])("skips the row when %s", async (_case, existing, message) => {
    const result = await run([row], { learners: [existing] });

    expect(result.rows[0].outcome).toBe("error");
    expect(result.rows[0].message).toContain(message);
    expectNothingSaved();
  });

  it("skips the row when the SIDH ID and mobile belong to different learners", async () => {
    const result = await run([row], {
      learners: [
        { ...learner, mobileNumber: "9000000000" },
        { ...learner, candidateId: "cand_002", sidhCandidateId: "CAN_999" },
      ],
    });

    expect(result.rows[0].message).toContain("two different learners");
    expectNothingSaved();
  });

  it.each([
    ["SIDH Candidate ID", "40911229", "must look like CAN_12345678"],
    ["Mobile", "98765", "Mobile must be 10 digits"],
    ["DOB (DD/MM/YYYY)", "31/02/1985", "Date of birth must look like"],
    ["Program", "Farming", "Program must be one of"],
    ["Center Name", "Nowhere", "This training center is not known"],
  ])("rejects a bad %s", async (column, value, message) => {
    const result = await run([{ ...row, [column]: value }]);

    expect(result.rows[0].outcome).toBe("error");
    expect(result.rows[0].message).toContain(message);
    expectNothingSaved();
  });

  it("rejects rows repeated in the file but saves the good ones", async () => {
    const good = { ...row, "SIDH Candidate ID": "CAN_300", Mobile: "9876543333" };
    const result = await run([row, { ...row, Mobile: "9876543222" }, good]);

    expect(result.rows.map((item) => item.outcome)).toEqual(["error", "error", "create"]);
    expect(result.rows[0].message).toContain("repeated in this file");
    expect(mocks.candidateCreate).toHaveBeenCalledTimes(1);
  });

  it("reads day-first dates, Excel dates, +91 mobiles and lower-case IDs", async () => {
    await run([
      { ...row, "DOB (DD/MM/YYYY)": "05-06-1985", "SIDH Candidate ID": " can_100 ", Mobile: "+91 98765 43210" },
      { ...row, "DOB (DD/MM/YYYY)": 31203, "SIDH Candidate ID": "CAN_101", Mobile: 9876543211 },
    ]);

    expect(mocks.candidateCreate.mock.calls.map(([value]) => [value.sidhCandidateId, value.mobileNumber, value.dateOfBirth])).toEqual([
      ["CAN_100", "9876543210", new Date("1985-06-05T00:00:00.000Z")],
      ["CAN_101", "9876543211", new Date("1985-06-05T00:00:00.000Z")],
    ]);
  });

  it("limits center users to their own centers and learners", async () => {
    const actor = createActor("training_partner_admin", ["tc_001"]);
    const result = await run([{ ...row, "Center Name": "Balangir" }], { actor });
    expect(result.rows[0].message).toBe("You are not allowed to use this training center");

    const otherCenterLearner = await run([row], { actor, learners: [{ ...learner, centerId: "tc_002" }] });
    expect(otherCenterLearner.rows[0].message).toContain("in another training center");
    expect(otherCenterLearner.rows[0].message).not.toContain(learner.fullName);
    expectNothingSaved();
  });

  it("reports a row that fails to save and still saves the others", async () => {
    mocks.candidateCreate.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: 11000 }));
    const result = await run([row, { ...row, "SIDH Candidate ID": "CAN_101", Mobile: "9876543211" }]);

    expect(result.counts).toMatchObject({ create: 1, error: 1 });
    expect(result.rows[0].message).toBe("This learner is already saved");
  });

  it("rejects files without the template columns", async () => {
    await expect(run([{ Name: "Ramesh" }])).rejects.toThrow("No learners found");
  });

  it("ignores the reference columns, whatever they contain", async () => {
    const result = await run([
      {
        ...row,
        State: "Nowhere",
        District: "Unknown District",
        "Sector (reference only)": "Not A Sector",
        "Course (reference only)": "Not A Course",
      },
    ]);

    expect(result.counts).toEqual({ create: 1, attach: 0, move: 0, unchanged: 0, error: 0 });
    expect(JSON.stringify(mocks.candidateCreate.mock.calls)).not.toMatch(/Nowhere|Unknown District|Not A Sector|Not A Course/);
  });
});

describe("single SIDH link", () => {
  const body = {
    centerId: "tc_001",
    dateOfBirth: "1985-06-05",
    fullName: "Ramesh Sahu",
    mobileNumber: "9876543210",
    programId: "Farmer",
    sidhCandidateId: "CAN_100",
  };

  beforeEach(() => {
    mocks.candidateFindOne.mockReturnValue(leanQuery(null));
    mocks.candidateFind.mockReturnValue(leanQuery([]));
  });

  it("links a new learner under a learner program without a Master Data record", async () => {
    const result = await linkExistingSidhCandidate(admin, body);

    expect(result).toMatchObject({ programId: "Farmer", registrationMode: "existing_sidh_link", sidhCandidateId: "CAN_100" });
    expect(mocks.programFindOne).not.toHaveBeenCalled();
    expect(mocks.bustDashboardCaches).toHaveBeenCalled();
  });

  it("adds the ID to the learner it was opened from", async () => {
    mocks.candidateFind.mockReturnValue(leanQuery([{ ...learner, sidhCandidateId: null, syncState: { status: "not_queued" } }]));

    await linkExistingSidhCandidate(admin, body);

    expect(mocks.candidateFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.candidateCreate).not.toHaveBeenCalled();
  });

  it("still refuses a SIDH ID that is already linked", async () => {
    mocks.candidateFindOne.mockReturnValue(leanQuery({ candidateId: "cand_001" }));

    await expect(linkExistingSidhCandidate(admin, body)).rejects.toMatchObject({ errorCode: "SIDH_CANDIDATE_ALREADY_LINKED" });
    expectNothingSaved();
  });
});

describe("link template", () => {
  it("has the expected columns, dropdowns and text cells, and no sample learner", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const built = buildCandidateLinkTemplateWorkbook(new ExcelJS.Workbook(), {
      centerNames: ["GTET Jatni", "Balangir"],
      courseNames: ["Certificate in Modern Rice Farming", "Dairy Farmer"],
      coursesBySector: { Agriculture: ["Certificate in Modern Rice Farming", "Dairy Farmer"] },
      programNames: ["Farmer", "CSR", "Women SHG"],
      sectorNames: ["Agriculture"],
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await workbookToArrayBuffer(built)) as never);
    const sheet = workbook.getWorksheet("Link Learners")!;
    const lists = workbook.getWorksheet("Lists")!;
    const listAt = (range: string) => {
      const [, column, , last] = range.match(/^Lists!\$([A-Z]+)\$(\d+):\$[A-Z]+\$(\d+)$/)!;
      return Array.from({ length: Number(last) }, (_, index) => lists.getCell(`${column}${index + 1}`).value);
    };

    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual([
      "SIDH Candidate ID",
      "Full Name",
      "Mobile",
      "DOB (DD/MM/YYYY)",
      "Program",
      "Center Name",
      "State",
      "District",
      "Sector (reference only)",
      "Course (reference only)",
    ]);
    expect(CANDIDATE_LINK_TEMPLATE_HEADERS).toHaveLength(10);
    expect(sheet.getCell("A2").value).toBeNull();
    expect(sheet.getColumn(1).numFmt).toBe("@");
    expect(sheet.getColumn(3).numFmt).toBe("@");
    expect(listAt(sheet.getCell("E2").dataValidation!.formulae![0])).toEqual(["Farmer", "CSR", "Women SHG"]);
    expect(listAt(sheet.getCell("F2001").dataValidation!.formulae![0])).toEqual(["GTET Jatni", "Balangir"]);
    expect(listAt(sheet.getCell("G2").dataValidation!.formulae![0])).toContain("ODISHA");
    expect(sheet.getCell("H2").dataValidation?.formulae).toEqual(['INDIRECT(SUBSTITUTE($G2," ","_"))']);
    expect(listAt(sheet.getCell("I2").dataValidation!.formulae![0])).toEqual(["Agriculture"]);
    expect(sheet.getCell("J2").dataValidation?.formulae?.[0]).toMatch(/^IF\(\$I2="","",INDIRECT\(VLOOKUP\(\$I2,Lists!/);
    expect(sheet.getCell("J2001").dataValidation?.formulae).toEqual(sheet.getCell("J2").dataValidation?.formulae);
    for (const address of ["G1", "H1", "I1", "J1"]) {
      expect(JSON.stringify(sheet.getCell(address).note)).toContain("not sent to SIDH");
    }
    expect(sheet.getCell("F1").note).toBeUndefined();
  });
});
