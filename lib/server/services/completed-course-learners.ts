import {
  applyCompletedCourseListFilter,
  type CompletedCourseListMode,
} from "@/lib/completed-course-list-filter";
import { createPrefixedId } from "@/lib/server/ids";
import { connectToDatabase } from "@/lib/server/mongodb";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchModel } from "@/lib/server/models/batch";
import { CandidateModel } from "@/lib/server/models/candidate";
import { CandidateTrainingStatusHistoryModel } from "@/lib/server/models/candidate-training-status-history";

const LIVE_TRAINING_STATUSES = ["completed", "ongoing", "dropout"] as const;

function mergeCandidateIdNin(filter: Record<string, unknown>, extraIds: string[]) {
  if (extraIds.length === 0) {
    return;
  }

  const current = filter.candidateId;
  const existing =
    current && typeof current === "object" && current !== null && "$nin" in current && Array.isArray(current.$nin)
      ? current.$nin.map((value) => String(value))
      : [];
  filter.candidateId = { $nin: [...new Set([...existing, ...extraIds])] };
}

/** Everyone who completed a course, or only those among the given learners. */
export async function listCompletedCourseCandidateIds(among?: string[]) {
  await connectToDatabase();

  const currentUtcDay = new Date();
  currentUtcDay.setUTCHours(0, 0, 0, 0);

  const finishedBatches = (await BatchModel.find({
    status: { $ne: "cancelled" },
    $or: [{ status: "completed" }, { endDate: { $lt: currentUtcDay } }],
  }).select({ batchId: 1 })) as Array<{ batchId: string }>;
  const finishedBatchIds = finishedBatches.map((batch) => batch.batchId);
  const amongThese = among ? { candidateId: { $in: among } } : {};

  const [membershipIds, historyIds] = await Promise.all([
    finishedBatchIds.length > 0
      ? (BatchCandidateModel.distinct("candidateId", {
          ...amongThese,
          batchId: { $in: finishedBatchIds },
          enrollmentStatus: { $ne: "cancelled" },
        }) as Promise<string[]>)
      : Promise.resolve<string[]>([]),
    CandidateTrainingStatusHistoryModel.distinct("candidateId", {
      ...amongThese,
      trainingStatus: "completed",
    }) as Promise<string[]>,
  ]);

  return [...new Set([...membershipIds, ...historyIds].map(String).filter(Boolean))];
}

export async function applyCompletedCourseEligibility(
  filter: Record<string, unknown>,
  andConditions: Array<Record<string, unknown>>,
  mode: CompletedCourseListMode = "exclude",
) {
  if (mode === "include") {
    return;
  }

  const completedIds = await listCompletedCourseCandidateIds();

  if (mode === "only") {
    const matchers: Array<Record<string, unknown>> = [{ trainingStatus: "completed" }];
    if (completedIds.length > 0) {
      matchers.push({ candidateId: { $in: completedIds } });
    }
    andConditions.push({ $or: matchers });
    return;
  }

  applyCompletedCourseListFilter(filter, "exclude");
  mergeCandidateIdNin(filter, completedIds);
}

export async function backfillCompletedTrainingStatus(extraCandidateIds: string[] = []) {
  await connectToDatabase();

  const completedIds = [...new Set([...(await listCompletedCourseCandidateIds()), ...extraCandidateIds.filter(Boolean)])];
  if (completedIds.length === 0) {
    return { candidateIds: [] as string[], historyInserted: 0, scanned: 0, updated: 0 };
  }

  const pending = (await CandidateModel.find({
    candidateId: { $in: completedIds },
    trainingStatus: { $nin: [...LIVE_TRAINING_STATUSES] },
  }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  const candidateIds = pending.map((candidate) => candidate.candidateId);

  if (candidateIds.length > 0) {
    await CandidateModel.updateMany(
      { candidateId: { $in: candidateIds } },
      { $set: { trainingStatus: "completed" } },
    );
  }

  const historyInserted = candidateIds.length > 0 ? await insertMissingCompletedHistory(candidateIds) : 0;

  return {
    candidateIds,
    historyInserted,
    scanned: completedIds.length,
    updated: candidateIds.length,
  };
}

async function insertMissingCompletedHistory(candidateIds: string[]) {
  const currentUtcDay = new Date();
  currentUtcDay.setUTCHours(0, 0, 0, 0);

  const finishedBatches = (await BatchModel.find({
    status: { $ne: "cancelled" },
    $or: [{ status: "completed" }, { endDate: { $lt: currentUtcDay } }],
  }).select({ batchId: 1, endDate: 1 })) as Array<{ batchId: string; endDate: Date }>;
  const batchById = new Map(finishedBatches.map((batch) => [batch.batchId, batch]));

  if (batchById.size === 0) {
    return 0;
  }

  const memberships = (await BatchCandidateModel.find({
    candidateId: { $in: candidateIds },
    batchId: { $in: [...batchById.keys()] },
    enrollmentStatus: { $ne: "cancelled" },
  }).select({ batchId: 1, candidateId: 1 })) as Array<{ batchId: string; candidateId: string }>;

  const latestBatchByCandidate = new Map<string, { batchId: string; endDate: Date }>();
  for (const membership of memberships) {
    const batch = batchById.get(membership.batchId);
    if (!batch) {
      continue;
    }
    const existing = latestBatchByCandidate.get(membership.candidateId);
    if (!existing || existing.endDate < batch.endDate) {
      latestBatchByCandidate.set(membership.candidateId, { batchId: batch.batchId, endDate: batch.endDate });
    }
  }

  const existingHistory = (await CandidateTrainingStatusHistoryModel.find({
    candidateId: { $in: candidateIds },
    trainingStatus: "completed",
  }).select({ candidateId: 1 })) as Array<{ candidateId: string }>;
  const hasCompletedHistory = new Set(existingHistory.map((entry) => entry.candidateId));

  const historyDocuments = [...latestBatchByCandidate.entries()]
    .filter(([candidateId]) => !hasCompletedHistory.has(candidateId))
    .map(([candidateId, batch]) => ({
      batchId: batch.batchId,
      candidateId,
      candidateTrainingStatusHistoryId: createPrefixedId("ctsh"),
      createdByUserId: null,
      effectiveDate: batch.endDate,
      sourceUploadId: "backfill_completed_training_status",
      trainingStatus: "completed" as const,
    }));

  if (historyDocuments.length === 0) {
    return 0;
  }

  await CandidateTrainingStatusHistoryModel.insertMany(historyDocuments, { ordered: false });
  return historyDocuments.length;
}
