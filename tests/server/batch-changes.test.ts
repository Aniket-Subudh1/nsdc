import { beforeEach, describe, expect, it, vi } from "vitest";

import { collection, emptyCollections } from "../helpers/collection-double";

const downloadCertificate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/cache/invalidation", () => ({ bustDashboardCaches: vi.fn() }));
vi.mock("@/lib/server/services/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/server/queue/sidh-runtime", () => ({ getSidhRuntime: () => ({ connector: { downloadCertificate } }) }));
vi.mock("@/lib/server/models/batch", () => ({ BatchModel: collection("batches") }));
vi.mock("@/lib/server/models/batch-candidate", () => ({ BatchCandidateModel: collection("memberships") }));
vi.mock("@/lib/server/models/batch-sync-state", () => ({ BatchSyncStateModel: collection("states") }));
vi.mock("@/lib/server/models/batch-enrollment-job", () => ({ BatchEnrollmentJobModel: collection("lists") }));
vi.mock("@/lib/server/models/batch-enrollment-row", () => ({ BatchEnrollmentRowModel: collection("listRows") }));
vi.mock("@/lib/server/models/candidate", () => ({ CandidateModel: collection("learners") }));
vi.mock("@/lib/server/models/course", () => ({ CourseModel: collection("courses") }));
vi.mock("@/lib/server/models/program", () => ({ ProgramModel: collection("programs") }));
vi.mock("@/lib/server/models/scheme", () => ({ SchemeModel: collection("schemes") }));
vi.mock("@/lib/server/models/training-center", () => ({ TrainingCenterModel: collection("centers") }));
vi.mock("@/lib/server/models/attendance-upload", () => ({ AttendanceUploadModel: collection("uploads") }));
vi.mock("@/lib/server/models/attendance-record", () => ({ AttendanceRecordModel: collection("attendance") }));
vi.mock("@/lib/server/models/batch-daily-session", () => ({ BatchDailySessionModel: collection("sessions") }));
vi.mock("@/lib/server/models/candidate-training-status-history", () => ({ CandidateTrainingStatusHistoryModel: collection("history") }));
vi.mock("@/lib/server/models/sidh-api-transaction", () => ({ SidhApiTransactionModel: collection("requests") }));

import { unpackCertificateFailures, packCertificateFailures } from "@/lib/certificate-zip";
import { addLearners, commitAttendanceImport, deleteBatch, downloadBatchCertificatesZip, updateBatch } from "@/lib/server/services/batches";
import { commitBatchEnrollmentJob, createMultiBatchEnrollmentJobsFromWorkbook } from "@/lib/server/services/batch-enrollment-jobs";
import { BATCH_ENROLLMENT_PURPOSE_MULTI, buildBatchEnrollmentWorkbook } from "@/lib/batch-enrollment-workbook";

const actor = { permissions: [], sessionId: "ses", user: { centerIds: [], id: "usr", name: "Admin", role: "platform_admin", roles: ["platform_admin"], status: "active" } } as never;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

function addBatch(batchId: string, changes: Record<string, unknown> = {}) {
  const batch = {
    batchCode: batchId.toUpperCase(), batchId, batchName: `Batch ${batchId}`, batchSize: 3, centerId: "tc_1", courseId: "cor_1", endDate: day("2026-10-30"), fee: 0,
    schemeId: "sch_1", startDate: day("2026-10-01"), status: "draft", syncEnabled: false, ...changes,
  };
  collection("batches").docs.push(batch);
  collection("states").docs.push({ batchId, batchSync: { status: "not_synced" }, enrollmentSync: { status: "not_synced" }, sidhBatchId: null });
  return batch as Record<string, unknown>;
}

function addLearner(number: number, changes: Record<string, unknown> = {}) {
  collection("learners").docs.push({
    candidateId: `cand_${number}`, centerId: "tc_1", dateOfBirth: day("2000-01-01"), fullName: `Learner ${number}`, mobileNumber: `98765432${number}`, programId: "Fee-Based",
    registrationMode: "internal_registration", sidhCandidateId: `CAN_${number}`, syncState: { status: "synced" }, trainingStatus: "enrolled", ...changes,
  });
  return `cand_${number}`;
}

function putInBatch(batchId: string, ...candidateIds: string[]) {
  for (const candidateId of candidateIds) {
    collection("memberships").docs.push({ batchCandidateId: `${batchId}-${candidateId}`, batchId, candidateId, enrolledAt: null, enrollmentStatus: "not_enrolled" });
  }
}

const membersOf = (batchId: string) => collection("memberships").docs.filter((doc) => doc.batchId === batchId).map((doc) => doc.candidateId);

beforeEach(() => {
  emptyCollections();
  downloadCertificate.mockReset();
  collection("memberships").unique = [["batchId", "candidateId"]];
  for (const [courseId, minimumAge] of [["cor_1", 15], ["cor_2", 30]] as const) {
    collection("courses").docs.push({ approvalStatus: "approved", courseId, courseName: courseId, minimumAge, programIds: [], schemeIds: ["sch_1"], status: "active", validityEndDate: day("2030-01-01"), validityStartDate: day("2020-01-01") });
  }
  collection("schemes").docs.push({ name: "Scheme", schemeId: "sch_1", status: "active", validFrom: day("2020-01-01"), validTo: day("2030-01-01") });
  for (const centerId of ["tc_1", "tc_2"]) {
    collection("centers").docs.push({ centerCode: centerId, centerId, centerName: `Center ${centerId}`, programIds: [], status: "active" });
  }
});

describe("editing a batch that has learners", () => {
  beforeEach(() => {
    addBatch("one");
    putInBatch("one", addLearner(11), addLearner(12));
  });

  it("refuses fewer seats than learners", async () => {
    await expect(updateBatch(actor, "one", { batchSize: 1 })).rejects.toMatchObject({ errorCode: "BATCH_SIZE_BELOW_LEARNERS", message: expect.stringContaining("has 2 learners") });
    await expect(updateBatch(actor, "one", { batchSize: 2 })).resolves.toMatchObject({ batchSize: 2 });
  });

  it("names who does not fit a new course, center or dates, and changes nothing", async () => {
    for (const change of [{ courseId: "cor_2" }, { centerId: "tc_2" }]) {
      await expect(updateBatch(actor, "one", change)).rejects.toMatchObject({ errorCode: "BATCH_LEARNERS_DO_NOT_FIT", errors: [expect.objectContaining({ message: expect.stringMatching(/^Learner 11: /) }), expect.anything()] });
    }
    addBatch("two", { endDate: day("2026-11-30"), startDate: day("2026-11-10") });
    putInBatch("two", "cand_12");
    await expect(updateBatch(actor, "one", { endDate: "2026-11-15" })).rejects.toMatchObject({ errors: [expect.objectContaining({ field: "cand_12", message: expect.stringContaining('already in batch "Batch two"') })] });
    expect(collection("batches").docs[0]).toMatchObject({ centerId: "tc_1", courseId: "cor_1", endDate: day("2026-10-30") });
  });

  it("does not refuse for something that was so before, or for a later batch on other days", async () => {
    Object.assign(collection("learners").docs[0], { sidhCandidateId: null });
    addBatch("next", { endDate: day("2099-02-01"), startDate: day("2099-01-01") });
    putInBatch("next", "cand_12");
    await expect(updateBatch(actor, "one", { startDate: "2026-09-25" })).resolves.toMatchObject({ batchId: "one" });
  });

  it("leaves the status alone", async () => {
    Object.assign(collection("batches").docs[0], { status: "active" });
    await updateBatch(actor, "one", { batchName: "New name" });
    expect(collection("batches").docs[0]).toMatchObject({ batchName: "New name", status: "active" });
  });
});

describe("adding learners", () => {
  it("refuses a learner whose other batch was on the same days, also when it is over", async () => {
    addBatch("old", { endDate: day("2026-02-20"), startDate: day("2026-02-01") });
    addBatch("late", { endDate: day("2026-03-10"), startDate: day("2026-02-20") });
    addBatch("after", { endDate: day("2026-03-10"), startDate: day("2026-02-21") });
    putInBatch("old", addLearner(11));
    await expect(addLearners(actor, "late", { candidateIds: ["cand_11"] })).rejects.toMatchObject({ errorCode: "CANDIDATE_BATCH_OVERLAP", message: expect.stringMatching(/^Learner 11: .*already in batch "Batch old" \(1 Feb 2026 to 20 Feb 2026\)/) });
    await expect(addLearners(actor, "after", { candidateIds: ["cand_11"] })).resolves.toMatchObject({ addedIds: ["cand_11"] });
  });

  it("names everyone who does not fit at once, and adds nobody", async () => {
    addBatch("one", { batchSize: 80 });
    const wrongCenter = Array.from({ length: 12 }, (_, index) => addLearner(20 + index, { centerId: "tc_2" }));
    const error = await addLearners(actor, "one", { candidateIds: [addLearner(11), ...wrongCenter] }).catch((reason) => reason);
    expect(error).toMatchObject({ errorCode: "CANDIDATE_CENTER_MISMATCH", message: expect.stringContaining("12 learners cannot join") });
    expect(error.errors).toHaveLength(11);
    expect(error.errors[0].message).toMatch(/^Learner 20: /);
    expect(error.errors[10].message).toBe("and 2 more");
    expect(membersOf("one")).toEqual([]);
  });

  it("reports only those really added", async () => {
    addBatch("one");
    putInBatch("one", addLearner(11));
    const { addedIds } = await addLearners(actor, "one", { candidateIds: ["cand_11", addLearner(12)] });
    expect(addedIds).toEqual(["cand_12"]);
    expect(membersOf("one")).toEqual(["cand_11", "cand_12"]);
  });

  it("takes its own learners back when someone else filled the seats at the same moment", async () => {
    addBatch("one");
    const mine = [addLearner(11), addLearner(12)];
    const theirs = [addLearner(21), addLearner(22)];
    collection("memberships").beforeInsert = () => putInBatch("one", ...theirs);
    await expect(addLearners(actor, "one", { candidateIds: mine })).rejects.toMatchObject({ errorCode: "BATCH_SIZE_EXCEEDED", message: expect.stringContaining("3 seats and 2 are taken") });
    expect(membersOf("one")).toEqual(theirs);
    expect(collection("batches").docs[0].candidateCount).toBe(2);
  });

  it("saves the right learner count when someone else adds a learner while it is being written", async () => {
    addBatch("one", { batchSize: 10 });
    const update = collection("batches").updateOne;
    let someoneElse: (() => void) | null = () => putInBatch("one", addLearner(21));
    vi.spyOn(collection("batches"), "updateOne").mockImplementation(async (filter, changes) => {
      const result = await update(filter, changes);
      someoneElse?.();
      someoneElse = null;
      return result;
    });
    await addLearners(actor, "one", { candidateIds: [addLearner(11)] });
    vi.restoreAllMocks();
    expect(membersOf("one")).toEqual(["cand_11", "cand_21"]);
    expect(collection("batches").docs[0].candidateCount).toBe(2);
  });

  it("does the same when someone else put a learner in another batch, or in this one", async () => {
    addBatch("one");
    addBatch("two");
    const mine = [addLearner(11), addLearner(12)];
    collection("memberships").beforeInsert = () => putInBatch("two", "cand_12");
    await expect(addLearners(actor, "one", { candidateIds: mine })).rejects.toMatchObject({ errorCode: "LEARNER_IN_OTHER_BATCH", message: expect.stringMatching(/^Learner 12: /) });
    expect(membersOf("one")).toEqual([]);

    collection("memberships").docs = [];
    collection("memberships").beforeInsert = () => putInBatch("one", "cand_12");
    await expect(addLearners(actor, "one", { candidateIds: mine })).rejects.toMatchObject({ errorCode: "BATCH_LEARNERS_CHANGED" });
    expect(membersOf("one")).toEqual(["cand_12"]);
  });
});

describe("saving a checked enrollment list", () => {
  function addList(...candidateIds: string[]) {
    collection("lists").docs.push({ batchId: "one", committedRows: 0, duplicateRows: 0, enrollmentJobId: "list", status: "staged", totalRows: candidateIds.length, validRows: candidateIds.length });
    candidateIds.forEach((candidateId, index) => collection("listRows").docs.push({ candidateId, enrollmentJobId: "list", rowId: `row_${index}`, rowNumber: index + 2, status: "valid" }));
  }

  it("counts only learners it added, and says why the others were not", async () => {
    addBatch("one");
    addList(addLearner(11), addLearner(12));
    putInBatch("one", "cand_11");
    await expect(commitBatchEnrollmentJob(actor, "one", "list")).resolves.toMatchObject({ committedRows: 1, duplicateRows: 1, status: "committed" });
    expect(collection("listRows").docs).toMatchObject([{ status: "duplicate", validationErrors: [{ message: expect.stringContaining("already in this batch") }] }, { status: "committed" }]);
  });

  it("does not turn a saved list into a failed one when Save is pressed twice", async () => {
    addBatch("one");
    addList(addLearner(11));
    const second = vi.fn();
    collection("memberships").beforeInsert = () => void commitBatchEnrollmentJob(actor, "one", "list").catch(second);
    await commitBatchEnrollmentJob(actor, "one", "list");
    await vi.waitFor(() => expect(second).toHaveBeenCalled());
    expect(collection("lists").docs[0]).toMatchObject({ committedRows: 1, status: "committed" });
    expect(membersOf("one")).toEqual(["cand_11"]);
  });
});

describe("filling several batches from one file", () => {
  /** The file for these learners with "Yes" in front of each. */
  async function filledIn(learners: Array<{ candidateId: string; fullName: string }>) {
    const file = await buildBatchEnrollmentWorkbook(
      { batchCode: "MULTI", batchId: "one", batchName: "Several", centerId: "tc_1", courseId: "cor_1", courseName: "cor_1", purpose: BATCH_ENROLLMENT_PURPOSE_MULTI },
      learners.map((learner) => ({ ...learner, mobileNumber: "9876543210" })),
    );
    const book = new (await import("exceljs")).default.Workbook();
    await book.xlsx.load(file);
    learners.forEach((_, index) => (book.getWorksheet("Learners")!.getCell(index + 2, 1).value = "Yes"));
    return (await book.xlsx.writeBuffer()) as ArrayBuffer;
  }

  it("gives every learner without a seat a reason", async () => {
    addBatch("one", { batchSize: 1 });
    addBatch("two", { batchSize: 1 });
    const rows = [11, 12, 13].map((number) => ({ candidateId: addLearner(number), fullName: `Learner ${number}` }));
    rows.splice(1, 0, { candidateId: addLearner(14, { centerId: "tc_2" }), fullName: "Learner 14" }, { candidateId: "cand_gone", fullName: "Nobody" });
    const preview = await createMultiBatchEnrollmentJobsFromWorkbook(actor, ["one", "two"], "list.xlsx", await filledIn(rows));
    expect(preview.allocations.map((allocation) => allocation.job?.validRows)).toEqual([1, 1]);
    expect(preview.leftovers).toEqual([
      { candidateId: "cand_14", candidateName: "Learner 14", reason: expect.stringContaining("center"), rowNumber: 3 },
      { candidateId: "cand_gone", candidateName: null, reason: "This learner is not saved here", rowNumber: 4 },
      { candidateId: "cand_13", candidateName: "Learner 13", reason: "No free seat in the chosen batches", rowNumber: 6 },
    ]);
  });

  it("names the batch that takes no more learners", async () => {
    addBatch("one");
    addBatch("two");
    putInBatch("two", addLearner(21));
    Object.assign(collection("memberships").docs[0], { enrolledAt: day("2026-10-02"), enrollmentStatus: "synced" });
    const file = await filledIn([{ candidateId: addLearner(11), fullName: "Learner 11" }]);
    await expect(createMultiBatchEnrollmentJobsFromWorkbook(actor, ["one", "two"], "list.xlsx", file)).rejects.toMatchObject({ errorCode: "SIDH_BATCH_ALREADY_ENROLLED", message: expect.stringMatching(/^Batch two: /) });
  });
});

it("deletes the uploaded lists together with their batch, and nothing of another batch", async () => {
  addBatch("one");
  addBatch("two");
  for (const batchId of ["one", "two"]) {
    collection("lists").docs.push({ batchId, enrollmentJobId: `list_${batchId}`, status: "staged" });
    collection("listRows").docs.push({ candidateId: "x", enrollmentJobId: `list_${batchId}` });
  }
  await deleteBatch(actor, "one");
  expect(collection("batches").docs.map((doc) => doc.batchId)).toEqual(["two"]);
  expect(collection("lists").docs).toMatchObject([{ batchId: "two" }]);
  expect(collection("listRows").docs).toMatchObject([{ enrollmentJobId: "list_two" }]);
});

describe("saving an attendance file", () => {
  function addUpload(id: string, attendanceDate: string, trainingStatus: string) {
    collection("uploads").docs.push({
      attendanceUploadId: id, batchId: "one", invalidRows: 0, status: "validated",
      rows: [{ attendanceDate: day(attendanceDate), attendanceStatus: "present", candidateId: "cand_11", status: "valid", trainingStatus }],
    });
  }
  const statusNow = () => collection("learners").docs[0].trainingStatus;

  beforeEach(() => {
    addBatch("one");
    putInBatch("one", addLearner(11));
  });

  it("does not let an older file undo a newer training status", async () => {
    addUpload("new", "2026-10-20", "dropout");
    addUpload("old", "2026-10-05", "ongoing");
    await commitAttendanceImport(actor, "new", { overwriteExisting: false });
    await commitAttendanceImport(actor, "old", { overwriteExisting: false });
    expect(statusNow()).toBe("dropout");
    expect(collection("history").docs).toHaveLength(2);
  });

  it("does not change what an accepted assessment settled", async () => {
    Object.assign(collection("states").docs[0], { batchSync: { remoteStatus: "assessed", status: "synced" } });
    Object.assign(collection("learners").docs[0], { trainingStatus: "completed" });
    addUpload("late", "2026-10-29", "ongoing");
    await commitAttendanceImport(actor, "late", { overwriteExisting: false });
    expect(statusNow()).toBe("completed");
  });

  it("refuses a second save, and a learner who has left the batch", async () => {
    addUpload("file", "2026-10-20", "ongoing");
    await commitAttendanceImport(actor, "file", { overwriteExisting: false });
    await expect(commitAttendanceImport(actor, "file", { overwriteExisting: true })).rejects.toMatchObject({ errorCode: "ATTENDANCE_ALREADY_COMMITTED" });

    addUpload("next", "2026-10-21", "ongoing");
    collection("memberships").docs = [];
    await expect(commitAttendanceImport(actor, "next", { overwriteExisting: false })).rejects.toMatchObject({ errorCode: "ATTENDANCE_LEARNERS_CHANGED", message: expect.stringContaining("cand_11") });
    expect(collection("attendance").docs).toHaveLength(1);
  });
});

describe("certificates in one zip", () => {
  beforeEach(() => {
    addBatch("one", { sidhBatchId: "4049550" });
    putInBatch("one", addLearner(11), addLearner(12), addLearner(13, { fullName: "Learner 11" }));
  });

  const unzip = async (stream: ReadableStream<Uint8Array>) => {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(await new Response(stream).arrayBuffer());
    return Object.fromEntries(await Promise.all(Object.values(zip.files).map(async (file) => [file.name, await file.async("string")])));
  };

  it("names everyone whose certificate is missing, with the reason", async () => {
    downloadCertificate.mockImplementation(async ({ payload }) => {
      if (payload.candidateId === "CAN_12") throw new Error("Data not found");
      return { responseBody: new TextEncoder().encode(`pdf ${payload.candidateId}`).buffer };
    });
    const result = await downloadBatchCertificatesZip(actor, "one", { candidateIds: ["CAN_11", "CAN_12", "CAN_13", "CAN_999"] });
    expect(result).toMatchObject({ downloadedCount: 2, failed: [{ message: "Data not found", name: "Learner 12", sidhCandidateId: "CAN_12" }] });
    const files = await unzip(result.zip);
    expect(Object.values(files)).toEqual(["pdf CAN_11", "pdf CAN_13", "Learner 12 (CAN_12): Data not found"]);
  });

  it("says why when there is no certificate at all", async () => {
    downloadCertificate.mockRejectedValue(new Error("Data not found"));
    await expect(downloadBatchCertificatesZip(actor, "one", { candidateIds: ["CAN_11"] })).rejects.toMatchObject({ errorCode: "CERTIFICATE_ZIP_EMPTY", message: "Data not found" });
  });

  it("gives up in time when SIDH is slow, and says who was not tried", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    downloadCertificate.mockImplementation(async () => {
      await null;
      vi.setSystemTime(Date.now() + 200_000);
      throw new Error("Timed out");
    });
    putInBatch("one", ...[14, 15, 16].map((number) => addLearner(number)));
    await expect(downloadBatchCertificatesZip(actor, "one", { candidateIds: [11, 12, 13, 14, 15, 16].map((number) => `CAN_${number}`) })).rejects.toMatchObject({ errorCode: "CERTIFICATE_DOWNLOAD_TOO_SLOW" });
    expect(downloadCertificate).toHaveBeenCalledTimes(5);
    vi.useRealTimers();
  });

  it("keeps the note for the browser short, whatever the reasons are", () => {
    const failures = Array.from({ length: 100 }, (_, index) => ({ message: `Reason ${index % 7} ${"x".repeat(200)}`, sidhCandidateId: `CAN_${42000000 + index}` }));
    const header = packCertificateFailures(failures);
    expect(header.length).toBeLessThan(2_500);
    const received = unpackCertificateFailures(header);
    expect(received.map((failure) => failure.sidhCandidateId).sort()).toEqual(failures.map((failure) => failure.sidhCandidateId));
    expect(received.find((failure) => failure.sidhCandidateId === "CAN_42000001")?.message).toMatch(/^Reason 1/);
    expect(received.find((failure) => failure.sidhCandidateId === "CAN_42000006")?.message).toContain("NOT DOWNLOADED.txt");
    expect(unpackCertificateFailures(null)).toEqual([]);
  });
});
