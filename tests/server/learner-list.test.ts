import { beforeEach, describe, expect, it, vi } from "vitest";

import { collection, emptyCollections } from "../helpers/collection-double";

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/models/candidate", () => ({ CandidateModel: collection("learners") }));
vi.mock("@/lib/server/models/batch", () => ({ BatchModel: collection("batches") }));
vi.mock("@/lib/server/models/batch-candidate", () => ({ BatchCandidateModel: collection("memberships") }));
vi.mock("@/lib/server/models/candidate-training-status-history", () => ({ CandidateTrainingStatusHistoryModel: collection("history") }));

import { listCandidates } from "@/lib/server/services/candidates";
import { candidateListQuerySchema } from "@/lib/server/validation";

const admin = { permissions: [], sessionId: "ses", user: { centerIds: [], id: "usr", name: "Admin", role: "platform_admin", roles: ["platform_admin"], status: "active" } } as never;
const list = async (query: Record<string, unknown>) => (await listCandidates(admin, candidateListQuerySchema.parse(query))).items.map((learner) => [learner.candidateId, learner.courseStage]);

beforeEach(() => {
  emptyCollections();
  collection("batches").docs = [
    { batchId: "over", endDate: new Date("2026-01-02"), status: "completed" },
    { batchId: "running", endDate: new Date("2099-01-02"), status: "active" },
  ];
  collection("memberships").docs = [
    { batchId: "over", candidateId: "finished", enrollmentStatus: "synced" },
    { batchId: "running", candidateId: "training", enrollmentStatus: "synced" },
    { batchId: "running", candidateId: "left", enrollmentStatus: "cancelled" },
  ];
  collection("learners").docs = ["finished", "training", "left", "new", "marked"].map((candidateId) => ({
    candidateId, centerId: "tc_1", fullName: candidateId, registrationMode: "internal_registration", sidhCandidateId: null, trainingStatus: candidateId === "marked" ? "completed" : "Fresher",
  }));
});

describe("the list of all learners", () => {
  it("shows everyone, and says who is in a batch or has finished", async () => {
    expect(await list({ completedCourse: "include" })).toEqual([
      ["finished", "completed"],
      ["training", "in_batch"],
      ["left", "none"],
      ["new", "none"],
      ["marked", "completed"],
    ]);
  });

  it("can still show only those who have not finished, or only those who have", async () => {
    expect((await list({ completedCourse: "exclude" })).map(([id]) => id)).toEqual(["training", "left", "new"]);
    expect((await list({ completedCourse: "only" })).map(([id]) => id)).toEqual(["finished", "marked"]);
  });
});
