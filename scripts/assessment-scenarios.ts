/**
 * Puts the running website through everything that can happen when an assessment is sent, and checks
 * after each one that the app and "SIDH" agree. Local only; see scripts/lib/local-stack.ts.
 *
 *   SIDH_LEASE_TTL_MS=8000 SIDH_ENROLLMENT_LEASE_TTL_MS=8000 npx tsx scripts/assessment-scenarios.ts [--only=text] [--share=1/2]
 */
import { BatchModel } from "@/lib/server/models/batch";
import { BatchAssessmentSubmissionModel } from "@/lib/server/models/batch-assessment-submission";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";

import { api, assessmentFor, type BatchView, control, createBatch, day, post, sidhState } from "./lib/local-stack";
import { addLearners, assertSameAsSidh, check, onSidh, pushedBatch, refused, registerLearners, runScenarios, scenario, settle, syncStateOf } from "./lib/scenarios";

type Page = {
  assessment: { learners: Array<{ attendance: number; result: string; score: number; sidhCandidateId: string; trainingStatus: string }>; message: string | null; status: string } | null;
  sidhStage: string | null;
};
type Entry = ReturnType<typeof assessmentFor>;

const readPage = (batchId: string) => api<Page>(`/api/v1/batches/${batchId}/attendance-summary`);
const refresh = (batchId: string) => api(`/api/v1/batches/${batchId}/status`, { method: "POST" });
const send = (batchId: string, candidates: Entry[], extra: Record<string, unknown> = {}) => post(`/api/v1/batches/${batchId}/assessment`, { candidates, ...extra });
const assessCalls = async () => (await sidhState()).calls.assess ?? 0;

async function enrolledBatch(size: number) {
  const learners = await registerLearners(size);
  const batch = await pushedBatch(size);
  await addLearners(batch.batchId, learners);
  await settle(batch.batchId, "enrollmentSync");
  return assertSameAsSidh(batch.batchId, size);
}
/** The first learner dropped out and failed, the others passed. */
const mixedEntries = (batch: BatchView) => batch.candidates.map((candidate, index) => assessmentFor(candidate, index, index === 0 ? { attendance: 20, result: "Fail", status: "Dropout" } : {}));

/** What the app shows as sent must be what SIDH holds, learner by learner. */
async function assertAssessed(batch: BatchView) {
  const there = (await onSidh(batch.sidhBatchId))!.assessed;
  const page = await readPage(batch.batchId);
  check(page.assessment?.status === "accepted", `the last submission is ${page.assessment?.status}`);
  const here = Object.fromEntries(page.assessment.learners.map((learner) => [learner.sidhCandidateId, { attendance: learner.attendance, result: learner.result, score: learner.score, status: learner.trainingStatus }]));
  check(Object.keys(there).length === batch.candidates.length, `SIDH holds ${Object.keys(there).length} of ${batch.candidates.length}`);
  for (const [id, value] of Object.entries(there)) {
    check(JSON.stringify(here[id]) === JSON.stringify({ ...value, status: value.status.toLowerCase() }), `${id}: here ${JSON.stringify(here[id])}, on SIDH ${JSON.stringify(value)}`);
  }
  const state = await syncStateOf(batch.batchId);
  check(["assessed", "certified"].includes(state.batchSync!.remoteStatus ?? ""), `stage is ${state.batchSync!.remoteStatus}`);
  check((await BatchModel.findOne({ batchId: batch.batchId }).lean())?.status === "completed", "the batch is not completed here");
  return page;
}

runScenarios(async () => {
  await scenario("A complete assessment: SIDH and the app hold the same values, and learners get their training status", async () => {
    const batch = await enrolledBatch(3);
    await send(batch.batchId, mixedEntries(batch), { batchId: Number(batch.sidhBatchId) });
    await assertAssessed(batch);
    const statuses = await CandidateModel.find({ candidateId: { $in: batch.candidates.map((candidate) => candidate.candidateId) } }).lean();
    const dropped = statuses.filter((candidate) => candidate.trainingStatus === "dropout").map((candidate) => candidate.sidhCandidateId);
    check(dropped.length === 1 && dropped[0] === batch.candidates[0]!.sidhCandidateId, `dropouts: ${dropped.join(", ")}`);
    check(statuses.filter((candidate) => candidate.trainingStatus === "completed").length === 2, "the others are not completed");
  });

  await scenario("A list that is not exactly the enrolled learners is refused, with names, and nothing is sent", async () => {
    const batch = await enrolledBatch(3);
    const stranger = (await registerLearners(1))[0]!;
    const entries = mixedEntries(batch);
    const before = await assessCalls();
    const missing = await refused("ASSESSMENT_INCOMPLETE", () => send(batch.batchId, entries.slice(1)));
    check(missing.includes(`${batch.candidates[0]!.candidateName} is missing`), missing);
    const strange = await refused("ASSESSMENT_INCOMPLETE", () => send(batch.batchId, [...entries, assessmentFor({ sidhCandidateId: stranger.sidhCandidateId! })]));
    check(strange.includes(stranger.sidhCandidateId!), strange);
    await refused("ASSESSMENT_INCOMPLETE", () => send(batch.batchId, [...entries, entries[1]!]));
    const bad = await refused("ASSESSMENT_INCOMPLETE", () => send(batch.batchId, [{ ...entries[0]!, trainingDetails: { attendance: 80, trainingStatus: "Ongoing" } }, ...entries.slice(1)]));
    check(bad.includes("Ongoing"), bad);
    await refused("ASSESSMENT_BATCH_MISMATCH", () => send(batch.batchId, entries, { batchId: 1 }));
    const certified = await refused("ASSESSMENT_INCOMPLETE", () => send(batch.batchId, [{ ...entries[0]!, certificationDetails: entries[1]!.certificationDetails }, ...entries.slice(1)]));
    check(certified.includes("cannot be certified"), certified);
    check((await assessCalls()) === before, "SIDH was asked");
    check((await readPage(batch.batchId)).assessment === null, "a submission was recorded");
  });

  await scenario("A batch whose learners are not enrolled yet cannot be assessed", async () => {
    const learners = await registerLearners(1);
    const batch = await pushedBatch(1);
    const before = await assessCalls();
    await refused("ASSESSMENT_NO_ENROLLED_LEARNERS", () => send(batch.batchId, [assessmentFor({ sidhCandidateId: learners[0]!.sidhCandidateId! })]));
    const unpushed = await createBatch(1);
    await api(`/api/v1/batches/${unpushed.batchId}/assessment`, { body: JSON.stringify({ candidates: [assessmentFor({ sidhCandidateId: learners[0]!.sidhCandidateId! })] }), method: "POST" }).then(
      () => check(false, "a batch without a SIDH number was accepted"),
      () => undefined,
    );
    check((await assessCalls()) === before, "SIDH was asked");
  });

  await scenario("Five quick clicks on Send make one submission", async () => {
    const batch = await enrolledBatch(2);
    const before = await assessCalls();
    await control({ behaviours: { assess: [{ delayMs: 1_500, mode: "ok", times: 1 }] } });
    const answers = await Promise.allSettled(Array.from({ length: 5 }, () => send(batch.batchId, mixedEntries(batch))));
    check(answers.filter((answer) => answer.status === "fulfilled").length === 1, `${answers.filter((answer) => answer.status === "fulfilled").length} were accepted`);
    check((await assessCalls()) === before + 1, `SIDH was asked ${(await assessCalls()) - before} times`);
    await refused("ASSESSMENT_ALREADY_ACCEPTED", () => send(batch.batchId, mixedEntries(batch)));
    check((await assessCalls()) === before + 1, "SIDH was asked after it had accepted");
    await assertAssessed(batch);
  });

  await scenario("SIDH saves it but the gateway answers 502: sending again finds out, and the first values count", async () => {
    const batch = await enrolledBatch(2);
    await control({ behaviours: { assess: [{ mode: "done-502", times: 1 }] } });
    await refused("ASSESSMENT_UNCONFIRMED", () => send(batch.batchId, mixedEntries(batch)));
    const page = await readPage(batch.batchId);
    check(page.assessment?.status === "unconfirmed" && page.sidhStage !== "assessed", `shown as ${page.assessment?.status}, stage ${page.sidhStage}`);
    // Other values the second time: SIDH keeps the first ones, so the app must show those.
    await send(batch.batchId, batch.candidates.map((candidate) => assessmentFor(candidate, 9)));
    await assertAssessed(batch);
  });

  await scenario("SIDH did nothing and the gateway answers 502: sending again works, and the new values count", async () => {
    const batch = await enrolledBatch(2);
    await control({ behaviours: { assess: [{ mode: "fail-502", times: 1 }] } });
    await refused("ASSESSMENT_UNCONFIRMED", () => send(batch.batchId, mixedEntries(batch)));
    await send(batch.batchId, batch.candidates.map((candidate) => assessmentFor(candidate, 9)));
    await assertAssessed(batch);
  });

  await scenario("SIDH's database fails halfway: shown as unclear, not as refused or accepted", async () => {
    const batch = await enrolledBatch(2);
    await control({ behaviours: { assess: [{ message: "Failed to update candidate - connection(0x1) pool closed", mode: "error-500", times: 1 }] } });
    await refused("ASSESSMENT_UNCONFIRMED", () => send(batch.batchId, mixedEntries(batch)));
    await refresh(batch.batchId);
    check((await syncStateOf(batch.batchId)).batchSync!.remoteStatus !== "assessed", "Refresh status marked it as assessed");
  });

  await scenario("SIDH answers with a maintenance page and status 200: not counted as accepted", async () => {
    const batch = await enrolledBatch(2);
    await control({ behaviours: { assess: [{ mode: "odd-200", times: 1 }] } });
    await refused("ASSESSMENT_UNCONFIRMED", () => send(batch.batchId, mixedEntries(batch)));
    await refresh(batch.batchId);
    check((await syncStateOf(batch.batchId)).batchSync!.remoteStatus !== "assessed", "Refresh status marked it as assessed");
    await send(batch.batchId, mixedEntries(batch));
    await assertAssessed(batch);
  });

  await scenario("The session has ended: signs in again and sends it once", async () => {
    const batch = await enrolledBatch(2);
    await control({ behaviours: { assess: [{ mode: "csrf-403", times: 1 }] } });
    await send(batch.batchId, mixedEntries(batch));
    await assertAssessed(batch);
  });

  await scenario("The website stops after SIDH's yes but before saving it: Refresh status or opening the page repairs it", async () => {
    for (const repair of [refresh, readPage]) {
      const batch = await enrolledBatch(2);
      await send(batch.batchId, mixedEntries(batch));
      await BatchAssessmentSubmissionModel.updateOne({ batchId: batch.batchId }, { $set: { finishedAt: null, message: null, requestedAt: new Date(Date.now() - 3_600_000), status: "sending" } });
      await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: { "batchSync.remoteStatus": "active" } });
      await BatchModel.updateOne({ batchId: batch.batchId }, { $set: { status: "ready" } });
      await repair(batch.batchId);
      await assertAssessed(batch);
    }
  });

  await scenario("The website stops while SIDH is working: stays open for a person and can be sent again", async () => {
    const batch = await enrolledBatch(2);
    await send(batch.batchId, mixedEntries(batch));
    // No answer in the log, as if the website had stopped before it arrived.
    await BatchAssessmentSubmissionModel.updateOne({ batchId: batch.batchId }, { $set: { attemptId: "taatt_lost", finishedAt: null, requestedAt: new Date(Date.now() - 3_600_000), status: "sending" } });
    await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: { "batchSync.remoteStatus": "active" } });
    check((await readPage(batch.batchId)).assessment?.status === "unconfirmed", "not shown as unconfirmed");
    await send(batch.batchId, batch.candidates.map((candidate) => assessmentFor(candidate, 9)));
    await assertAssessed(batch);
  });

  await scenario("Refresh status repairs a batch shown as active, and never moves one back", async () => {
    const batch = await enrolledBatch(2);
    await send(batch.batchId, mixedEntries(batch));
    // As the two live batches are today: accepted by SIDH, shown as active, and no record of what was sent.
    await BatchAssessmentSubmissionModel.deleteMany({ batchId: batch.batchId });
    await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: { "batchSync.remoteStatus": "active" } });
    await refresh(batch.batchId);
    check((await syncStateOf(batch.batchId)).batchSync!.remoteStatus === "assessed", "not repaired");
    for (const stage of ["certified", "cancelled"]) {
      await BatchSyncStateModel.updateOne({ batchId: batch.batchId }, { $set: { "batchSync.remoteStatus": stage } });
      await refresh(batch.batchId);
      check((await syncStateOf(batch.batchId)).batchSync!.remoteStatus === stage, `${stage} was changed`);
    }
  });

  await scenario("The batch is certified only when every certified learner has a certificate", async () => {
    const batch = await enrolledBatch(3);
    // The first one failed, so only the other two get a certificate.
    await send(batch.batchId, mixedEntries(batch));
    const generate = (index: number) => post(`/api/v1/batches/${batch.batchId}/certificates`, { candidateId: batch.candidates[index]!.sidhCandidateId });
    const stage = async () => (await syncStateOf(batch.batchId)).batchSync!.remoteStatus;
    await generate(1);
    check((await stage()) === "assessed", `after one of two certificates it is ${await stage()}`);
    await generate(2);
    check((await stage()) === "certified", `after both certificates it is ${await stage()}`);
    await refresh(batch.batchId);
    check((await stage()) === "certified", "Refresh status changed it");
  });

  await scenario("Every dashboard training number equals the list it opens", async () => {
    // One learner in each group: finished, dropped out, in a running batch, and in no batch.
    const finished = await enrolledBatch(2);
    await send(finished.batchId, mixedEntries(finished));
    const learners = await registerLearners(2);
    const running = await createBatch(1, { assessmentDate: day(6), endDate: day(5), startDate: day(-1) });
    await addLearners(running.batchId, learners.slice(0, 1));

    // The dashboard may be up to a minute behind on changes that do not concern training.
    const { learnerProgress } = await api<{ learnerProgress: Record<string, number> }>("/api/v1/dashboard/summary");
    const numbers: Record<string, number> = {};
    for (const status of ["not_started", "ongoing", "completed", "dropout"]) {
      numbers[status] = (await api<{ total: number }>(`/api/v1/candidates?completedCourse=include&trainingStatus=${status}`)).total;
    }
    const everyone = await CandidateModel.countDocuments({});
    check(Object.values(numbers).every((count) => count > 0), `an empty group: ${JSON.stringify(numbers)}`);
    check(Object.values(numbers).reduce((sum, count) => sum + count, 0) === everyone, `the lists hold ${JSON.stringify(numbers)} of ${everyone} learners`);
    const shown = { completed: learnerProgress.completed, dropout: learnerProgress.dropout, not_started: learnerProgress.not_started ?? learnerProgress.notStarted, ongoing: learnerProgress.ongoing };
    check(Object.entries(shown).every(([status, count]) => count === numbers[status]), `dashboard ${JSON.stringify(shown)}, lists ${JSON.stringify(numbers)}`);
  });
});
