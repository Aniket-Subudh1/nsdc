import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyUpdate, copyOf, matches } from "../helpers/document-double";

type Doc = Record<string, unknown>;
const db = vi.hoisted(() => ({ batch: {} as Record<string, unknown>, state: {} as Record<string, unknown>, submission: vi.fn() }));
const updateIn = (key: "batch" | "state") => async (filter: Doc, update: Doc) => {
  if (matches(db[key], filter)) applyUpdate(db[key], update);
};

vi.mock("@/lib/server/models/batch", () => ({ BatchModel: { updateOne: vi.fn((filter: Doc, update: Doc) => updateIn("batch")(filter, update)) } }));
vi.mock("@/lib/server/models/batch-sync-state", () => ({
  BatchSyncStateModel: {
    exists: vi.fn(async (filter: Doc) => matches(db.state, filter)),
    updateOne: vi.fn((filter: Doc, update: Doc) => updateIn("state")(filter, update)),
  },
}));
vi.mock("@/lib/server/models/batch-assessment-submission", () => ({ BatchAssessmentSubmissionModel: { findOneAndUpdate: db.submission } }));
vi.mock("@/lib/server/services/batches", () => ({ getBatchAttendanceSummary: vi.fn(), getBatchStatus: vi.fn(), resolveSidhBatchIdForActor: vi.fn() }));

import { checkAssessmentInput, isAssessmentOutcomeUnclear, isBatchAlreadyAssessedReply, raiseBatchLifecycle, recordCertificateGenerated } from "@/lib/server/services/batch-assessment";
import { SidhConnectorError } from "@/lib/server/services/sidh-connector";
import { type TrainingAssessmentSubmissionInput, trainingAssessmentSubmissionSchema } from "@/lib/server/validation";

type Candidate = TrainingAssessmentSubmissionInput["candidates"][number];

const enrolled = [
  { candidateId: "cand_1", fullName: "Asha", sidhCandidateId: "CAN_1" },
  { candidateId: "cand_2", fullName: "Binod", sidhCandidateId: "CAN_2" },
];

function candidate(id: string, changes: { assessment?: object; certification?: object; training?: object } = {}): Candidate {
  return {
    assessmentDetails: {
      assessmentAgency: "Self",
      assessmentDataUploadedOn: "2026-12-28",
      assessmentPercentage: 78,
      assessmentStatus: "Pass",
      assessorID: "AR1",
      assessorName: "Assessor",
      ...changes.assessment,
    },
    candidateID: id,
    certificationDetails: { certificationDate: "2026-12-28", certificationName: "Rice Farming", certifyingAgency: "Self", isCertified: true, ...changes.certification },
    trainingDetails: { attendance: 90, trainingStatus: "completed", ...changes.training },
  } as Candidate;
}

const messages = (candidates: Candidate[]) => checkAssessmentInput(enrolled, candidates).problems.map((problem) => problem.message);

describe("assessment list check", () => {
  it("accepts every enrolled learner once, and works out a missing grade", () => {
    const { learners, problems } = checkAssessmentInput(enrolled, [candidate("CAN_1"), candidate("can_2")]);
    expect(problems).toEqual([]);
    expect(learners).toMatchObject([
      { candidateId: "cand_1", certified: true, grade: "B", result: "Pass", score: 78, trainingStatus: "completed" },
      { candidateId: "cand_2", sidhCandidateId: "CAN_2" },
    ]);
  });

  it("names learners who are missing, repeated or not in the batch", () => {
    expect(messages([candidate("CAN_1")])).toEqual(["Binod is missing from the list"]);
    expect(messages([candidate("CAN_1"), candidate("CAN_1"), candidate("CAN_2")])).toEqual(["Asha is in the list twice"]);
    expect(messages([candidate("CAN_1"), candidate("CAN_2"), candidate("CAN_77")])).toEqual(["CAN_77 is not enrolled in this batch on NSDC_SIDH"]);
  });

  it("never turns an unknown status or result into Completed or Pass", () => {
    expect(messages([candidate("CAN_1", { training: { trainingStatus: "ongoing" } }), candidate("CAN_2")])).toEqual(['Asha: training status "ongoing" is not Completed or Dropout']);
    expect(messages([candidate("CAN_1", { assessment: { assessmentStatus: "Pas" } }), candidate("CAN_2")])).toEqual(['Asha: result "Pas" is not Pass or Fail']);
  });

  it("refuses a certified learner who failed and a dropout who passed", () => {
    expect(messages([candidate("CAN_1", { assessment: { assessmentStatus: "Fail" } }), candidate("CAN_2")])).toEqual([
      "Asha: a learner with the result Fail cannot be certified",
    ]);
    expect(messages([candidate("CAN_1", { training: { trainingStatus: "dropout" } }), candidate("CAN_2")])).toEqual(["Asha: a dropout cannot have the result Pass"]);
  });
});

describe("assessment request format", () => {
  it.each(["", null, undefined, "90"])("does not read %j as attendance", (attendance) => {
    const body = { candidates: [candidate("CAN_1", { training: { attendance } })] };
    expect(trainingAssessmentSubmissionSchema.safeParse(body).success).toBe(false);
  });
});

describe("what SIDH's answer means", () => {
  const error = (status: number | null, message: string, code = "SIDH_SERVER_ERROR", operation = "batch.training_assessment_submit") =>
    new SidhConnectorError({ code, message, operation, status });

  it("knows the reply for a batch that already has its assessment", () => {
    expect(isBatchAlreadyAssessedReply("Not able to enroll and update assessment details as batch is on stage - placement")).toBe(true);
    expect(isBatchAlreadyAssessedReply("Training Status must be either Completed or Dropout")).toBe(false);
  });

  it.each([
    [502, "502 Bad Gateway"],
    [null, "SIDH request timed out"],
    [500, "Failed to update candidate - connection(10.0.0.1:1[-1]) incomplete read of message header"],
    [500, "Internal Server Error"],
  ])("treats %s %s as unclear: SIDH may have saved it", (status, message) => {
    expect(isAssessmentOutcomeUnclear(error(status, message))).toBe(true);
  });

  it("treats a clear no, and a failed login, as nothing saved", () => {
    expect(isAssessmentOutcomeUnclear(error(500, "Training Status must be either Completed or Dropout", "SIDH_REQUEST_REJECTED"))).toBe(false);
    expect(isAssessmentOutcomeUnclear(error(400, "Batch does not exist", "SIDH_REQUEST_REJECTED"))).toBe(false);
    expect(isAssessmentOutcomeUnclear(error(502, "502 Bad Gateway", "SIDH_SERVER_ERROR", "auth.login"))).toBe(false);
  });
});

describe("the stage of a batch", () => {
  const stage = () => (copyOf(db.state).batchSync as Doc).remoteStatus;
  beforeEach(() => {
    db.batch = { batchId: "bat_1", status: "ready" };
    db.state = { batchId: "bat_1", batchSync: { remoteStatus: "active" } };
  });

  it("only ever moves forward", async () => {
    await raiseBatchLifecycle("bat_1", "assessed", "usr_1");
    expect([stage(), db.batch.status]).toEqual(["assessed", "completed"]);
    await raiseBatchLifecycle("bat_1", "certified", "usr_1");
    await raiseBatchLifecycle("bat_1", "assessed", "usr_1");
    expect(stage()).toBe("certified");
  });

  it("leaves a cancelled batch cancelled", async () => {
    db.batch.status = "cancelled";
    db.state.batchSync = { remoteStatus: "cancelled" };
    for (const next of ["assessed", "certified"] as const) {
      await raiseBatchLifecycle("bat_1", next, "usr_1");
    }
    expect([stage(), db.batch.status]).toEqual(["cancelled", "cancelled"]);
  });

  it("is certified only when every certified learner has a certificate", async () => {
    const made = new Date();
    const learners = [{ certificateGeneratedAt: made, certified: true }, { certificateGeneratedAt: null, certified: true }, { certificateGeneratedAt: null, certified: false }];
    db.submission.mockReturnValue({ lean: async () => ({ learners }) });
    await recordCertificateGenerated("bat_1", "CAN_1", "usr_1");
    expect(stage()).toBe("active");

    learners[1]!.certificateGeneratedAt = made;
    await recordCertificateGenerated("bat_1", "CAN_2", "usr_1");
    expect(stage()).toBe("certified");
  });
});
