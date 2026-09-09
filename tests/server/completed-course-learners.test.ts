import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  batchCandidateDistinct: vi.fn(),
  batchCandidateFind: vi.fn(),
  batchFind: vi.fn(),
  candidateFind: vi.fn(),
  candidateUpdateMany: vi.fn(),
  connectToDatabase: vi.fn(),
  historyDistinct: vi.fn(),
  historyFind: vi.fn(),
  historyInsertMany: vi.fn(),
}));

vi.mock("@/lib/server/mongodb", () => ({
  connectToDatabase: mocks.connectToDatabase,
}));

vi.mock("@/lib/server/models/batch", () => ({
  BatchModel: {
    find: mocks.batchFind,
  },
}));

vi.mock("@/lib/server/models/batch-candidate", () => ({
  BatchCandidateModel: {
    distinct: mocks.batchCandidateDistinct,
    find: mocks.batchCandidateFind,
  },
}));

vi.mock("@/lib/server/models/candidate", () => ({
  CandidateModel: {
    find: mocks.candidateFind,
    updateMany: mocks.candidateUpdateMany,
  },
}));

vi.mock("@/lib/server/models/candidate-training-status-history", () => ({
  CandidateTrainingStatusHistoryModel: {
    distinct: mocks.historyDistinct,
    find: mocks.historyFind,
    insertMany: mocks.historyInsertMany,
  },
}));

import {
  applyCompletedCourseEligibility,
  backfillCompletedTrainingStatus,
} from "@/lib/server/services/completed-course-learners";

function selectQuery<T>(value: T) {
  return { select: vi.fn().mockResolvedValue(value) };
}

describe("completed course eligibility", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.batchFind.mockReturnValue(selectQuery([{ batchId: "bat_done", endDate: new Date("2026-08-01") }]));
    mocks.batchCandidateDistinct.mockResolvedValue(["cand_finished"]);
    mocks.batchCandidateFind.mockReturnValue(
      selectQuery([{ batchId: "bat_done", candidateId: "cand_finished" }]),
    );
    mocks.candidateFind.mockReturnValue(selectQuery([{ candidateId: "cand_finished" }]));
    mocks.candidateUpdateMany.mockResolvedValue({ modifiedCount: 1 });
    mocks.historyDistinct.mockResolvedValue(["cand_history"]);
    mocks.historyFind.mockReturnValue(selectQuery([]));
    mocks.historyInsertMany.mockResolvedValue([]);
  });

  it("hides learners who finished a batch even when profile status is not completed", async () => {
    const filter: Record<string, unknown> = { candidateId: { $nin: ["cand_busy"] } };
    const andConditions: Array<Record<string, unknown>> = [];

    await applyCompletedCourseEligibility(filter, andConditions, "exclude");

    expect(filter.trainingStatus).toEqual({ $ne: "completed" });
    expect(filter.candidateId).toEqual({
      $nin: ["cand_busy", "cand_finished", "cand_history"],
    });
    expect(andConditions).toEqual([]);
  });

  it("lists finished-batch learners in the completed section", async () => {
    const filter: Record<string, unknown> = {};
    const andConditions: Array<Record<string, unknown>> = [];

    await applyCompletedCourseEligibility(filter, andConditions, "only");

    expect(filter.trainingStatus).toBeUndefined();
    expect(andConditions).toEqual([
      {
        $or: [
          { trainingStatus: "completed" },
          { candidateId: { $in: ["cand_finished", "cand_history"] } },
        ],
      },
    ]);
  });

  it("does not query memberships when include is selected", async () => {
    const filter: Record<string, unknown> = {};

    await applyCompletedCourseEligibility(filter, [], "include");

    expect(mocks.batchFind).not.toHaveBeenCalled();
    expect(filter).toEqual({});
  });

  it("backfills profile status and history for finished-batch learners", async () => {
    const result = await backfillCompletedTrainingStatus();

    expect(mocks.candidateUpdateMany).toHaveBeenCalledWith(
      { candidateId: { $in: ["cand_finished"] }, },
      { $set: { trainingStatus: "completed" } },
    );
    expect(mocks.historyInsertMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          batchId: "bat_done",
          candidateId: "cand_finished",
          sourceUploadId: "backfill_completed_training_status",
          trainingStatus: "completed",
        }),
      ],
      { ordered: false },
    );
    expect(result).toMatchObject({
      candidateIds: ["cand_finished"],
      historyInserted: 1,
      scanned: 2,
      updated: 1,
    });
  });
});
