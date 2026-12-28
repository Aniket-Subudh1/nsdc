import { type AssessmentEntry, gradeFromPercentage, listAssessmentEntryProblems, readWholePercentage } from "@/lib/assessment-entry";
import { extractSidhResponseMessage } from "@/lib/assessment-excel";
import { bustDashboardCaches } from "@/lib/server/cache/invalidation";
import { getEnv } from "@/lib/server/env";
import { ApiError, type ApiErrorDetail } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { BatchModel } from "@/lib/server/models/batch";
import { BatchAssessmentSubmissionModel } from "@/lib/server/models/batch-assessment-submission";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CandidateModel } from "@/lib/server/models/candidate";
import { SidhApiTransactionModel } from "@/lib/server/models/sidh-api-transaction";
import { connectToDatabase } from "@/lib/server/mongodb";
import { getErrorOutcome } from "@/lib/server/push-attempts";
import { canManageBatchSync } from "@/lib/server/rbac";
import { writeAuditLog } from "@/lib/server/services/audit";
import { getBatchAttendanceSummary, getBatchStatus, markBatchActive, resolveSidhBatchIdForActor } from "@/lib/server/services/batches";
import type { AuthSession } from "@/lib/server/services/session";
import { createSidhConnector, SidhConnectorError, toApiErrorFromSidh } from "@/lib/server/services/sidh-connector";
import type { TrainingAssessmentSubmissionInput } from "@/lib/server/validation";

const MAX_NAMED_PROBLEMS = 10;

type Lifecycle = "active" | "assessed" | "certified";
type EnrolledLearner = { candidateId: string; fullName: string | null; sidhCandidateId: string | null };
type SubmittedLearner = {
  attendance: number;
  candidateId: string;
  certificateGeneratedAt?: Date | null;
  certificateName: string;
  certified: boolean;
  grade: string;
  result: "Fail" | "Pass";
  score: number;
  sidhCandidateId: string;
  trainingStatus: "completed" | "dropout";
};
type SavedSubmission = { batchId: string; learners: SubmittedLearner[]; requestedAt: Date; submissionId: string };

export type AssessmentSubmissionView = {
  finishedAt: string | null;
  learners: Array<Pick<SubmittedLearner, "attendance" | "candidateId" | "certificateName" | "certified" | "grade" | "result" | "score" | "sidhCandidateId" | "trainingStatus">>;
  message: string | null;
  requestedAt: string;
  status: "accepted" | "refused" | "sending" | "unconfirmed";
};

/** SIDH says the batch has moved on: it accepted an assessment earlier and takes no other. */
export function isBatchAlreadyAssessedReply(message: string) {
  return /on stage\s*-\s*placement/i.test(message);
}

/**
 * True when SIDH may have stored the assessment although it did not say so: no answer, a gateway
 * error, or its own database failing halfway ("Failed to update candidate - connection(...)").
 */
export function isAssessmentOutcomeUnclear(error: Pick<SidhConnectorError, "code" | "operation" | "outcomeUnknown">) {
  return getErrorOutcome(error, "batch.training_assessment_submit") === "unknown";
}

const toEntry = (candidate: TrainingAssessmentSubmissionInput["candidates"][number]): AssessmentEntry => {
  const status = candidate.trainingDetails.trainingStatus.toLowerCase();
  const result = candidate.assessmentDetails.assessmentStatus.toLowerCase();
  return {
    attendance: String(candidate.trainingDetails.attendance),
    certificateName: candidate.certificationDetails.certificationName,
    certified: candidate.certificationDetails.isCertified ? "yes" : "no",
    grade: candidate.assessmentDetails.grade ?? "",
    result: result === "pass" ? "Pass" : result === "fail" ? "Fail" : "",
    score: String(candidate.assessmentDetails.assessmentPercentage),
    trainingStatus: status === "completed" || status === "dropout" ? status : "",
  };
};

const nameOf = (learner: EnrolledLearner) => learner.fullName?.trim() || learner.sidhCandidateId || learner.candidateId;

/**
 * SIDH closes the batch after one accepted submission, so it must hold every enrolled learner, each
 * once, with complete values. Returns what is wrong, naming the learners, or the learners to send.
 */
export function checkAssessmentInput(enrolled: EnrolledLearner[], candidates: TrainingAssessmentSubmissionInput["candidates"]) {
  const problems: ApiErrorDetail[] = [];
  const learners: SubmittedLearner[] = [];
  const bySidhId = new Map(enrolled.filter((learner) => learner.sidhCandidateId).map((learner) => [learner.sidhCandidateId!.toUpperCase(), learner]));
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const sidhCandidateId = candidate.candidateID.trim().toUpperCase();
    const learner = bySidhId.get(sidhCandidateId);
    if (!learner) {
      problems.push({ field: sidhCandidateId, message: `${sidhCandidateId} is not enrolled in this batch on NSDC_SIDH` });
      continue;
    }
    if (seen.has(sidhCandidateId)) {
      problems.push({ field: sidhCandidateId, message: `${nameOf(learner)} is in the list twice` });
      continue;
    }
    seen.add(sidhCandidateId);

    const entry = toEntry(candidate);
    // Say what came in, rather than calling a value nobody understands "missing".
    const wrong = listAssessmentEntryProblems(entry).map((problem) =>
      problem === "training status is missing"
        ? `training status "${candidate.trainingDetails.trainingStatus}" is not Completed or Dropout`
        : problem === "result is missing"
          ? `result "${candidate.assessmentDetails.assessmentStatus}" is not Pass or Fail`
          : problem,
    );
    if (wrong.length > 0) {
      problems.push({ field: sidhCandidateId, message: `${nameOf(learner)}: ${wrong.join(", ")}` });
      continue;
    }
    const score = readWholePercentage(entry.score)!;
    learners.push({
      attendance: readWholePercentage(entry.attendance)!,
      candidateId: learner.candidateId,
      certificateGeneratedAt: null,
      certificateName: entry.certificateName.trim(),
      certified: entry.certified === "yes",
      grade: entry.grade.trim() || gradeFromPercentage(score),
      result: entry.result as "Fail" | "Pass",
      score,
      sidhCandidateId,
      trainingStatus: entry.trainingStatus as "completed" | "dropout",
    });
  }

  for (const learner of enrolled) {
    if (!learner.sidhCandidateId || !seen.has(learner.sidhCandidateId.toUpperCase())) {
      problems.push({ field: learner.sidhCandidateId ?? learner.candidateId, message: `${nameOf(learner)} is missing from the list` });
    }
  }
  return { learners, problems };
}

async function loadEnrolledLearners(batchId: string): Promise<EnrolledLearner[]> {
  const memberships = await BatchCandidateModel.find({
    batchId,
    enrollmentStatus: { $ne: "cancelled" },
    $or: [{ enrollmentStatus: "synced" }, { enrolledAt: { $ne: null } }],
  })
    .select({ candidateId: 1 })
    .lean();
  const candidates = await CandidateModel.find({ candidateId: { $in: memberships.map((membership) => membership.candidateId) } })
    .select({ candidateId: 1, fullName: 1, sidhCandidateId: 1 })
    .lean();
  return candidates.map((candidate) => ({
    candidateId: candidate.candidateId,
    fullName: candidate.fullName ?? null,
    sidhCandidateId: candidate.sidhCandidateId ?? null,
  }));
}

/** Moves the batch's stage forward only. What SIDH has accepted or cancelled is never undone from here. */
export async function raiseBatchLifecycle(batchId: string, stage: Exclude<Lifecycle, "active">, actorUserId: string) {
  const laterStages = stage === "certified" ? ["certified", "cancelled"] : ["assessed", "certified", "cancelled"];
  await BatchSyncStateModel.updateOne(
    { batchId, "batchSync.remoteStatus": { $nin: laterStages } },
    { $set: { "batchSync.remoteStatus": stage, updatedByUserId: actorUserId } },
  );
  if (await BatchSyncStateModel.exists({ batchId, "batchSync.remoteStatus": "cancelled" })) {
    return;
  }
  await BatchModel.updateOne(
    { batchId, status: { $nin: ["completed", "cancelled"] } },
    { $set: { status: "completed", updatedByUserId: actorUserId } },
  );
}

/** Saves that SIDH holds this submission. Safe to run again, for example after a crash in the middle. */
async function recordAcceptedSubmission(submission: Omit<SavedSubmission, "requestedAt">, message: string, actorUserId: string) {
  await BatchAssessmentSubmissionModel.updateOne(
    { submissionId: submission.submissionId },
    { $set: { finishedAt: new Date(), message, status: "accepted" } },
  );
  await raiseBatchLifecycle(submission.batchId, "assessed", actorUserId);

  for (const trainingStatus of ["completed", "dropout"] as const) {
    const candidateIds = submission.learners.filter((learner) => learner.trainingStatus === trainingStatus).map((learner) => learner.candidateId);
    if (candidateIds.length > 0) {
      await CandidateModel.updateMany({ candidateId: { $in: candidateIds } }, { $set: { trainingStatus } });
    }
  }
  await bustDashboardCaches();
}

/**
 * A submission still marked "sending" long after it can be running was cut off, for example by a
 * restart. The request log says whether SIDH answered; if not, it stays open for a person.
 */
async function settleInterruptedSubmission(batchId: string, actorUserId: string) {
  const cutoff = new Date(Date.now() - 2 * getEnv().SIDH_LONG_REQUEST_TIMEOUT_MS);
  const stuck = await BatchAssessmentSubmissionModel.findOne({ batchId, requestedAt: { $lt: cutoff }, status: "sending" }).lean();
  if (!stuck) {
    return;
  }
  const reply = await SidhApiTransactionModel.findOne({ attemptId: stuck.attemptId, operation: "batch.training_assessment_submit" })
    .sort({ createdAt: -1 })
    .lean();
  if (reply?.success) {
    await recordAcceptedSubmission(stuck, extractSidhResponseMessage(reply.responsePayload), actorUserId);
    return;
  }
  await BatchAssessmentSubmissionModel.updateOne(
    { status: "sending", submissionId: stuck.submissionId },
    { $set: { finishedAt: new Date(), message: "The app was interrupted before NSDC_SIDH answered.", status: "unconfirmed" } },
  );
}

const isDuplicateKeyError = (error: unknown) => (error as { code?: number } | null)?.code === 11000;

export async function submitBatchAssessment(actor: AuthSession, batchId: string, input: TrainingAssessmentSubmissionInput, requestId: string) {
  await connectToDatabase();
  if (!canManageBatchSync(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to submit batch assessment data");
  }

  const { batch, sidhBatchId } = await resolveSidhBatchIdForActor(actor, batchId);
  const remoteBatchId = String(sidhBatchId);
  if (input.batchId !== undefined && String(input.batchId) !== remoteBatchId) {
    throw new ApiError(409, "ASSESSMENT_BATCH_MISMATCH", `This page was opened for SIDH batch ${input.batchId}, but the batch is now linked to ${remoteBatchId}. Refresh the page and check the learners.`);
  }

  await settleInterruptedSubmission(batch.batchId, actor.user.id);
  const syncState = await BatchSyncStateModel.findOne({ batchId: batch.batchId }).lean();
  const stage = syncState?.batchSync?.remoteStatus ?? "active";
  if (stage === "cancelled" || batch.status === "cancelled") {
    throw new ApiError(409, "REMOTE_BATCH_CANCELLED", "This batch is cancelled, so no assessment can be sent for it");
  }
  if (stage === "assessed" || stage === "certified") {
    throw new ApiError(409, "ASSESSMENT_ALREADY_ACCEPTED", "NSDC_SIDH has already accepted the assessment of this batch and takes only one, so nothing was sent.");
  }

  const enrolled = await loadEnrolledLearners(batch.batchId);
  if (enrolled.length === 0) {
    throw new ApiError(409, "ASSESSMENT_NO_ENROLLED_LEARNERS", "No learner of this batch is enrolled on NSDC_SIDH yet, so there is nobody to assess.");
  }
  const { learners, problems } = checkAssessmentInput(enrolled, input.candidates);
  if (problems.length > 0) {
    const rest = problems.length - MAX_NAMED_PROBLEMS;
    throw new ApiError(
      400,
      "ASSESSMENT_INCOMPLETE",
      `Nothing was sent. NSDC_SIDH takes one assessment per batch, so all ${enrolled.length} enrolled learners must be complete`,
      rest > 0 ? [...problems.slice(0, MAX_NAMED_PROBLEMS), { message: `and ${rest} more` }] : problems,
    );
  }

  const shared = input.candidates[0]!;
  const attemptId = createPrefixedId("taatt");
  const submission = {
    assessmentAgency: shared.assessmentDetails.assessmentAgency,
    assessmentDate: shared.assessmentDetails.assessmentDataUploadedOn,
    assessorId: shared.assessmentDetails.assessorID,
    assessorName: shared.assessmentDetails.assessorName,
    attemptId,
    batchId: batch.batchId,
    certificationDate: shared.certificationDetails.certificationDate,
    certifyingAgency: shared.certificationDetails.certifyingAgency,
    learners,
    requestedAt: new Date(),
    sidhBatchId: remoteBatchId,
    status: "sending" as const,
    submissionId: createPrefixedId("asub"),
    submittedByUserId: actor.user.id,
  };
  // Read before the new one is saved: if SIDH says it already has an assessment, it is this one.
  const earlierUnclear = await BatchAssessmentSubmissionModel.findOne({ batchId: batch.batchId, status: "unconfirmed" }).sort({ requestedAt: -1 }).lean();
  try {
    await BatchAssessmentSubmissionModel.create(submission);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(409, "ASSESSMENT_IN_PROGRESS", "The assessment of this batch is being sent to NSDC_SIDH right now. Wait for it to finish.");
    }
    throw error;
  }

  const bySidhId = new Map(learners.map((learner) => [learner.sidhCandidateId, learner]));
  let accepted: { message: string; submission: SavedSubmission } = { message: "", submission };
  try {
    const reply = await createSidhConnector().submitTrainingAndAssessment({
      attemptId,
      payload: {
        batchId: remoteBatchId,
        // The checked values, not the ones that came in.
        candidates: input.candidates.map((candidate) => {
          const learner = bySidhId.get(candidate.candidateID.trim().toUpperCase())!;
          return {
            assessmentDetails: {
              ...candidate.assessmentDetails,
              assessmentPercentage: learner.score,
              assessmentStatus: learner.result,
              grade: learner.grade,
            },
            candidateID: learner.sidhCandidateId,
            certificationDetails: { ...candidate.certificationDetails, certificationName: learner.certificateName, isCertified: learner.certified },
            trainingDetails: { attendance: learner.attendance, trainingStatus: learner.trainingStatus },
          };
        }),
      },
      syncJobId: requestId,
    });
    accepted.message = extractSidhResponseMessage(reply.responseBody);
  } catch (error) {
    if (!(error instanceof SidhConnectorError)) {
      // Not an answer from SIDH. Left as "sending", it is settled from the request log.
      throw error;
    }

    if (isBatchAlreadyAssessedReply(error.message)) {
      await finishSubmission(submission.submissionId, "refused", error.message);
      if (!earlierUnclear) {
        await raiseBatchLifecycle(batch.batchId, "assessed", actor.user.id);
        await bustDashboardCaches();
        throw toApiErrorFromSidh(error);
      }
      accepted = { message: "NSDC_SIDH had already accepted the assessment sent before, so that one counts and not this one.", submission: earlierUnclear };
    } else if (isAssessmentOutcomeUnclear(error)) {
      await finishSubmission(submission.submissionId, "unconfirmed", error.message);
      throw new ApiError(
        502,
        "ASSESSMENT_UNCONFIRMED",
        `NSDC_SIDH gave no clear answer, so it may or may not have saved the assessment. (${error.message.slice(0, 160)})`,
      );
    } else {
      await finishSubmission(submission.submissionId, "refused", error.message);
      throw toApiErrorFromSidh(error);
    }
  }

  try {
    await recordAcceptedSubmission(accepted.submission, accepted.message, actor.user.id);
  } catch (error) {
    console.error(`[assessment] SIDH accepted it but saving failed for ${batch.batchId}`, error);
    throw new ApiError(500, "ASSESSMENT_NOT_RECORDED", "NSDC_SIDH accepted the assessment, but saving that here failed. Do not send it again: press Refresh status on the batch in about ten minutes.");
  }

  await writeAuditLog({
    action: "batch.assessment.sidh_accepted",
    actorUserId: actor.user.id,
    entityId: batch.batchId,
    entityType: "batch",
    metadata: { learnerCount: learners.length, sidhBatchId: remoteBatchId, submissionId: accepted.submission.submissionId },
    requestId,
  });
  return { learnerCount: learners.length, message: accepted.message, submittedAt: accepted.submission.requestedAt.toISOString() };
}

function finishSubmission(submissionId: string, status: "refused" | "unconfirmed", message: string) {
  return BatchAssessmentSubmissionModel.updateOne({ submissionId }, { $set: { finishedAt: new Date(), message: message.slice(0, 2000), status } });
}

/** The submission that counts for the screen: the accepted one, else the latest. */
export async function getBatchAssessmentSubmission(batchId: string): Promise<AssessmentSubmissionView | null> {
  const submission =
    (await BatchAssessmentSubmissionModel.findOne({ batchId, status: "accepted" }).sort({ requestedAt: -1 }).lean()) ??
    (await BatchAssessmentSubmissionModel.findOne({ batchId }).sort({ requestedAt: -1 }).lean());
  if (!submission) {
    return null;
  }
  return {
    finishedAt: submission.finishedAt?.toISOString() ?? null,
    learners: submission.learners.map(({ attendance, candidateId, certificateName, certified, grade, result, score, sidhCandidateId, trainingStatus }) => ({
      attendance,
      candidateId,
      certificateName,
      certified,
      grade,
      result,
      score,
      sidhCandidateId,
      trainingStatus,
    })),
    message: submission.message ?? null,
    requestedAt: submission.requestedAt.toISOString(),
    status: submission.status,
  };
}

/** Everything the Assessment screen needs: the enrolled learners, their recorded attendance, and what was sent. */
export async function getBatchAssessmentPage(actor: AuthSession, batchId: string) {
  const summary = await getBatchAttendanceSummary(actor, batchId);
  if (canManageBatchSync(actor.user.roles)) {
    await settleInterruptedSubmission(summary.batchId, actor.user.id);
  }
  const [assessment, syncState] = await Promise.all([
    getBatchAssessmentSubmission(summary.batchId),
    BatchSyncStateModel.findOne({ batchId: summary.batchId }).select({ "batchSync.remoteStatus": 1 }).lean(),
  ]);
  return { ...summary, assessment, sidhStage: syncState?.batchSync?.remoteStatus ?? null };
}

/** Notes a certificate made on SIDH. The batch counts as certified once every certified learner has one. */
export async function recordCertificateGenerated(batchId: string, sidhCandidateId: string, actorUserId: string) {
  const submission = await BatchAssessmentSubmissionModel.findOneAndUpdate(
    { batchId, "learners.sidhCandidateId": sidhCandidateId.trim().toUpperCase(), status: "accepted" },
    { $set: { "learners.$.certificateGeneratedAt": new Date() } },
    { returnDocument: "after" },
  ).lean();
  const certified = submission?.learners.filter((learner) => learner.certified) ?? [];
  if (certified.length > 0 && certified.every((learner) => learner.certificateGeneratedAt)) {
    await raiseBatchLifecycle(batchId, "certified", actorUserId);
  }
}

function sidhBatchIdMatch(sidhBatchId: string) {
  const values: Array<number | string> = /^\d+$/.test(sidhBatchId) ? [sidhBatchId, Number(sidhBatchId)] : [sidhBatchId];
  return { "requestPayload.batchId": { $in: values } };
}

/**
 * Brings the batch's stage up to date with every answer SIDH has given this app. SIDH offers no way
 * to ask for the stage, so this can only move it forward, never back.
 */
export async function refreshBatchSidhLifecycleStatus(actor: AuthSession, batchId: string) {
  await connectToDatabase();
  const { batch, sidhBatchId, syncState } = await resolveSidhBatchIdForActor(actor, batchId);

  // Everyone who may see the batch may press the button; only those who may push change anything.
  if (canManageBatchSync(actor.user.roles)) {
    await settleInterruptedSubmission(batch.batchId, actor.user.id);
    if (syncState.batchSync?.remoteStatus !== "cancelled") {
      await markBatchActive(batch.batchId);
    }
    const accepted =
      (await BatchAssessmentSubmissionModel.exists({ batchId: batch.batchId, status: "accepted" })) ??
      (await SidhApiTransactionModel.exists({ operation: "batch.training_assessment_submit", success: true, ...sidhBatchIdMatch(String(sidhBatchId)) }));
    if (accepted) {
      await raiseBatchLifecycle(batch.batchId, "assessed", actor.user.id);
    }
    await bustDashboardCaches();
  }
  return getBatchStatus(actor, batch.batchId);
}
