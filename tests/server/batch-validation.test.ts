import { describe, expect, it } from "vitest";

import {
  attendanceImportRowSchema,
  createBatchSchema,
  createSchemeSchema,
  updateBatchSchema,
  updateCourseSchema,
  updateSchemeSchema,
} from "@/lib/server/validation";

describe("batch validation", () => {
  it("accepts a batch size of 1", () => {
    expect(
      createBatchSchema.parse({
        batchCode: "B-001",
        batchName: "January Retail Batch",
        batchSize: 1,
        centerId: "tc_001",
        courseId: "course_001",
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        endDate: "2026-02-01",
        assessmentDate: "2026-02-08",
        fee: 500,
      }),
    ).toMatchObject({ batchSize: 1 });
  });

  it("accepts the 500-learner ceiling", () => {
    expect(
      createBatchSchema.parse({
        batchCode: "B-001",
        batchName: "January Retail Batch",
        batchSize: 500,
        centerId: "tc_001",
        courseId: "course_001",
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        endDate: "2026-02-01",
        assessmentDate: "2026-02-08",
        fee: 500,
      }),
    ).toMatchObject({ batchSize: 500 });
  });

  it("accepts batch sizes above 80", () => {
    expect(
      createBatchSchema.parse({
        batchCode: "B-001",
        batchName: "January Retail Batch",
        batchSize: 120,
        centerId: "tc_001",
        courseId: "course_001",
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        endDate: "2026-02-01",
        assessmentDate: "2026-02-08",
        fee: 500,
      }),
    ).toMatchObject({ batchSize: 120 });
  });

  it("rejects batch size over the safety ceiling", () => {
    expect(() =>
      createBatchSchema.parse({
        batchCode: "B-001",
        batchName: "January Retail Batch",
        centerId: "tc_001",
        courseId: "course_001",
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        endDate: "2026-02-01",
        assessmentDate: "2026-02-08",
        candidateIds: Array.from({ length: 1001 }, (_, index) => `cand_${index + 1}`),
        fee: 500,
      }),
    ).toThrow("Batch size must never exceed 1000 candidates");
  });

  it("rejects assessment dates on the batch end date", () => {
    expect(() =>
      createBatchSchema.parse({
        batchCode: "B-002",
        batchName: "Retail Batch",
        centerId: "tc_001",
        courseId: "course_001",
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        endDate: "2026-02-01",
        assessmentDate: "2026-02-01",
        fee: 500,
      }),
    ).toThrow("Assessment date must be at least 1 day after the batch end date");
  });

  it("accepts assessment dates from the next day after the batch end date", () => {
    expect(
      createBatchSchema.parse({
        batchCode: "B-003",
        batchName: "Retail Batch",
        centerId: "tc_001",
        courseId: "course_001",
        schemeId: "scheme_001",
        startDate: "2026-01-01",
        endDate: "2026-02-01",
        assessmentDate: "2026-02-02",
        fee: 500,
      }),
    ).toMatchObject({
      batchCode: "B-003",
      assessmentDate: "2026-02-02",
    });
  });

  it("rejects update assessment dates on the batch end date", () => {
    expect(() =>
      updateBatchSchema.parse({
        endDate: "2026-02-01",
        assessmentDate: "2026-02-01",
      }),
    ).toThrow("Assessment date must be at least 1 day after the batch end date");
  });

  it("rejects inverted start and end dates on update", () => {
    expect(() =>
      updateBatchSchema.parse({
        startDate: "2026-03-02",
        endDate: "2026-03-01",
      }),
    ).toThrow("Batch start date must be before end date");
  });

  const batchWithFee = (fee: number) => ({
    batchCode: "B-004",
    batchName: "Retail Batch",
    centerId: "tc_001",
    courseId: "course_001",
    schemeId: "scheme_001",
    startDate: "2026-01-01",
    endDate: "2026-02-01",
    assessmentDate: "2026-02-15",
    fee,
  });

  it("accepts a zero batch fee, for batches where learners pay nothing", () => {
    expect(createBatchSchema.parse(batchWithFee(0)).fee).toBe(0);
    expect(updateBatchSchema.parse({ fee: 0 }).fee).toBe(0);
  });

  it("rejects a negative batch fee", () => {
    expect(() => createBatchSchema.parse(batchWithFee(-1))).toThrow("Enter the batch fee");
    expect(() => updateBatchSchema.parse({ fee: -1 })).toThrow("Enter the batch fee");
  });
});

describe("course assessment mode", () => {
  it("records the mode the course has on SIDH, and clears it when left blank", () => {
    expect(updateCourseSchema.parse({ assessmentMode: " Third Party " }).assessmentMode).toBe("Third Party");
    // Blank or null means "follow the programme".
    expect(updateCourseSchema.parse({ assessmentMode: "" }).assessmentMode).toBeNull();
    expect(updateCourseSchema.parse({ assessmentMode: null }).assessmentMode).toBeNull();
    // Not sent at all: leave the course as it is.
    expect(updateCourseSchema.parse({ courseName: "Certificate in Bamboo Grower" }).assessmentMode).toBeUndefined();
  });
});

describe("attendance validation", () => {
  it("accepts normalized staged attendance rows", () => {
    expect(
      attendanceImportRowSchema.parse({
        candidateId: "cand_001",
        attendanceDate: "2026-01-10",
        attendanceStatus: "present",
        trainingStatus: "ongoing",
      }),
    ).toMatchObject({
      attendanceStatus: "present",
      candidateId: "cand_001",
    });
  });
});

describe("scheme validation", () => {
  it("accepts blank optional dates on create", () => {
    expect(
      createSchemeSchema.parse({
        code: "Scheme_2",
        name: "Fee Based",
        status: "active",
        syncEnabled: false,
        validFrom: "",
        validTo: "",
      }),
    ).toMatchObject({
      code: "Scheme_2",
      name: "Fee Based",
      validFrom: undefined,
      validTo: undefined,
    });
  });

  it("accepts blank optional dates on update", () => {
    expect(
      updateSchemeSchema.parse({
        code: "Scheme_2_Updated",
        validFrom: "",
        validTo: "",
      }),
    ).toMatchObject({
      code: "Scheme_2_Updated",
      validFrom: undefined,
      validTo: undefined,
    });
  });

  it("rejects mismatched SIDH scheme id and reference id", () => {
    expect(() =>
      createSchemeSchema.parse({
        code: "Scheme_2",
        name: "Fee Based",
        status: "active",
        syncEnabled: true,
        sidhSchemeId: "44644",
        sidhSchemeReferenceId: "Scheme_2",
      }),
    ).toThrow(/must be the same/i);

    expect(() =>
      updateSchemeSchema.parse({
        sidhSchemeId: "44644",
        sidhSchemeReferenceId: "Scheme_2",
      }),
    ).toThrow(/must be the same/i);
  });
});