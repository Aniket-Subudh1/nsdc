/**
 * The common part of the scenario scripts: a worker that can be killed, learners and batches to work
 * with, and a report of what passed. Local only; see local-stack.ts.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import mongoose from "mongoose";

import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";

import { api, ApiCallError, type BatchView, buildWorkbook, control, createBatch, LEARNER_HEADERS, learnerRow, option, post, prepareStack, readBatch, sidhState, until, upload } from "./local-stack";

const only = option("only").toLowerCase();
/** `--share=2/3` runs every third scenario, starting with the second, so a long list can be split up. */
const [share, shares] = (option("share") || "1/1").split("/").map(Number) as [number, number];
const results: Array<{ name: string; problem?: string }> = [];
let position = 0;
let worker: ChildProcess | null = null;
let nextLearner = 1;

export function startWorker() {
  worker = spawn(process.execPath, ["--import", "tsx", "scripts/worker.ts"], { env: { ...process.env, DATABASE_URL: process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL }, stdio: "ignore" });
  return delay(2_500);
}
export function killWorker() {
  worker?.kill("SIGKILL");
  worker = null;
}
/** Kills the worker, waits until its job counts as dead, and starts another one. */
export async function replaceWorker(lease: "SIDH_ENROLLMENT_LEASE_TTL_MS" | "SIDH_LEASE_TTL_MS") {
  killWorker();
  await delay(leaseMs(lease) + 500);
  await startWorker();
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export async function refused(code: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof ApiCallError && error.errorCode === code) return error.message;
    throw new Error(`expected ${code}, got ${error instanceof Error ? error.message : error}`);
  }
  throw new Error(`expected ${code}, but it was accepted`);
}

export async function scenario(name: string, work: () => Promise<void>, options: { always?: boolean } = {}) {
  if (!options.always) {
    position += 1;
    if ((only && !name.toLowerCase().includes(only)) || (position - 1) % shares !== share - 1) return;
  }
  const startedAt = Date.now();
  let problem: string | undefined;
  try {
    await control({ behaviours: {} });
    await work();
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  results.push({ name, problem });
  console.log(`${problem ? "FAIL" : "ok  "} ${((Date.now() - startedAt) / 1000).toFixed(1)}s  ${name}${problem ? `\n       ${problem}` : ""}`);
}

export function nextLearnerRow() {
  const index = nextLearner;
  nextLearner += 1;
  return { phone: String(9_100_000_000 + index), row: learnerRow(index) };
}

/** Saves learners from Excel and waits until SIDH has given each an ID. */
export async function registerLearners(count: number) {
  const added = Array.from({ length: count }, nextLearnerRow);
  const file = await buildWorkbook("Candidates", [LEARNER_HEADERS, ...added.map(({ row }) => row)]);
  const job = await api<{ importJobId: string }>("/api/v1/candidates/imports", { body: upload(file, "learners.xlsx"), method: "POST" });
  await post(`/api/v1/candidates/imports/${job.importJobId}/commit`);
  const learners = () => CandidateModel.find({ mobileNumber: { $in: added.map(({ phone }) => phone) } }).lean();
  await post("/api/v1/candidates/sync/bulk", { candidateIds: (await learners()).map((learner) => learner.candidateId) });
  return until("registration", 60_000, async () => {
    const saved = await learners();
    return saved.length === count && saved.every((learner) => learner.sidhCandidateId) ? saved : null;
  });
}

export const syncStateOf = async (batchId: string) => (await BatchSyncStateModel.findOne({ batchId }).lean())!;
export const settle = (batchId: string, key: "batchSync" | "enrollmentSync", limitMs = 60_000) =>
  until(key, limitMs, async () => {
    const state = (await syncStateOf(batchId))[key]!;
    return ["synced", "failed", "manual_review", "cancelled"].includes(state.status ?? "") ? state : null;
  });
export async function pushedBatch(size: number) {
  const batch = await createBatch(size);
  await post(`/api/v1/batches/${batch.batchId}/sync`);
  await settle(batch.batchId, "batchSync");
  return readBatch(batch.batchId);
}
export const addLearners = (batchId: string, learners: Array<{ candidateId: string }>) => post<BatchView>(`/api/v1/batches/${batchId}/candidates`, { candidateIds: learners.map((learner) => learner.candidateId) });
export const onSidh = async (sidhBatchId: string | null) => (await sidhState()).batches.find((entry) => String(entry.batchId) === sidhBatchId);

/** The app and SIDH must name the same learners as enrolled. */
export async function assertSameAsSidh(batchId: string, expected: number) {
  const batch = await readBatch(batchId);
  const here = batch.candidates.filter((candidate) => candidate.enrollmentStatus === "synced").map((candidate) => candidate.sidhCandidateId).sort();
  const there = [...((await onSidh(batch.sidhBatchId))?.enrolled ?? [])].sort();
  check(JSON.stringify(here) === JSON.stringify(there), `enrolled here ${here.length}, on SIDH ${there.length}`);
  check(here.length === expected, `expected ${expected} enrolled, found ${here.length}`);
  return batch;
}

/** How long the website and worker wait before calling a job dead; they must run with the same values. */
export function leaseMs(name: "SIDH_ENROLLMENT_LEASE_TTL_MS" | "SIDH_LEASE_TTL_MS") {
  const value = Number(process.env[name]);
  if (!(value > 0 && value <= 15_000)) {
    throw new Error(`Set ${name}=8000 for the website and for this script, or the worker-crash scenarios wait for minutes and fail`);
  }
  return value;
}

export function runScenarios(work: () => Promise<void>) {
  const main = async () => {
    leaseMs("SIDH_ENROLLMENT_LEASE_TTL_MS");
    leaseMs("SIDH_LEASE_TTL_MS");
    await prepareStack();
    await startWorker();
    await work();
  };
  void main()
    .then(() => 0, (error) => {
      console.error(`STOPPED: ${error instanceof Error ? error.message : error}`);
      return 1;
    })
    .then(async (code) => {
      killWorker();
      await mongoose.disconnect();
      const failed = results.filter((result) => result.problem).length;
      console.log(`\n${results.length - failed} of ${results.length} scenarios passed`);
      process.exit(code || (failed ? 2 : 0));
    });
}
