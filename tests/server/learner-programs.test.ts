import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  batchCandidateExists: vi.fn(),
  bustCaches: vi.fn(),
  candidateAggregate: vi.fn(),
  candidateExists: vi.fn(),
  programCreate: vi.fn(),
  programDeleteOne: vi.fn(),
  programFind: vi.fn(),
  programFindOne: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/cache/invalidation", () => ({ bustDashboardAndOptionsCaches: mocks.bustCaches }));
vi.mock("@/lib/server/services/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/server/models/batch-candidate", () => ({ BatchCandidateModel: { exists: mocks.batchCandidateExists } }));
vi.mock("@/lib/server/models/candidate", () => ({
  CandidateModel: { aggregate: mocks.candidateAggregate, exists: mocks.candidateExists },
}));
vi.mock("@/lib/server/models/learner-program", () => ({
  LearnerProgramModel: {
    create: mocks.programCreate,
    deleteOne: mocks.programDeleteOne,
    find: mocks.programFind,
    findOne: mocks.programFindOne,
  },
}));

import { CANDIDATE_PROGRAM_OPTIONS, toCandidateProgram } from "@/lib/candidate-field-options";
import {
  createLearnerProgram,
  deleteLearnerProgram,
  listLearnerProgramNames,
  listLearnerPrograms,
} from "@/lib/server/services/learner-programs";
import { createLearnerProgramSchema } from "@/lib/server/validation";

function createActor(role: string) {
  return { permissions: [], sessionId: "ses_001", user: { centerIds: ["tc_001"], id: "usr_001", role, roles: [role] } } as never;
}

const admin = createActor("platform_admin");
const added = { learnerProgramId: "lprg_001", name: "Women SHG" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.programFind.mockReturnValue({
    select: () => ({ sort: () => ({ lean: async () => [added] }) }),
  });
  mocks.programFindOne.mockReturnValue({ lean: async () => added });
  mocks.candidateAggregate.mockResolvedValue([{ _id: "Farmer", count: 40 }]);
});

describe("learner programs", () => {
  it("lists the defaults first, then added programs, with learner counts", async () => {
    expect(await listLearnerProgramNames()).toEqual([...CANDIDATE_PROGRAM_OPTIONS, "Women SHG"]);

    const rows = await listLearnerPrograms(admin);
    expect(rows.find((row) => row.name === "Farmer")).toEqual({ learnerProgramId: null, name: "Farmer", learnerCount: 40 });
    expect(rows.at(-1)).toEqual({ ...added, learnerCount: 0 });
  });

  it("adds a program and refreshes cached lists", async () => {
    await createLearnerProgram(admin, "Fisheries");

    expect(mocks.programCreate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Fisheries", normalizedName: "fisheries", createdByUserId: "usr_001" }),
    );
    expect(mocks.bustCaches).toHaveBeenCalledTimes(1);
  });

  it.each(["farmer - upskilling", "WOMEN SHG"])("rejects %s because it already exists", async (name) => {
    await expect(createLearnerProgram(admin, name)).rejects.toMatchObject({ errorCode: "LEARNER_PROGRAM_EXISTS" });
    expect(mocks.programCreate).not.toHaveBeenCalled();
  });

  it("deletes an unused program but keeps one with learners or past enrollments", async () => {
    await deleteLearnerProgram(admin, "lprg_001");
    expect(mocks.programDeleteOne).toHaveBeenCalledTimes(1);

    mocks.batchCandidateExists.mockResolvedValue({ _id: "x" });
    await expect(deleteLearnerProgram(admin, "lprg_001")).rejects.toMatchObject({ errorCode: "LEARNER_PROGRAM_IN_USE" });
    expect(mocks.programDeleteOne).toHaveBeenCalledTimes(1);
  });

  it("is for platform admins only", async () => {
    const partner = createActor("training_partner_admin");

    await expect(listLearnerPrograms(partner)).rejects.toMatchObject({ status: 403 });
    await expect(createLearnerProgram(partner, "Fisheries")).rejects.toMatchObject({ status: 403 });
    await expect(deleteLearnerProgram(partner, "lprg_001")).rejects.toMatchObject({ status: 403 });
  });

  it("cleans up names and rejects ones that would break Excel lists or reports", () => {
    expect(createLearnerProgramSchema.parse({ name: "  R&D   (Phase 2) " }).name).toBe("R&D (Phase 2)");
    for (const name of ["", "A", "Farmer, Dairy", 'The "Best"', "=SUM(A1)", "prg_001", "Other", "x".repeat(61)]) {
      expect(createLearnerProgramSchema.safeParse({ name }).success, name).toBe(false);
    }
  });

  it("treats added programs, but not Master Data IDs, as a learner's program", () => {
    expect(toCandidateProgram("Women SHG")).toBe("Women SHG");
    expect(toCandidateProgram("prg_001")).toBeNull();
    expect(toCandidateProgram("candidate_registration")).toBeNull();
  });
});
