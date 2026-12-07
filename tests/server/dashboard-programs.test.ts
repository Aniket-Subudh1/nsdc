import { describe, expect, it } from "vitest";

import { CANDIDATE_PROGRAM_OPTIONS } from "@/lib/candidate-field-options";
import { buildProgramLearnerBreakdown } from "@/lib/server/services/dashboard";

describe("buildProgramLearnerBreakdown", () => {
  it("always includes the reference programs and keeps Farmer counts", () => {
    const programs = buildProgramLearnerBreakdown([
      { _id: "Farmer", completedLearners: 12, learnerCount: 40, ongoingLearners: 3, syncedLearners: 28 },
      { _id: "NSQF School", completedLearners: 0, learnerCount: 8, ongoingLearners: 1, syncedLearners: 5 },
    ]);

    expect(programs.map((program) => program.programName)).toEqual([...CANDIDATE_PROGRAM_OPTIONS]);
    expect(programs.find((program) => program.programId === "Farmer")).toMatchObject({
      completedLearners: 12,
      learnerCount: 40,
      ongoingLearners: 3,
      syncedLearners: 28,
    });
    expect(programs.find((program) => program.programId === "SFS - Skill for Success")?.syncedLearners).toBe(0);
    expect(programs.find((program) => program.programId === "SFS - Skill for Success")?.learnerCount).toBe(0);
  });

  it("counts Farmer and Farmer - Upskilling learners separately", () => {
    const programs = buildProgramLearnerBreakdown([
      { _id: "Farmer", learnerCount: 40 },
      { _id: "Farmer - Upskilling", learnerCount: 15 },
    ]);

    expect(programs.find((program) => program.programId === "Farmer")?.learnerCount).toBe(40);
    expect(programs.find((program) => program.programId === "Farmer - Upskilling")?.learnerCount).toBe(15);
  });

  it("includes programs added by an admin", () => {
    const programs = buildProgramLearnerBreakdown([{ _id: "Women SHG", learnerCount: 7 }], ["Farmer", "Women SHG"]);

    expect(programs.map((program) => [program.programName, program.learnerCount])).toEqual([
      ["Farmer", 0],
      ["Women SHG", 7],
    ]);
  });

  it("omits unassigned, candidate_registration, and unknown program values", () => {
    const programs = buildProgramLearnerBreakdown([
      { _id: "", completedLearners: 0, learnerCount: 5, ongoingLearners: 0 },
      { _id: "candidate_registration", completedLearners: 1, learnerCount: 9, ongoingLearners: 2, syncedLearners: 4 },
      { _id: "Custom Scheme", completedLearners: 1, learnerCount: 2, ongoingLearners: 0 },
      { _id: "Farmer", completedLearners: 0, learnerCount: 2, ongoingLearners: 0, syncedLearners: 2 },
    ]);

    expect(programs).toHaveLength(CANDIDATE_PROGRAM_OPTIONS.length);
    expect(programs.some((program) => program.programName === "Unassigned")).toBe(false);
    expect(programs.some((program) => program.programId === "candidate_registration")).toBe(false);
    expect(programs.some((program) => program.programId === "Custom Scheme")).toBe(false);
    expect(programs.find((program) => program.programId === "Farmer")?.learnerCount).toBe(2);
  });
});
