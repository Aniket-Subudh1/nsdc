/**
 * Uploads, edits and certificates on the running website: what is refused, what is explained, and that
 * two people working at the same moment cannot leave wrong records. Local only; see scripts/lib/local-stack.ts.
 *
 *   SIDH_LEASE_TTL_MS=8000 SIDH_ENROLLMENT_LEASE_TTL_MS=8000 npx tsx scripts/change-scenarios.ts [--only=text] [--share=1/3]
 */
import { BatchModel } from "@/lib/server/models/batch";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchEnrollmentJobModel } from "@/lib/server/models/batch-enrollment-job";
import { BatchEnrollmentRowModel } from "@/lib/server/models/batch-enrollment-row";
import { CandidateModel } from "@/lib/server/models/candidate";
import { SyncJobModel } from "@/lib/server/models/sync-job";
import { unpackCertificateFailures } from "@/lib/certificate-zip";

import { api, authHeaders, baseUrl, buildWorkbook, control, createBatch, day, LEARNER_HEADERS, learnerRow, markedEnrollmentWorkbook, post, readBatch, sidhState, until, upload } from "./lib/local-stack";
import { addLearners, assertSameAsSidh, check, nextLearnerRow, pushedBatch, refused, registerLearners, runScenarios, scenario, settle } from "./lib/scenarios";

type ImportJob = { committedRows: number; importJobId: string; invalidRows: number; skippedRows: number; status: string; validRows: number };
type ImportRows = { items: Array<{ errors: Array<{ message: string }>; normalized: { personalDetails: { fullName?: string } }; rowNumber: number; status: string }> };
type Preview = { allocations: Array<{ batchId: string; job: { enrollmentJobId: string; validRows: number } | null }>; leftovers: Array<{ candidateName: string | null; reason: string; rowNumber: number }> };

const patch = <T>(path: string, body: unknown) => api<T>(path, { body: JSON.stringify(body), method: "PATCH" });
const uploadLearners = async (rows: string[][]) => api<ImportJob>("/api/v1/candidates/imports", { body: upload(await buildWorkbook("Candidates", [LEARNER_HEADERS, ...rows]), "learners.xlsx"), method: "POST" });
const rowsOf = async (importJobId: string, status: string) => (await api<ImportRows>(`/api/v1/candidates/imports/${importJobId}/rows?page=1&pageSize=100&status=${status}`)).items;
const zipOf = (batchId: string, candidateIds: string[]) => fetch(`${baseUrl}/api/v1/batches/${batchId}/certificates/zip`, { body: JSON.stringify({ candidateIds }), headers: { ...authHeaders(), "content-type": "application/json" }, method: "POST" });
/** Learner numbers that registerLearners never uses. */
let extra = 500_000;
const spareRow = (overrides: Record<string, string> = {}) => learnerRow((extra += 1), overrides);

runScenarios(async () => {
  await scenario("Learner upload: every unusable row says why, and rows that fail on saving are listed", async () => {
    const taken = nextLearnerRow();
    const job = await uploadLearners([
      spareRow(),
      spareRow({ "Center Name": "Lod Test Center" }),
      spareRow({ "Center Name": "Other Center" }),
      spareRow({ DOB: "31/02/2000", Gender: "Man" }),
      taken.row,
    ]);
    check(job.validRows === 2 && job.invalidRows === 3, `${job.validRows} valid, ${job.invalidRows} invalid`);
    const invalid = await rowsOf(job.importJobId, "invalid");
    const reasons = invalid.map((row) => row.errors.map((error) => error.message).join(" | "));
    check(reasons[0]!.includes('"Lod Test Center" is not known'), `reason: ${reasons[0]}`);
    check(reasons[1]!.includes("not allowed to use the training center"), `reason: ${reasons[1]}`);
    check(invalid[2]!.errors.length >= 2, `only one reason: ${reasons[2]}`);

    const other = await uploadLearners([taken.row]);
    await post(`/api/v1/candidates/imports/${other.importJobId}/commit`);
    const saved = await post<ImportJob>(`/api/v1/candidates/imports/${job.importJobId}/commit`);
    check(saved.committedRows === 1 && saved.skippedRows === 1, `saved ${saved.committedRows}, not saved ${saved.skippedRows}`);
    const [skipped] = await rowsOf(job.importJobId, "skipped");
    check(/mobile/i.test(skipped?.errors[0]?.message ?? ""), `reason: ${skipped?.errors[0]?.message}`);
  });

  await scenario("Saving an upload from two tabs at once saves everyone once", async () => {
    const added = Array.from({ length: 40 }, nextLearnerRow);
    const job = await uploadLearners(added.map(({ row }) => row));
    const both = await Promise.allSettled([1, 2].map(() => post<ImportJob>(`/api/v1/candidates/imports/${job.importJobId}/commit`)));
    check(both.some((result) => result.status === "fulfilled"), `both failed: ${JSON.stringify(both)}`);
    const count = await CandidateModel.countDocuments({ mobileNumber: { $in: added.map(({ phone }) => phone) } });
    check(count === 40, `${count} learners for 40 rows`);
    const after = await api<ImportJob>(`/api/v1/candidates/imports/${job.importJobId}`);
    check(after.committedRows === 40 && after.skippedRows === 0 && after.status === "committed", JSON.stringify(after));
  });

  await scenario("Two people fill the last seats at the same moment: never too many learners", async () => {
    const learners = await registerLearners(12);
    for (let round = 0; round < 4; round += 1) {
      const batch = await createBatch(3);
      const groups = [learners.slice(round * 3, round * 3 + 3), learners.slice(((round + 1) % 4) * 3, ((round + 1) % 4) * 3 + 3)];
      const results = await Promise.allSettled(groups.map((group) => addLearners(batch.batchId, group)));
      const members = await BatchCandidateModel.countDocuments({ batchId: batch.batchId });
      const accepted = results.filter((result) => result.status === "fulfilled").length;
      check(members === accepted * 3 && members <= 3, `${members} learners in 3 seats, ${accepted} accepted`);
      check((await readBatch(batch.batchId)).candidateCount === members, "the learner count is wrong");
      await api(`/api/v1/batches/${batch.batchId}`, { method: "DELETE" });
    }
  });

  await scenario("The same learners put in two batches at the same moment end up in one at most", async () => {
    const learners = await registerLearners(3);
    for (let round = 0; round < 4; round += 1) {
      const batches = [await createBatch(3), await createBatch(3)];
      await Promise.allSettled(batches.map((batch) => addLearners(batch.batchId, learners)));
      const members = await BatchCandidateModel.countDocuments({ candidateId: { $in: learners.map((learner) => learner.candidateId) } });
      check(members === 0 || members === 3, `${members} places for 3 learners`);
      for (const batch of batches) await api(`/api/v1/batches/${batch.batchId}`, { method: "DELETE" });
    }
  });

  await scenario("Filling several batches from one file: seats, reasons for the rest, and nothing twice", async () => {
    const learners = await registerLearners(5);
    const [one, two, before] = [await createBatch(2), await createBatch(2), await createBatch(1, { endDate: day(-30), startDate: day(-31), assessmentDate: day(-29) })];
    const batchIds = [one!.batchId, two!.batchId];
    const file = await markedEnrollmentWorkbook(`/api/v1/batches/enrollment-distribute/template?batchIds=${batchIds.join(",")}`, (id) => learners.some((learner) => learner.candidateId === id));
    // One of them gets a place elsewhere on the same days after the file was downloaded.
    const elsewhere = await createBatch(1);
    await addLearners(elsewhere.batchId, [learners[4]!]);
    await addLearners(before!.batchId, [learners[0]!]);
    const send = () => api<Preview>("/api/v1/batches/enrollment-distribute/import", { body: upload(file, "list.xlsx", { batchIds: JSON.stringify(batchIds) }), method: "POST" });
    const preview = await send();
    check(preview.allocations.every((allocation) => allocation.job?.validRows === 2), JSON.stringify(preview.allocations));
    check(preview.leftovers.length === 1 && preview.leftovers[0]!.reason.includes(`already in batch "`), JSON.stringify(preview.leftovers));
    const jobs = preview.allocations.map((allocation) => ({ batchId: allocation.batchId, enrollmentJobId: allocation.job!.enrollmentJobId }));
    const again = await send();
    await post("/api/v1/batches/enrollment-distribute/commit", { jobs });
    check((await BatchCandidateModel.countDocuments({ batchId: { $in: batchIds } })) === 4, "not everyone was added");
    // The second preview was made before the seats were taken.
    const late = await post<{ failed: unknown[] }>("/api/v1/batches/enrollment-distribute/commit", { jobs: again.allocations.map((allocation) => ({ batchId: allocation.batchId, enrollmentJobId: allocation.job!.enrollmentJobId })) });
    check(late.failed.length === 2, "an old preview was accepted");
    check((await BatchCandidateModel.countDocuments({ batchId: { $in: batchIds } })) === 4, "an old preview changed the batches");
  });

  await scenario("Editing a batch: too few seats, a clash or another center is refused with names", async () => {
    const learners = await registerLearners(2);
    const batch = await createBatch(2, { status: "draft" });
    const later = await createBatch(1, { assessmentDate: day(12), endDate: day(10), startDate: day(9) });
    await addLearners(batch.batchId, learners);
    const path = `/api/v1/batches/${batch.batchId}`;
    await refused("BATCH_SIZE_BELOW_LEARNERS", () => patch(path, { batchSize: 1 }));
    await refused("FORBIDDEN", () => patch(path, { centerId: "tc_other" }));
    await addLearners(later.batchId, [learners[0]!]);
    const message = await refused("BATCH_LEARNERS_DO_NOT_FIT", () => patch(path, { assessmentDate: day(12), endDate: day(9) }));
    check(message.includes(`${learners[0]!.fullName}: Learner is already in batch`), message);
    await patch(path, { startDate: day(-4) });
    await patch(path, { batchName: "Renamed" });
    const after = await readBatch(batch.batchId);
    check(after.status === "draft" && after.candidates.length === 2, `the edit left status ${after.status}, ${after.candidates.length} learners`);
  });

  await scenario("A batch is active once SIDH has it, and cancelled when SIDH cancels it", async () => {
    const learners = await registerLearners(1);
    const batch = await createBatch(1, { status: "draft" });
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    await settle(batch.batchId, "batchSync");
    check((await readBatch(batch.batchId)).status === "active", `status is ${(await readBatch(batch.batchId)).status}`);
    await control({ behaviours: { enroll: [{ message: "Batch is Cancelled", mode: "refuse-406", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    await settle(batch.batchId, "enrollmentSync");
    check((await readBatch(batch.batchId)).status === "cancelled", `status is ${(await readBatch(batch.batchId)).status}`);
    // Its learners are free again.
    const next = await pushedBatch(1);
    await addLearners(next.batchId, learners);
    await settle(next.batchId, "enrollmentSync");
    await assertSameAsSidh(next.batchId, 1);
  });

  await scenario("Deleting a batch leaves no lists behind", async () => {
    const learners = await registerLearners(1);
    const batch = await createBatch(2);
    const file = await markedEnrollmentWorkbook(`/api/v1/batches/${batch.batchId}/enrollment-jobs/template`, (id) => id === learners[0]!.candidateId);
    const { enrollmentJobId } = await api<{ enrollmentJobId: string }>(`/api/v1/batches/${batch.batchId}/enrollment-jobs/import`, { body: upload(file, "enroll.xlsx"), method: "POST" });
    check((await BatchEnrollmentRowModel.countDocuments({ enrollmentJobId })) === 1, "the list was not staged");
    await api(`/api/v1/batches/${batch.batchId}`, { method: "DELETE" });
    const left = [await BatchModel.countDocuments({ batchId: batch.batchId }), await BatchEnrollmentJobModel.countDocuments({ batchId: batch.batchId }), await BatchEnrollmentRowModel.countDocuments({ enrollmentJobId })];
    check(left.every((count) => count === 0), `left behind: ${left}`);
  });

  await scenario("Certificates: one login for all, the missing ones named, and a clear answer when there are none", async () => {
    const learners = await registerLearners(7);
    const batch = await pushedBatch(7);
    await addLearners(batch.batchId, learners);
    await settle(batch.batchId, "enrollmentSync");
    const ids = learners.map((learner) => learner.sidhCandidateId!);
    const logins = (await sidhState()).calls.login ?? 0;
    await Promise.all(ids.map((candidateId) => post(`/api/v1/batches/${batch.batchId}/certificates`, { candidateId })));
    await control({ behaviours: { certificate: [{ mode: "ok", times: 2 }, { mode: "refuse", times: 1 }, { mode: "ok" }] } });
    const response = await zipOf(batch.batchId, ids);
    check(response.ok, `zip answered ${response.status}`);
    const missing = unpackCertificateFailures(response.headers.get("x-certificate-failures"));
    check(missing.length === 1 && missing[0]!.message === "Data not found", JSON.stringify(missing));
    const JSZip = (await import("jszip")).default;
    const names = Object.keys((await JSZip.loadAsync(await response.arrayBuffer())).files);
    check(names.length === 7 && names.includes("NOT DOWNLOADED.txt"), names.join(", "));
    check(((await sidhState()).calls.login ?? 0) - logins <= 1, `${((await sidhState()).calls.login ?? 0) - logins} logins`);
    await control({ behaviours: { certificate: [{ mode: "refuse" }] } });
    const none = await zipOf(batch.batchId, ids);
    check(none.status === 502 && ((await none.json()) as { errorCode: string }).errorCode === "CERTIFICATE_ZIP_EMPTY", `answered ${none.status}`);
    check((await zipOf(batch.batchId, Array.from({ length: 101 }, (_, index) => `CAN_${index}`))).status === 400, "101 certificates in one zip were accepted");
  });

  await scenario("Retry on a failed registration starts with all its tries", async () => {
    const { phone, row } = nextLearnerRow();
    const job = await uploadLearners([row]);
    await post(`/api/v1/candidates/imports/${job.importJobId}/commit`);
    const learner = (await CandidateModel.findOne({ mobileNumber: phone }).lean())!;
    await control({ behaviours: { register: [{ message: "Something is wrong", mode: "refuse", times: 1 }] } });
    await post("/api/v1/candidates/sync/bulk", { candidateIds: [learner.candidateId] });
    const failed = await until("registration", 30_000, async () => (await SyncJobModel.findOne({ entityId: learner.candidateId, status: { $in: ["failed", "manual_review", "dead_letter"] } }).lean()) ?? null);
    await SyncJobModel.updateOne({ syncJobId: failed.syncJobId }, { $set: { retryCount: 5 } });
    await control({ behaviours: { register: [{ mode: "fail-502", times: 1 }] } });
    await post(`/api/v1/sync/jobs/${failed.syncJobId}/retry`);
    await until("registration after a second problem", 60_000, async () => ((await CandidateModel.findOne({ mobileNumber: phone }).lean())?.sidhCandidateId ? true : null));
  });
});
