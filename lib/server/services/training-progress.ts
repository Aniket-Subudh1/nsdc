import type { CandidateTrainingStatusFilter } from "@/lib/candidate-sync-groups";
import { BatchModel } from "@/lib/server/models/batch";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { CandidateModel } from "@/lib/server/models/candidate";
import { listCompletedCourseCandidateIds } from "@/lib/server/services/completed-course-learners";

/**
 * How far each learner's training is. It comes from their batches, because attendance files (the only
 * other source) are hardly ever uploaded. Every learner falls into exactly one group, and the
 * dashboard numbers and the Learners filter are both built from here, so they always agree.
 */
export type TrainingProgressIds = {
  /** In a finished batch, or recorded as completed. */
  completedIds: string[];
  /** In a batch that has started and not finished. */
  runningIds: string[];
};

export async function loadTrainingProgressIds(now = new Date()): Promise<TrainingProgressIds> {
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);

  const [completedIds, runningBatchIds] = await Promise.all([
    listCompletedCourseCandidateIds(),
    BatchModel.distinct("batchId", { endDate: { $gte: today }, startDate: { $lte: now }, status: { $nin: ["cancelled", "completed"] } }) as Promise<string[]>,
  ]);
  const runningIds = runningBatchIds.length
    ? ((await BatchCandidateModel.distinct("candidateId", { batchId: { $in: runningBatchIds }, enrollmentStatus: { $ne: "cancelled" } })) as string[])
    : [];
  return { completedIds, runningIds };
}

/** The learners of one group. The four groups never overlap and together hold every learner. */
export function buildTrainingProgressCondition(status: CandidateTrainingStatusFilter, { completedIds, runningIds }: TrainingProgressIds): Record<string, unknown> {
  switch (status) {
    case "dropout":
      return { trainingStatus: "dropout" };
    case "completed":
      return { $or: [{ trainingStatus: "completed" }, { candidateId: { $in: completedIds }, trainingStatus: { $ne: "dropout" } }] };
    case "ongoing":
      return {
        candidateId: { $nin: completedIds },
        $or: [{ trainingStatus: "ongoing" }, { candidateId: { $in: runningIds }, trainingStatus: { $nin: ["completed", "dropout"] } }],
      };
    case "not_started":
      return { candidateId: { $nin: [...completedIds, ...runningIds] }, trainingStatus: { $nin: ["completed", "dropout", "ongoing"] } };
  }
}

/** Counts learners per group for a dashboard. */
export async function countTrainingProgress(baseFilter: Record<string, unknown>, ids: TrainingProgressIds) {
  const count = (status: CandidateTrainingStatusFilter) => CandidateModel.countDocuments({ $and: [baseFilter, buildTrainingProgressCondition(status, ids)] });
  const [ongoing, completed, dropout, notStarted] = await Promise.all([count("ongoing"), count("completed"), count("dropout"), count("not_started")]);
  return { completed, dropout, notStarted, ongoing };
}

/** Learners who completed or are in training, per center or per program. */
export async function groupTrainingProgress(baseFilter: Record<string, unknown>, key: unknown, ids: TrainingProgressIds) {
  const group = (status: "completed" | "ongoing") =>
    CandidateModel.aggregate<{ _id: string; count: number }>([
      { $match: { $and: [baseFilter, buildTrainingProgressCondition(status, ids)] } },
      { $group: { _id: key, count: { $sum: 1 } } },
    ]);
  const [completed, ongoing] = await Promise.all([group("completed"), group("ongoing")]);
  return {
    completed: new Map(completed.map((row) => [row._id, row.count])),
    ongoing: new Map(ongoing.map((row) => [row._id, row.count])),
  };
}
