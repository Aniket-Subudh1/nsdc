import { beforeEach, describe, expect, it, vi } from "vitest";

import { matches } from "../helpers/document-double";

const mocks = vi.hoisted(() => ({ batchDistinct: vi.fn(), listCompleted: vi.fn(), memberDistinct: vi.fn() }));

vi.mock("@/lib/server/models/batch", () => ({ BatchModel: { distinct: mocks.batchDistinct } }));
vi.mock("@/lib/server/models/batch-candidate", () => ({ BatchCandidateModel: { distinct: mocks.memberDistinct } }));
vi.mock("@/lib/server/models/candidate", () => ({ CandidateModel: {} }));
vi.mock("@/lib/server/services/completed-course-learners", () => ({ listCompletedCourseCandidateIds: mocks.listCompleted }));

import { buildTrainingProgressCondition, loadTrainingProgressIds } from "@/lib/server/services/training-progress";

const GROUPS = ["not_started", "ongoing", "completed", "dropout"] as const;
const ids = { completedIds: ["finished", "both"], runningIds: ["running", "both"] };
const groupsOf = (candidateId: string, trainingStatus: string | null) => GROUPS.filter((group) => matches({ candidateId, trainingStatus }, buildTrainingProgressCondition(group, ids)));

describe("training progress", () => {
  beforeEach(() => vi.resetAllMocks());

  it("puts every learner in exactly one group, whatever their batch and recorded status", () => {
    for (const candidateId of ["nobody", "running", "finished", "both"]) {
      for (const trainingStatus of [null, "", "not_started", "ongoing", "completed", "dropout"]) {
        expect(groupsOf(candidateId, trainingStatus), `${candidateId} / ${trainingStatus}`).toHaveLength(1);
      }
    }
  });

  it.each([
    ["nobody", null, "not_started"],
    ["running", null, "ongoing"],
    // The dashboard showed 16 completed learners while thousands were in finished batches.
    ["finished", null, "completed"],
    ["finished", "ongoing", "completed"],
    ["both", null, "completed"],
    ["running", "completed", "completed"],
    ["finished", "dropout", "dropout"],
    ["running", "dropout", "dropout"],
  ] as const)("%s with recorded status %s counts as %s", (candidateId, trainingStatus, group) => {
    expect(groupsOf(candidateId, trainingStatus)).toEqual([group]);
  });

  it("looks for running batches by their dates and leaves cancelled learners out", async () => {
    mocks.listCompleted.mockResolvedValue(["finished"]);
    mocks.batchDistinct.mockResolvedValue(["bat_1"]);
    mocks.memberDistinct.mockResolvedValue(["running"]);
    const now = new Date("2026-12-28T10:30:00.000Z");

    await expect(loadTrainingProgressIds(now)).resolves.toEqual({ completedIds: ["finished"], runningIds: ["running"] });
    expect(mocks.batchDistinct).toHaveBeenCalledWith("batchId", expect.objectContaining({ endDate: { $gte: new Date("2026-12-28T00:00:00.000Z") }, startDate: { $lte: now } }));
    expect(mocks.memberDistinct).toHaveBeenCalledWith("candidateId", { batchId: { $in: ["bat_1"] }, enrollmentStatus: { $ne: "cancelled" } });
  });
});
