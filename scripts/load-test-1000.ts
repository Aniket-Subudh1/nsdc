/**
 * Runs the whole operator path at a chosen size against a LOCAL copy of the website and worker and
 * the fake SIDH server, then compares what the app recorded with what "SIDH" holds.
 *
 * It refuses to start unless the database, the website and the SIDH address are all on this machine.
 *
 *   DATABASE_URL=mongodb://127.0.0.1:27999/nsdc_loadtest BASE_URL=http://127.0.0.1:3999 \
 *   SIDH_URL=http://127.0.0.1:4599 npx tsx scripts/load-test-1000.ts --size=1000 --enroll=done-502
 *
 * --size       learners in the upload and seats in the batch
 * --enroll     how SIDH treats the first enrollment call: ok, slow, done-502, fail-502, done-hang
 * --api-pid / --worker-pid   processes whose memory is recorded
 */
import { execFileSync } from "node:child_process";

import mongoose from "mongoose";

import { MAX_CERTIFICATES_PER_ZIP } from "@/lib/certificate-zip";
import { BatchModel } from "@/lib/server/models/batch";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";

import { api, assessmentFor, authHeaders, baseUrl, buildWorkbook, control, createBatch, LEARNER_HEADERS, learnerRow, markedEnrollmentWorkbook, option, post, prepareStack, readBatch, sidhState, until, upload } from "./lib/local-stack";

const size = Number(option("size", "80"));
const enrollMode = option("enroll", "ok");
const slowMs = Number(option("slow-ms", "90000"));
const apiPid = option("api-pid");
const workerPid = option("worker-pid");

type Step = { apiMb?: number; name: string; note?: string; seconds: number; workerMb?: number };
const steps: Step[] = [];
const problems: string[] = [];

function memoryMb(pid: string) {
  if (!pid) return undefined;
  try {
    return Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", pid]).toString().trim()) / 1024);
  } catch {
    return undefined;
  }
}

async function step<T>(name: string, work: () => Promise<T>, note?: (result: T) => string): Promise<T> {
  const startedAt = Date.now();
  let apiMb = 0;
  let workerMb = 0;
  const sample = () => {
    apiMb = Math.max(apiMb, memoryMb(apiPid) ?? 0);
    workerMb = Math.max(workerMb, memoryMb(workerPid) ?? 0);
  };
  const timer = setInterval(sample, 500);
  try {
    const result = await work();
    sample();
    steps.push({ apiMb: apiMb || undefined, name, note: note?.(result), seconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)), workerMb: workerMb || undefined });
    console.log(`  ${steps.at(-1)!.seconds}s  ${name}${steps.at(-1)!.note ? `  (${steps.at(-1)!.note})` : ""}  web ${apiMb}MB worker ${workerMb}MB`);
    return result;
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  console.log(`\nsize ${size}, enrollment behaviour "${enrollMode}"`);
  await prepareStack();

  // ---- learners -------------------------------------------------------------------------------
  const file = await buildWorkbook("Candidates", [LEARNER_HEADERS, ...Array.from({ length: size }, (_, index) => learnerRow(index + 1))]);
  const job = await step("Upload learner Excel (check rows)", () => api<{ importJobId: string; validRows: number }>("/api/v1/candidates/imports", { body: upload(file, "learners.xlsx"), method: "POST" }), (result) => `${result.validRows} valid`);
  if (job.validRows !== size) problems.push(`upload accepted ${job.validRows} of ${size} rows`);
  await step("Save uploaded learners", () => api(`/api/v1/candidates/imports/${job.importJobId}/commit`, { body: "{}", method: "POST" }));
  const saved = await CandidateModel.countDocuments({});
  if (saved !== size) problems.push(`${saved} learners saved, expected ${size}`);

  const candidateIds = (await CandidateModel.find({}).select({ candidateId: 1 }).lean()).map((candidate) => candidate.candidateId);
  await step("Add all learners to the sync queue", () => api("/api/v1/candidates/sync/bulk", { body: JSON.stringify({ candidateIds }), method: "POST" }));
  await step("Register every learner on SIDH (worker)", () => until("registration", 20 * 60_000, async () => ((await CandidateModel.countDocuments({ sidhCandidateId: { $nin: [null, ""] }, "syncState.status": "synced" })) === size ? true : null)));
  const registered = (await sidhState()).learners.length;
  if (registered !== size) problems.push(`SIDH holds ${registered} learners, expected ${size}`);

  // ---- batch ----------------------------------------------------------------------------------
  const batch = await step("Create batch", () => createBatch(size));
  await step("Push batch to SIDH", async () => {
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    return until("batch push", 120_000, async () => ((await readBatch(batch.batchId)).sidhBatchId ? true : null));
  });

  const behaviour = {
    "done-502": [{ delayMs: 3_000, mode: "done-502", times: 1 }],
    "done-hang": [{ mode: "done-hang", times: 1 }],
    "fail-502": [{ mode: "fail-502", times: 1 }],
    ok: [],
    slow: [{ delayMs: slowMs, mode: "ok", times: 1 }],
  }[enrollMode];
  if (!behaviour) throw new Error(`Unknown --enroll=${enrollMode}`);
  await control({ behaviours: { enroll: behaviour } });

  const marked = await step("Download enrollment Excel and mark everyone Yes", () => markedEnrollmentWorkbook(`/api/v1/batches/${batch.batchId}/enrollment-jobs/template`), (buffer) => `${Math.round(buffer.byteLength / 1024)} KB`);
  const enrollmentJob = await step("Upload enrollment Excel (check rows)", () => api<{ enrollmentJobId: string; validRows: number }>(`/api/v1/batches/${batch.batchId}/enrollment-jobs/import`, { body: upload(marked, "enroll.xlsx"), method: "POST" }), (result) => `${result.validRows} valid`);
  if (enrollmentJob.validRows !== size) problems.push(`enrollment upload accepted ${enrollmentJob.validRows} of ${size} rows`);
  await step("Save enrollment (adds learners to batch)", () => api(`/api/v1/batches/${batch.batchId}/enrollment-jobs/${enrollmentJob.enrollmentJobId}/commit`, { method: "POST" }));

  const settled = await step("Enroll batch on SIDH (worker)", () => until("enrollment", 15 * 60_000, async () => {
    const state = await BatchSyncStateModel.findOne({ batchId: batch.batchId }).lean();
    const status = state?.enrollmentSync?.status ?? "";
    return ["synced", "failed", "manual_review", "cancelled"].includes(status) ? status : null;
  }), (status) => status);

  // ---- compare --------------------------------------------------------------------------------
  const compareEnrollment = async (moment: string) => {
    const state = await sidhState();
    const local = await BatchModel.findOne({ batchId: batch.batchId }).lean();
    const remote = state.batches.find((entry) => String(entry.batchId) === local?.sidhBatchId);
    const members = await BatchCandidateModel.find({ batchId: batch.batchId }).lean();
    const ids = new Map((await CandidateModel.find({}).select({ candidateId: 1, sidhCandidateId: 1 }).lean()).map((candidate) => [candidate.candidateId, candidate.sidhCandidateId]));
    const localEnrolled = new Set(members.filter((member) => member.enrollmentStatus === "synced").map((member) => ids.get(member.candidateId)));
    const remoteEnrolled = new Set(remote?.enrolled ?? []);
    if (state.batches.length !== 1) problems.push(`${moment}: ${state.batches.length} batches on SIDH, expected 1`);
    const onlyHere = [...localEnrolled].filter((id) => !remoteEnrolled.has(id ?? "")).length;
    const onlyThere = [...remoteEnrolled].filter((id) => !localEnrolled.has(id)).length;
    if (onlyHere) problems.push(`${moment}: ${onlyHere} learners enrolled here but not on SIDH`);
    if (onlyThere) problems.push(`${moment}: ${onlyThere} learners enrolled on SIDH but not here`);
    return { localEnrolled: localEnrolled.size, remoteEnrolled: remoteEnrolled.size };
  };
  const compared = await compareEnrollment("after enrollment");
  if (settled !== "synced") problems.push(`enrollment ended as ${settled}`);
  console.log(`  enrolled here ${compared.localEnrolled}, on SIDH ${compared.remoteEnrolled}`);

  // ---- after enrollment -------------------------------------------------------------------------
  const opened = await step("Open batch details", () => readBatch(batch.batchId), (view) => `${Math.round(JSON.stringify(view).length / 1024)} KB`);
  await step("Submit assessment", () => post(`/api/v1/batches/${batch.batchId}/assessment`, { candidates: opened.candidates.map((candidate, index) => assessmentFor(candidate, index)) }));
  const assessed = Object.keys((await sidhState()).batches[0]?.assessed ?? {}).length;
  if (assessed !== size) problems.push(`SIDH holds ${assessed} assessments, expected ${size}`);
  await step("Refresh status", () => api(`/api/v1/batches/${batch.batchId}/status`, { method: "POST" }));
  const remoteStatus = (await BatchSyncStateModel.findOne({ batchId: batch.batchId }).lean())?.batchSync?.remoteStatus;
  if (remoteStatus !== "assessed") problems.push(`batch shows "${remoteStatus}" after an accepted assessment and Refresh status`);

  // One zip after another, as the screen does. The longest one counts, since each is a request of its own.
  const enrolledIds = opened.candidates.map((candidate) => candidate.sidhCandidateId as string);
  let certificateCount = 0;
  let certificateBytes = 0;
  let slowestZipMs = 0;
  await step("Download all certificates (zips of 100)", async () => {
    for (let start = 0; start < enrolledIds.length; start += MAX_CERTIFICATES_PER_ZIP) {
      const startedAt = Date.now();
      const response = await fetch(`${baseUrl}/api/v1/batches/${batch.batchId}/certificates/zip`, {
        body: JSON.stringify({ candidateIds: enrolledIds.slice(start, start + MAX_CERTIFICATES_PER_ZIP) }),
        headers: { ...authHeaders(), "content-type": "application/json" },
        method: "POST",
      });
      if (!response.ok) throw new Error(`Zip failed: ${await response.text()}`);
      certificateCount += Number(response.headers.get("x-certificate-downloaded-count"));
      certificateBytes += (await response.arrayBuffer()).byteLength;
      slowestZipMs = Math.max(slowestZipMs, Date.now() - startedAt);
    }
    if (certificateCount !== size) problems.push(`the zips hold ${certificateCount} of ${size} certificates`);
  }, () => `${certificateCount} files, ${Math.round(certificateBytes / 1024 / 1024)} MB, slowest zip ${(slowestZipMs / 1000).toFixed(1)} s`);

  await step("Dashboard summary", () => api("/api/v1/dashboard/summary"));
  await compareEnrollment("at the end");
  console.log(problems.length ? `\nPROBLEMS\n - ${problems.join("\n - ")}` : "\nNo lost or wrong records.");
  console.log(`RESULT ${JSON.stringify({ calls: (await sidhState()).calls, enrollMode, problems, size, steps })}`);
}

main()
  .then(() => mongoose.disconnect())
  .then(() => process.exit(problems.length ? 2 : 0))
  .catch(async (error) => {
    console.error(`\nSTOPPED: ${error instanceof Error ? error.message : error}`);
    if (problems.length) console.error(` - ${problems.join("\n - ")}`);
    console.log(`RESULT ${JSON.stringify({ enrollMode, problems, size, steps, stopped: error instanceof Error ? error.message : String(error) })}`);
    process.exit(1);
  });
