import { CANDIDATE_PROGRAM_OPTIONS, matchLearnerProgram } from "@/lib/candidate-field-options";
import { bustDashboardAndOptionsCaches } from "@/lib/server/cache/invalidation";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { CandidateModel } from "@/lib/server/models/candidate";
import { LearnerProgramModel } from "@/lib/server/models/learner-program";
import { connectToDatabase } from "@/lib/server/mongodb";
import { canManageCoreMasters } from "@/lib/server/rbac";
import { writeAuditLog } from "@/lib/server/services/audit";
import { type AuthSession } from "@/lib/server/services/session";

export type LearnerProgramRow = {
  /** Null for default programs, which cannot be deleted. */
  learnerProgramId: string | null;
  name: string;
  learnerCount: number;
};

/** Every learner program: the defaults, then the ones added by an admin in the order they were added. */
export async function listLearnerProgramNames(): Promise<string[]> {
  const added = await LearnerProgramModel.find().select({ name: 1 }).sort({ createdAt: 1 }).lean();
  return [...CANDIDATE_PROGRAM_OPTIONS, ...added.map((program) => program.name)];
}

function ensureCanManageLearnerPrograms(actor: AuthSession) {
  if (!canManageCoreMasters(actor.user.roles)) {
    throw new ApiError(403, "FORBIDDEN", "Only an admin can manage learner programs");
  }
}

export async function listLearnerPrograms(actor: AuthSession): Promise<LearnerProgramRow[]> {
  await connectToDatabase();
  ensureCanManageLearnerPrograms(actor);

  const [added, counts] = await Promise.all([
    LearnerProgramModel.find().select({ learnerProgramId: 1, name: 1 }).sort({ createdAt: 1 }).lean(),
    CandidateModel.aggregate<{ _id: string; count: number }>([{ $group: { _id: "$programId", count: { $sum: 1 } } }]),
  ]);
  const countByName = new Map(counts.map((row) => [row._id, row.count]));

  return [
    ...CANDIDATE_PROGRAM_OPTIONS.map((name) => ({ learnerProgramId: null, name })),
    ...added.map(({ learnerProgramId, name }) => ({ learnerProgramId, name })),
  ].map((program) => ({ ...program, learnerCount: countByName.get(program.name) ?? 0 }));
}

export async function createLearnerProgram(actor: AuthSession, name: string, requestId?: string): Promise<LearnerProgramRow> {
  await connectToDatabase();
  ensureCanManageLearnerPrograms(actor);

  const existing = matchLearnerProgram(name, await listLearnerProgramNames());
  if (existing) {
    throw new ApiError(409, "LEARNER_PROGRAM_EXISTS", `${existing} is already in the program list`);
  }

  const learnerProgramId = createPrefixedId("lprg");
  try {
    await LearnerProgramModel.create({
      learnerProgramId,
      name,
      normalizedName: name.toLowerCase(),
      createdByUserId: actor.user.id,
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      throw new ApiError(409, "LEARNER_PROGRAM_EXISTS", `${name} is already in the program list`);
    }
    throw error;
  }

  await writeAuditLog({
    action: "masters.learner_program.created",
    actorUserId: actor.user.id,
    entityId: learnerProgramId,
    entityType: "learner_program",
    metadata: { name },
    requestId,
  });
  await bustDashboardAndOptionsCaches();

  return { learnerProgramId, name, learnerCount: 0 };
}

export async function deleteLearnerProgram(actor: AuthSession, learnerProgramId: string, requestId?: string) {
  await connectToDatabase();
  ensureCanManageLearnerPrograms(actor);

  const program = await LearnerProgramModel.findOne({ learnerProgramId }).lean();
  if (!program) {
    throw new ApiError(404, "LEARNER_PROGRAM_NOT_FOUND", "Program not found");
  }

  // Past enrollments keep the program name too, and reports would lose it.
  const [learner, enrollment] = await Promise.all([
    CandidateModel.exists({ programId: program.name }),
    BatchCandidateModel.exists({ programId: program.name }),
  ]);
  if (learner || enrollment) {
    throw new ApiError(409, "LEARNER_PROGRAM_IN_USE", `${program.name} has learners, so it cannot be deleted`);
  }

  await LearnerProgramModel.deleteOne({ learnerProgramId });
  await writeAuditLog({
    action: "masters.learner_program.deleted",
    actorUserId: actor.user.id,
    entityId: learnerProgramId,
    entityType: "learner_program",
    metadata: { name: program.name },
    requestId,
  });
  await bustDashboardAndOptionsCaches();

  return { learnerProgramId, name: program.name };
}
