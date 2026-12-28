/**
 * Puts the running website and worker through the situations that used to leave wrong records, and
 * checks after each one that the app and "SIDH" agree. Local only; see scripts/lib/local-stack.ts.
 *
 *   SIDH_LEASE_TTL_MS=8000 SIDH_ENROLLMENT_LEASE_TTL_MS=8000 npx tsx scripts/enrollment-scenarios.ts [--only=text] [--share=1/3]
 *
 * It starts and kills its own worker, because some scenarios are about the worker dying mid-call.
 */
import { setTimeout as delay } from "node:timers/promises";

import { BatchModel } from "@/lib/server/models/batch";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";

import { api, buildWorkbook, control, createBatch, LEARNER_HEADERS, post, readBatch, sidhState, until, upload } from "./lib/local-stack";
import { addLearners, assertSameAsSidh, check, killWorker, nextLearnerRow, onSidh, pushedBatch, refused, registerLearners, replaceWorker, runScenarios, scenario, settle, startWorker, syncStateOf } from "./lib/scenarios";

runScenarios(async () => {
  await scenario("Five quick clicks on Push create one batch on SIDH", async () => {
    const batch = await createBatch(2);
    await control({ behaviours: { create: [{ delayMs: 3_000, mode: "ok" }] } });
    const before = (await sidhState()).batches.length;
    for (let click = 0; click < 5; click += 1) {
      await post(`/api/v1/batches/${batch.batchId}/sync`, { forceResync: true });
      await delay(400);
    }
    await settle(batch.batchId, "batchSync");
    await delay(1_500);
    await post(`/api/v1/batches/${batch.batchId}/sync`, { forceResync: true });
    await delay(1_500);
    check((await sidhState()).batches.length === before + 1, `${(await sidhState()).batches.length - before} batches were created on SIDH`);
  });

  await scenario("SIDH creates the batch but its gateway answers 502: no second batch, then link it", async () => {
    const batch = await createBatch(2);
    const before = (await sidhState()).batches.length;
    await control({ behaviours: { create: [{ mode: "done-502", times: 1 }] } });
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    const push = await settle(batch.batchId, "batchSync");
    check(push.lastFailureCode === "SIDH_BATCH_CREATE_UNCONFIRMED", `ended as ${push.status} ${push.lastFailureCode}`);
    await delay(7_000);
    const state = await sidhState();
    check(state.batches.length === before + 1, "the app created it again by itself");
    const remoteId = state.batches.at(-1)!.batchId;
    await refused("SIDH_BATCH_ID_INVALID", () => post(`/api/v1/batches/${batch.batchId}/link-sidh`, { sidhBatchId: "already" }));
    await post(`/api/v1/batches/${batch.batchId}/link-sidh`, { sidhBatchId: remoteId });
    check((await readBatch(batch.batchId)).sidhBatchId === String(remoteId), "the linked ID was not saved");
    const other = await createBatch(2);
    await refused("SIDH_BATCH_ID_IN_USE", () => post(`/api/v1/batches/${other.batchId}/link-sidh`, { sidhBatchId: remoteId }));
  });

  await scenario("Repeated clicks on Push enrollment send the list once", async () => {
    const learners = await registerLearners(3);
    const batch = await pushedBatch(3);
    await control({ behaviours: { enroll: [{ delayMs: 3_000, mode: "ok" }] } });
    const before = (await sidhState()).calls.enroll ?? 0;
    await addLearners(batch.batchId, learners);
    for (let click = 0; click < 5; click += 1) {
      await post(`/api/v1/batches/${batch.batchId}/enrollment-sync`, { forceResync: true });
      await delay(300);
    }
    await settle(batch.batchId, "enrollmentSync");
    await assertSameAsSidh(batch.batchId, 3);
    check((await sidhState()).calls.enroll === before + 1, `SIDH was called ${(await sidhState()).calls.enroll! - before} times`);
  });

  await scenario("SIDH enrolls but its gateway answers 502: the retry recognises it", async () => {
    const learners = await registerLearners(3);
    const batch = await pushedBatch(3);
    await control({ behaviours: { enroll: [{ mode: "done-502", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.status === "synced", `ended as ${state.status} ${state.lastFailureMessage}`);
    await assertSameAsSidh(batch.batchId, 3);
  });

  await scenario("SIDH already holds other learners: nobody new is recorded as enrolled", async () => {
    const [first, second] = [await registerLearners(2), await registerLearners(2)];
    const batch = await pushedBatch(2);
    // Someone enrolled two others directly on the portal.
    await fetch(`${process.env.SIDH_URL}/api/thirdparty/v1/enroll/Candidate`, { body: JSON.stringify({ batchId: Number(batch.sidhBatchId), candidateIds: first.map((learner) => learner.sidhCandidateId) }), method: "POST" });
    await addLearners(batch.batchId, second);
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.lastFailureCode === "SIDH_BATCH_ALREADY_ENROLLED", `ended as ${state.status} ${state.lastFailureCode}`);
    check((await readBatch(batch.batchId)).candidates.every((candidate) => candidate.enrollmentStatus === "manual_review"), "someone is shown as enrolled");
  });

  await scenario("Once enrolled, nothing here can undo it or add to it", async () => {
    const [learners, [extra]] = [await registerLearners(3), await registerLearners(1)];
    const batch = await pushedBatch(3);
    await addLearners(batch.batchId, learners);
    await settle(batch.batchId, "enrollmentSync");
    const calls = (await sidhState()).calls.enroll;
    await control({ behaviours: { enroll: [{ mode: "fail-502" }] } });
    await post(`/api/v1/batches/${batch.batchId}/enrollment-sync`, { forceResync: true });
    await delay(1_500);
    await assertSameAsSidh(batch.batchId, 3);
    check((await sidhState()).calls.enroll === calls, "the enrolled batch was sent to SIDH again");
    await refused("CANDIDATE_ALREADY_ENROLLED", () => api(`/api/v1/batches/${batch.batchId}/candidates/${learners[0]!.candidateId}`, { method: "DELETE" }));
    await refused("NO_REMOVABLE_CANDIDATES", () => api(`/api/v1/batches/${batch.batchId}/candidates`, { method: "DELETE" }));
    await refused("SIDH_BATCH_ALREADY_ENROLLED", () => addLearners(batch.batchId, [extra!]));
  });

  await scenario("SIDH refuses the list: learners go to review, can be replaced, and the batch then enrolls", async () => {
    const [learners, [spare]] = [await registerLearners(3), await registerLearners(1)];
    const batch = await pushedBatch(3);
    await control({ behaviours: { enroll: [{ message: `Candidate ${learners[0]!.sidhCandidateId} does not exist`, mode: "refuse", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.status === "manual_review" && state.lastFailureCode === "SIDH_REQUEST_REJECTED", `ended as ${state.status} ${state.lastFailureCode}`);
    await api(`/api/v1/batches/${batch.batchId}/candidates/${learners[0]!.candidateId}`, { method: "DELETE" });
    const after = await readBatch(batch.batchId);
    check(after.candidates.length === 2 && after.syncState.enrollmentSync.lastFailureMessage === null, "the old error stayed after the learner was replaced");
    await addLearners(batch.batchId, [spare!]);
    await settle(batch.batchId, "enrollmentSync");
    await assertSameAsSidh(batch.batchId, 3);
  });

  await scenario("Learners cannot be swapped while the list is being sent", async () => {
    const learners = await registerLearners(2);
    const batch = await pushedBatch(2);
    await control({ behaviours: { enroll: [{ delayMs: 4_000, mode: "ok" }] } });
    await addLearners(batch.batchId, learners);
    await until("push to start", 10_000, async () => ((await syncStateOf(batch.batchId)).enrollmentSync!.status === "processing" ? true : null));
    await refused("ENROLLMENT_PUSH_IN_PROGRESS", () => api(`/api/v1/batches/${batch.batchId}/candidates/${learners[0]!.candidateId}`, { method: "DELETE" }));
    await settle(batch.batchId, "enrollmentSync");
    await assertSameAsSidh(batch.batchId, 2);
  });

  await scenario("SIDH ends the session in the middle: the app signs in again and carries on", async () => {
    const learners = await registerLearners(2);
    const batch = await pushedBatch(2);
    await control({ behaviours: { enroll: [{ mode: "csrf-403", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.status === "synced", `ended as ${state.status} ${state.lastFailureMessage}`);
    await assertSameAsSidh(batch.batchId, 2);
  });

  await scenario("Worker killed while SIDH is enrolling: picked up again, recorded once", async () => {
    const learners = await registerLearners(3);
    const batch = await pushedBatch(3);
    await control({ behaviours: { enroll: [{ mode: "done-hang", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    await until("SIDH to have the list", 15_000, async () => ((await sidhState()).batches.find((entry) => String(entry.batchId) === batch.sidhBatchId)?.enrolled.length ? true : null));
    await replaceWorker("SIDH_ENROLLMENT_LEASE_TTL_MS");
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.status === "synced", `ended as ${state.status} ${state.lastFailureCode} ${state.lastFailureMessage}`);
    await assertSameAsSidh(batch.batchId, 3);
  });

  await scenario("Worker killed while SIDH is creating a batch: asks a person instead of creating it twice", async () => {
    const batch = await createBatch(2);
    const before = (await sidhState()).batches.length;
    await control({ behaviours: { create: [{ mode: "done-hang", times: 1 }] } });
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    await until("SIDH to have the batch", 15_000, async () => ((await sidhState()).batches.length === before + 1 ? true : null));
    await replaceWorker("SIDH_LEASE_TTL_MS");
    const push = await settle(batch.batchId, "batchSync");
    check(push.lastFailureCode === "SIDH_BATCH_CREATE_UNCONFIRMED", `ended as ${push.status} ${push.lastFailureCode}`);
    check((await sidhState()).batches.length === before + 1, "a second batch was created on SIDH");
  });

  await scenario("Worker killed while registering a learner: the ID is still saved", async () => {
    const { phone, row } = nextLearnerRow();
    const file = await buildWorkbook("Candidates", [LEARNER_HEADERS, row]);
    const job = await api<{ importJobId: string }>("/api/v1/candidates/imports", { body: upload(file, "one.xlsx"), method: "POST" });
    await post(`/api/v1/candidates/imports/${job.importJobId}/commit`);
    const before = (await sidhState()).learners.length;
    await control({ behaviours: { register: [{ mode: "done-hang", times: 1 }] } });
    const learner = () => CandidateModel.findOne({ mobileNumber: phone }).lean();
    await post("/api/v1/candidates/sync/bulk", { candidateIds: [(await learner())!.candidateId] });
    await until("SIDH to have the learner", 15_000, async () => ((await sidhState()).learners.length === before + 1 ? true : null));
    await replaceWorker("SIDH_LEASE_TTL_MS");
    const saved = await until("the ID", 30_000, async () => ((await learner())?.sidhCandidateId ? learner() : null));
    check(saved?.syncState?.status === "synced", `learner shows ${saved?.syncState?.status}`);
    check((await sidhState()).learners.length === before + 1, "registered twice");
  });

  await scenario("SIDH answers 500 to a new batch: nobody can push or delete it before looking at the portal", async () => {
    const batch = await createBatch(2);
    const before = (await sidhState()).calls.create ?? 0;
    await control({ behaviours: { create: [{ mode: "error-500", times: 1 }] } });
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    const push = await settle(batch.batchId, "batchSync");
    check(push.lastFailureCode === "SIDH_BATCH_CREATE_UNCONFIRMED", `ended as ${push.status} ${push.lastFailureCode}`);
    await refused("SIDH_BATCH_CREATE_UNCONFIRMED", () => post(`/api/v1/batches/${batch.batchId}/sync`, { forceResync: true }));
    await refused("SIDH_BATCH_CREATE_UNCONFIRMED", () => api(`/api/v1/batches/${batch.batchId}`, { method: "DELETE" }));
    check((await sidhState()).calls.create === before + 1, "SIDH was asked again");
    await post(`/api/v1/batches/${batch.batchId}/sync`, { confirmedNotOnSidh: true });
    const second = await settle(batch.batchId, "batchSync");
    check(second.status === "synced" && (await sidhState()).calls.create === before + 2, `after the confirmation it ended as ${second.status} ${second.lastFailureCode}`);
  });

  await scenario("A push cut off by the previous version of the app is not sent a second time", async () => {
    const batch = await createBatch(2);
    // That version kept no record of a running push, only the status.
    await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: { "batchSync.attempts": [], "batchSync.lastJobId": "bsjob_old", "batchSync.lockId": "lock_old", "batchSync.lockedAt": new Date(Date.now() - 3_600_000), "batchSync.status": "processing" } }, { upsert: false });
    const before = (await sidhState()).calls.create ?? 0;
    await replaceWorker("SIDH_LEASE_TTL_MS");
    const push = await settle(batch.batchId, "batchSync");
    check(push.lastFailureCode === "SIDH_BATCH_CREATE_UNCONFIRMED", `ended as ${push.status} ${push.lastFailureCode}`);
    check(((await sidhState()).calls.create ?? 0) === before, "it was sent to SIDH");
  });

  await scenario("The session ends, the app signs in again and is killed while SIDH creates the batch: asks a person", async () => {
    const batch = await createBatch(2);
    const before = (await sidhState()).batches.length;
    await control({ behaviours: { create: [{ mode: "csrf-403", times: 1 }, { mode: "done-hang", times: 1 }] } });
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    await until("SIDH to have the batch", 15_000, async () => ((await sidhState()).batches.length === before + 1 ? true : null));
    await replaceWorker("SIDH_LEASE_TTL_MS");
    const push = await settle(batch.batchId, "batchSync");
    check(push.lastFailureCode === "SIDH_BATCH_CREATE_UNCONFIRMED", `ended as ${push.status} ${push.lastFailureCode}`);
    check((await sidhState()).batches.length === before + 1, "a second batch was created on SIDH");
  });

  await scenario("The app stops between SIDH's yes and saving it: number and learners are recovered from the log", async () => {
    const learners = await registerLearners(2);
    const batch = await pushedBatch(2);
    await addLearners(batch.batchId, learners);
    await settle(batch.batchId, "enrollmentSync");
    // Take back everything the app had saved after SIDH's two answers.
    const sent = await syncStateOf(batch.batchId);
    const cutOff = (attempts: Array<Record<string, unknown>>) => attempts.map((attempt) => ({ ...attempt, finishedAt: null, outcome: null, status: "processing" }));
    const old = new Date(Date.now() - 3_600_000);
    await BatchCandidateModel.updateMany({ batchId: batch.batchId }, { $set: { enrolledAt: null, enrollmentStatus: "queued" } });
    await BatchModel.updateOne({ batchId: batch.batchId }, { $set: { sidhBatchId: null } });
    await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: {
      batchSync: { ...sent.batchSync, attempts: cutOff(sent.batchSync!.attempts as never), lockId: "lock_x", lockedAt: old, status: "processing" },
      enrollmentSync: { ...sent.enrollmentSync, attempts: cutOff(sent.enrollmentSync!.attempts as never), lockId: "lock_y", lockedAt: old, status: "processing" },
      sidhBatchId: null,
    } });
    const before = (await sidhState()).calls;
    await replaceWorker("SIDH_LEASE_TTL_MS");
    await until("the number", 30_000, async () => ((await readBatch(batch.batchId)).sidhBatchId ? true : null));
    await until("the learners", 60_000, async () => ((await syncStateOf(batch.batchId)).enrollmentSync!.status === "synced" ? true : null));
    const saved = await assertSameAsSidh(batch.batchId, 2);
    check(saved.sidhBatchId === batch.sidhBatchId, `the number became ${saved.sidhBatchId}`);
    const after = (await sidhState()).calls;
    check(after.create === before.create && after.enroll === before.enroll, "SIDH was asked again");
  });

  await scenario("The app stops after saving the batch number but before queuing the learners: they are still enrolled", async () => {
    const learners = await registerLearners(2);
    const batch = await pushedBatch(2);
    killWorker();
    await addLearners(batch.batchId, learners);
    const { batchSync } = await syncStateOf(batch.batchId);
    const attempts = batchSync!.attempts.map((attempt) => ({ ...attempt, finishedAt: null, outcome: null, status: "processing" }));
    await BatchCandidateModel.updateMany({ batchId: batch.batchId }, { $set: { enrollmentStatus: "not_synced" } });
    await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, {
      $set: { batchSync: { ...batchSync, attempts, lockId: "lock_x", lockedAt: new Date(Date.now() - 3_600_000), status: "processing" } },
      $unset: { enrollmentSync: 1 },
    });
    const before = (await sidhState()).calls.create;
    await startWorker();
    await until("the enrollment", 60_000, async () => ((await syncStateOf(batch.batchId)).enrollmentSync?.status === "synced" ? true : null));
    await assertSameAsSidh(batch.batchId, 2);
    check((await sidhState()).calls.create === before, "the batch was created again");
  });

  await scenario("While SIDH is creating the batch, nobody can link another number or delete it", async () => {
    const batch = await createBatch(1);
    await control({ behaviours: { create: [{ delayMs: 3_000, mode: "ok", times: 1 }] } });
    await post(`/api/v1/batches/${batch.batchId}/sync`);
    await until("the push to start", 15_000, async () => ((await syncStateOf(batch.batchId)).batchSync!.status === "processing" ? true : null));
    await refused("BATCH_SYNC_IN_PROGRESS", () => post(`/api/v1/batches/${batch.batchId}/link-sidh`, { sidhBatchId: 7_777_777 }));
    await refused("BATCH_SYNC_IN_PROGRESS", () => api(`/api/v1/batches/${batch.batchId}`, { method: "DELETE" }));
    const push = await settle(batch.batchId, "batchSync");
    const saved = await readBatch(batch.batchId);
    check(push.status === "synced" && (await onSidh(saved.sidhBatchId))?.name === "Test batch " + saved.batchCode.replace("LT-", ""), `linked to ${saved.sidhBatchId}`);
  });

  await scenario("The app stops after marking one of three learners as enrolled: the other two follow", async () => {
    const learners = await registerLearners(3);
    const batch = await pushedBatch(3);
    await control({ behaviours: { enroll: [{ mode: "done-hang", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    await until("SIDH to have the list", 15_000, async () => ((await onSidh(batch.sidhBatchId))?.enrolled.length ? true : null));
    await BatchCandidateModel.updateOne({ batchId: batch.batchId, candidateId: learners[0]!.candidateId }, { $set: { enrolledAt: new Date(), enrollmentStatus: "synced" } });
    await replaceWorker("SIDH_ENROLLMENT_LEASE_TTL_MS");
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.status === "synced", `ended as ${state.status} ${state.lastFailureCode}`);
    await assertSameAsSidh(batch.batchId, 3);
  });

  await scenario("An enrollment the previous version left without an answer is recognised when it is sent again", async () => {
    const learners = await registerLearners(3);
    const batch = await pushedBatch(3);
    await control({ behaviours: { enroll: [{ mode: "done-502", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    await until("the first answer", 15_000, async () => ((await syncStateOf(batch.batchId)).enrollmentSync!.lastFailureCode ? true : null));
    killWorker();
    // How that version saved it: no fingerprint and no outcome, and out of tries.
    const attempt = { attemptId: "enatt_old", failureCode: "SIDH_SERVER_ERROR", operation: "enrollment_sync", responseCode: 502, retryable: true, startedAt: new Date(), status: "failed" };
    await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: { "enrollmentSync.attempts": [attempt], "enrollmentSync.nextRunAt": null, "enrollmentSync.status": "failed" } });
    await refused("ENROLLMENT_UNCONFIRMED", () => api(`/api/v1/batches/${batch.batchId}/candidates/${learners[0]!.candidateId}`, { method: "DELETE" }));
    await refused("ENROLLMENT_UNCONFIRMED", () => api(`/api/v1/batches/${batch.batchId}/candidates`, { method: "DELETE" }));
    await startWorker();
    await post(`/api/v1/batches/${batch.batchId}/enrollment-sync`);
    const state = await settle(batch.batchId, "enrollmentSync");
    check(state.status === "synced", `ended as ${state.status} ${state.lastFailureCode}`);
    await assertSameAsSidh(batch.batchId, 3);
  });

  for (const [mode, meaning] of [["odd-200", "did nothing"], ["done-odd-200", "had enrolled them"]] as const) {
    await scenario(`SIDH answers an enrollment with a maintenance page and status 200, and ${meaning}`, async () => {
      const learners = await registerLearners(2);
      const batch = await pushedBatch(2);
      await control({ behaviours: { enroll: [{ mode, times: 1 }] } });
      await addLearners(batch.batchId, learners);
      await until("the first answer", 15_000, async () => ((await syncStateOf(batch.batchId)).enrollmentSync!.lastFailureCode === "SIDH_ENROLLMENT_UNCONFIRMED" ? true : null));
      check((await readBatch(batch.batchId)).candidates.every((candidate) => candidate.enrollmentStatus === "queued"), "someone is shown as enrolled without a confirmation");
      const state = await settle(batch.batchId, "enrollmentSync");
      check(state.status === "synced", `ended as ${state.status} ${state.lastFailureCode}`);
      await assertSameAsSidh(batch.batchId, 2);
    });
  }

  await scenario("SIDH says the batch is cancelled: batch and learners are cancelled, and nothing is sent again", async () => {
    const learners = await registerLearners(2);
    const batch = await pushedBatch(2);
    await control({ behaviours: { enroll: [{ message: "Batch is cancelled", mode: "refuse-406", times: 1 }] } });
    await addLearners(batch.batchId, learners);
    const state = await settle(batch.batchId, "enrollmentSync");
    const saved = await readBatch(batch.batchId);
    check(state.status === "cancelled" && saved.syncState.batchSync.remoteStatus === "cancelled", `ended as ${state.status}, stage ${saved.syncState.batchSync.remoteStatus}`);
    check(saved.candidates.every((candidate) => candidate.enrollmentStatus === "cancelled"), "a learner is not marked as cancelled");
    // The learners are free again for another batch.
    const next = await pushedBatch(2);
    await addLearners(next.batchId, learners);
    await settle(next.batchId, "enrollmentSync");
    await assertSameAsSidh(next.batchId, 2);
  });

  // Whatever happened above, no learner may be shown as enrolled without SIDH agreeing.
  await scenario("Every batch agrees with SIDH at the end", async () => {
    const remote = new Map((await sidhState()).batches.map((entry) => [String(entry.batchId), new Set(entry.enrolled)]));
    const states = await BatchSyncStateModel.find({}).lean();
    for (const member of await BatchCandidateModel.find({ enrollmentStatus: "synced" }).lean()) {
      const sidhBatchId = states.find((state) => state.batchId === member.batchId)?.sidhBatchId ?? "";
      const learner = await CandidateModel.findOne({ candidateId: member.candidateId }).lean();
      check(remote.get(sidhBatchId)?.has(learner?.sidhCandidateId ?? ""), `${member.candidateId} is shown as enrolled in ${sidhBatchId}, SIDH does not have them`);
    }
  }, { always: true });
});
