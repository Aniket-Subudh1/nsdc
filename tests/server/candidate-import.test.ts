import { beforeEach, describe, expect, it, vi } from "vitest";

import { collection, emptyCollections } from "../helpers/collection-double";

const mocks = vi.hoisted(() => ({ bustDashboardCaches: vi.fn(), notifyQueue: vi.fn() }));

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/cache/invalidation", () => ({ bustDashboardCaches: mocks.bustDashboardCaches }));
vi.mock("@/lib/server/services/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/server/services/sync-events", () => ({ writeSyncEvent: vi.fn() }));
vi.mock("@/lib/server/services/candidate-sync-worker", () => ({ notifyCandidateSyncQueue: mocks.notifyQueue }));
vi.mock("@/lib/server/services/learner-programs", () => ({ listLearnerProgramNames: async () => ["Fee-Based"] }));
vi.mock("@/lib/server/models/candidate", () => ({ CandidateModel: collection("learners") }));
vi.mock("@/lib/server/models/import-job", () => ({ ImportJobModel: collection("uploads") }));
vi.mock("@/lib/server/models/candidate-import-row", () => ({ CandidateImportRowModel: collection("rows") }));
vi.mock("@/lib/server/models/training-center", () => ({ TrainingCenterModel: collection("centers") }));
vi.mock("@/lib/server/models/course", () => ({ CourseModel: collection("courses") }));
vi.mock("@/lib/server/models/program", () => ({ ProgramModel: collection("programs") }));
vi.mock("@/lib/server/models/sector", () => ({ SectorModel: collection("sectors") }));
vi.mock("@/lib/server/models/sync-job", () => ({ SyncJobModel: collection("syncJobs") }));
vi.mock("@/lib/server/models/outbox-event", () => ({ OutboxEventModel: collection("outbox") }));

import { commitCandidateImportJob, createCandidateImportJob, retrySyncJob, updateCandidate } from "@/lib/server/services/candidates";
import { linkExistingSidhCandidateSchema } from "@/lib/server/validation";
import { writeWorkbookToArrayBuffer } from "@/lib/spreadsheet/node";

const makeActor = (role: string, ...centerIds: string[]) => ({ permissions: [], sessionId: "ses", user: { centerIds, id: "usr", name: "Admin", role, roles: [role], status: "active" } }) as never;
const admin = makeActor("platform_admin");
const partner = makeActor("training_partner_admin", "tc_1");

const person = (number: number, changes: Record<string, unknown> = {}) => ({
  "Name Prefix": "Mr", "Full Name": `Learner ${number}`, Gender: "Male", DOB: "10/06/2005", "Father's Name": "Father", "Country Code": "91", Phone: `98765432${number}`, State: "ODISHA", District: "CUTTACK", Program: "Fee-Based", ...changes,
});

const upload = async (rows: Array<Record<string, unknown>>, actor = admin) =>
  createCandidateImportJob(actor, { centerId: "tc_1", programId: "Fee-Based", registrationMode: "internal_registration" } as never, "list.xlsx", (await writeWorkbookToArrayBuffer([{ name: "Candidates", rows }])) as ArrayBuffer);

const rows = () => collection("rows").docs;
const learners = () => collection("learners").docs;
/** Row problems are stored under their own name; "errors" is taken by the database library. */
const reasons = (row: Record<string, unknown>) => ((row.validationErrors ?? row.errors) as Array<{ message: string }>).map((problem) => problem.message).join(" | ");

beforeEach(() => {
  emptyCollections();
  vi.clearAllMocks();
  collection("learners").unique = [["mobileNumber"]];
  collection("centers").docs = [
    { centerId: "tc_1", centerName: "GTET Center  Paralakhemundi", status: "active" },
    { centerId: "tc_2", centerName: "Center Two", status: "active" },
  ];
});

describe("checking an uploaded list", () => {
  it("places each learner in the center the row names, or in the chosen one when it is blank", async () => {
    await upload([person(11, { "Center Name": "gtet center paralakhemundi" }), person(12, { "Center Name": "Center Two" }), person(13)]);
    await commitCandidateImportJob(admin, collection("uploads").docs[0].importJobId as string);
    expect(learners().map((learner) => learner.centerId)).toEqual(["tc_1", "tc_2", "tc_1"]);
  });

  it("refuses a center nobody knows, or one the person may not use", async () => {
    await upload([person(11, { "Center Name": "Centre Two" })]);
    await upload([person(12, { "Center Name": "Center Two" })], partner);
    expect(rows().map((row) => row.status)).toEqual(["invalid", "invalid"]);
    expect(reasons(rows()[0])).toContain('"Centre Two" is not in the list');
    expect(reasons(rows()[1])).toContain("do not have access");
  });

  it("refuses values that cannot be right instead of saving or dropping them", async () => {
    const wrong: Array<[Record<string, unknown>, RegExp]> = [
      [{ DOB: `08/11/${new Date().getUTCFullYear() + 1}` }, /in the future. Check the year/],
      [{ DOB: `01/01/${new Date().getUTCFullYear() - 1}` }, /learner [01] years old. Check the year/],
      [{ DOB: "31/02/2000" }, /real date as day\/month\/year/],
      [{ Phone: "1234567890" }, /start with 6, 7, 8 or 9/],
      [{ State: "Nowhere" }, /State "Nowhere" is not in the SIDH list/],
      [{ District: "Nowhere" }, /District "Nowhere" is not in the SIDH list for ODISHA/],
      [{ State: "" }, /State is required when district is provided/],
      [{ "Country Code": "abc" }, /Country code must be a number/],
      [{ "Full Name": "" }, /Enter the full name/],
      [{ Email: "nope" }, /full email address/],
    ];
    await upload(wrong.map(([changes], index) => person(20 + index, changes)));
    wrong.forEach(([, reason], index) => expect(reasons(rows()[index])).toMatch(reason));
    expect(rows().every((row) => row.status === "invalid")).toBe(true);
  });

  it("still accepts the usual spellings of a place, and no place at all", async () => {
    await upload([person(11, { District: "gajapati", State: "Odisha" }), person(12, { District: "", State: "" })]);
    await commitCandidateImportJob(admin, collection("uploads").docs[0].importJobId as string);
    expect(learners().map((learner) => (learner.permanentAddress as { district: string }).district)).toEqual(["GAJAPATI", null]);
  });

  it("names the line in Excel, also after empty lines", async () => {
    const empty = Object.fromEntries(Object.keys(person(1)).map((key) => [key, null]));
    await upload([person(11), empty, empty, person(12)]);
    expect(rows().map((row) => row.rowNumber)).toEqual([2, 5]);
  });

  it("gives every unusable row all of its reasons at once", async () => {
    await upload([person(11, { "Center Name": "Nowhere", Gender: "Other", "Name Prefix": "" }), person(12, { DOB: "not a date" }), person(13, { Phone: "123" }), person(14, { Program: "Unknown" })]);
    expect(rows()).toHaveLength(4);
    for (const row of rows()) {
      expect(row.status).toBe("invalid");
      expect(reasons(row).length).toBeGreaterThan(5);
    }
    expect(reasons(rows()[0])).toContain("Nowhere");
    expect((rows()[0].validationErrors as unknown[]).length).toBeGreaterThanOrEqual(3);
  });
});

describe("saving an uploaded list", () => {
  it("counts and explains the rows it could not save", async () => {
    const { importJobId } = await upload([person(11), person(12), person(13)]);
    // Someone registers one of them by hand before Save is pressed.
    learners().push({ candidateId: "cand_other", fullName: "Someone Else", mobileNumber: "9876543212" });
    const result = await commitCandidateImportJob(admin, importJobId);
    expect(result).toMatchObject({ committedRows: 2, skippedRows: 1, status: "committed", validRows: 0 });
    expect(rows()[1]).toMatchObject({ status: "skipped" });
    expect(reasons(rows()[1])).toMatch(/mobile/i);
    expect(learners()).toHaveLength(3);
    expect(mocks.bustDashboardCaches).toHaveBeenCalledTimes(1);
  });

  it("continues after it was cut off, and saves nobody twice", async () => {
    const { importJobId } = await upload([person(11), person(12), person(13)]);
    const save = collection("learners").create;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(collection("learners"), "create").mockImplementation(async (doc) => {
      if (doc.mobileNumber === "9876543212") throw new Error("connection lost");
      return save(doc);
    });
    await expect(commitCandidateImportJob(admin, importJobId)).rejects.toMatchObject({ errorCode: "IMPORT_INTERRUPTED", message: expect.stringContaining("after 1 learners, and 2 are still to be saved") });
    expect(collection("uploads").docs[0]).toMatchObject({ committedRows: 1, status: "staged", validRows: 2 });
    vi.restoreAllMocks();

    // It also stopped between saving a learner and noting that on the row.
    Object.assign(rows()[0], { candidateId: null, status: "valid" });
    await expect(commitCandidateImportJob(admin, importJobId)).resolves.toMatchObject({ committedRows: 3, skippedRows: 0, status: "committed" });
    expect(learners().map((learner) => learner.fullName)).toEqual(["Learner 11", "Learner 12", "Learner 13"]);
    expect(rows()[0].candidateId).toBe(learners()[0].candidateId);
  });
});

describe("two people using one mobile number at the same moment", () => {
  const someoneElse = { candidateId: "cand_other", fullName: "Someone Else", mobileNumber: "9876543212" };

  it("keeps only the first learner, and tells the second person why", async () => {
    const { importJobId } = await upload([person(11)]);
    await commitCandidateImportJob(admin, importJobId);
    const { candidateId } = learners()[0];
    // The check still finds the number free; the database refuses it a moment later.
    vi.spyOn(collection("learners"), "findOne").mockImplementation((filter) => {
      if (filter && "mobileNumber" in filter) {
        if (!learners().some((learner) => learner.candidateId === "cand_other")) learners().push(someoneElse);
        return collection("nobody").findOne();
      }
      return collection("learners").find(filter).then((found) => found[0] ?? null) as never;
    });
    await expect(updateCandidate(admin, candidateId as string, { contactDetails: { mobileNumber: "9876543212" } } as never)).rejects.toMatchObject({ errorCode: "DUPLICATE_MOBILE_NUMBER", status: 409 });
    vi.restoreAllMocks();
    expect(learners().map((learner) => learner.mobileNumber)).toEqual(["9876543211", "9876543212"]);
  });
});

describe("moving a learner to another center", () => {
  beforeEach(async () => {
    const { importJobId } = await upload([person(11)], partner);
    await commitCandidateImportJob(partner, importJobId);
  });

  it("needs access to that center", async () => {
    const id = learners()[0].candidateId as string;
    await expect(updateCandidate(partner, id, { centerId: "tc_2" } as never)).rejects.toMatchObject({ status: 403 });
    expect(learners()[0].centerId).toBe("tc_1");
    await updateCandidate(admin, id, { centerId: "tc_2" } as never);
    expect(learners()[0]).toMatchObject({ centerId: "tc_2", centerName: "Center Two" });
  });
});

it("gives a retried registration all its tries again, but leaves one that is running", async () => {
  collection("learners").docs = [{ candidateId: "cand_1", centerId: "tc_1", registrationMode: "internal_registration", syncState: { status: "failed" } }];
  collection("syncJobs").docs = [{ candidateId: "cand_1", entityId: "cand_1", maxAttempts: 5, retryCount: 5, status: "failed", syncJobId: "job" }];
  await retrySyncJob(admin, "job");
  expect(collection("syncJobs").docs[0]).toMatchObject({ retryCount: 0, status: "queued" });

  Object.assign(collection("syncJobs").docs[0], { retryCount: 2, status: "processing" });
  await expect(retrySyncJob(admin, "job")).rejects.toMatchObject({ status: 409 });
  expect(collection("syncJobs").docs[0]).toMatchObject({ retryCount: 2, status: "processing" });
});

it("accepts only a real NSDC_SIDH ID when linking one learner", () => {
  const parse = (sidhCandidateId: string) => linkExistingSidhCandidateSchema.safeParse({ centerId: "tc_1", dateOfBirth: "2005-06-10", fullName: "Learner", mobileNumber: "9876543211", programId: "Fee-Based", sidhCandidateId });
  expect(parse(" can_42095131 ")).toMatchObject({ data: { sidhCandidateId: "CAN_42095131" }, success: true });
  for (const id of ["can_abc", "42095131", "CAN_", "CAN_123 456"]) expect(parse(id).success).toBe(false);
});
