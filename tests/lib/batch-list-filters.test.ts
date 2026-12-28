import { describe, expect, it } from "vitest";

import {
  type BatchListFilterable,
  batchNeedsAttention,
  countActiveBatchListFilters,
  describeEnrollmentProgress,
  EMPTY_BATCH_LIST_FILTERS,
  getClosedToLearnersReason,
  hasUpcomingAssessment,
  isTrulySynced,
  matchesBatchListFilters,
  parseBatchListFilters,
} from "@/lib/batch-list-filters";

function makeBatch(overrides: Partial<BatchListFilterable> = {}): BatchListFilterable {
  return {
    assessmentDate: null,
    batchCode: "BATCH-001",
    batchName: "Modern Rice Farming B1",
    courseName: "Certificate in Modern Rice Farming",
    enrollmentCounts: { synced: 80 },
    sidhBatchId: "4049000",
    status: "active",
    syncState: {
      batchSync: { status: "synced" },
      enrollmentSync: { status: "synced" },
    },
    ...overrides,
  };
}

// The batch behind the dashboard's 80 "Needs review": created on SIDH, but SIDH rejected the
// learner enrollment (79 sent for a batch of 80), so all 80 learners were marked for review.
const rejectedEnrollmentBatch = makeBatch({
  enrollmentCounts: { manual_review: 80 },
  sidhBatchId: "4049550",
  status: "completed",
  syncState: {
    batchSync: { status: "synced" },
    enrollmentSync: { status: "manual_review" },
  },
});

describe("batchNeedsAttention", () => {
  it("flags a synced batch whose learner enrollment SIDH rejected", () => {
    expect(isTrulySynced(rejectedEnrollmentBatch)).toBe(true);
    expect(batchNeedsAttention(rejectedEnrollmentBatch)).toBe(true);
  });

  it("flags batches whose own push failed or needs review", () => {
    expect(batchNeedsAttention(makeBatch({ sidhBatchId: null, syncState: { batchSync: { status: "failed" }, enrollmentSync: { status: "not_synced" } } }))).toBe(true);
    // Marked synced without a SIDH batch ID counts as needing review.
    expect(batchNeedsAttention(makeBatch({ sidhBatchId: null }))).toBe(true);
  });

  it("flags an enrollment push that stopped before any learner was marked", () => {
    const batch = makeBatch({
      enrollmentCounts: { queued: 80 },
      syncState: { batchSync: { status: "synced" }, enrollmentSync: { status: "manual_review" } },
    });
    expect(batchNeedsAttention(batch)).toBe(true);
  });

  it("does not flag a batch once every learner is enrolled, even if an old push failed", () => {
    const batch = makeBatch({ syncState: { batchSync: { status: "synced" }, enrollmentSync: { status: "failed" } } });
    expect(batchNeedsAttention(batch)).toBe(false);
  });

  it("does not flag a batch that is fully enrolled", () => {
    expect(batchNeedsAttention(makeBatch())).toBe(false);
  });
});

describe("matchesBatchListFilters", () => {
  it("finds the batches behind a dashboard enrollment count", () => {
    const filters = { ...EMPTY_BATCH_LIST_FILTERS, enrollmentStatus: "manual_review" as const };
    expect(matchesBatchListFilters(rejectedEnrollmentBatch, filters)).toBe(true);
    expect(matchesBatchListFilters(makeBatch(), filters)).toBe(false);
  });

  it("lists rejected enrollments under Needs attention", () => {
    const filters = { ...EMPTY_BATCH_LIST_FILTERS, sync: "attention" as const };
    expect(matchesBatchListFilters(rejectedEnrollmentBatch, filters)).toBe(true);
    expect(matchesBatchListFilters(makeBatch(), filters)).toBe(false);
  });

  it("filters by batch status", () => {
    const filters = { ...EMPTY_BATCH_LIST_FILTERS, status: "active" };
    expect(matchesBatchListFilters(makeBatch(), filters)).toBe(true);
    expect(matchesBatchListFilters(rejectedEnrollmentBatch, filters)).toBe(false);
  });

  it("searches name, code, course and SIDH batch ID", () => {
    expect(matchesBatchListFilters(rejectedEnrollmentBatch, { ...EMPTY_BATCH_LIST_FILTERS, search: "4049550" })).toBe(true);
    expect(matchesBatchListFilters(makeBatch(), { ...EMPTY_BATCH_LIST_FILTERS, search: "rice" })).toBe(true);
    expect(matchesBatchListFilters(makeBatch(), { ...EMPTY_BATCH_LIST_FILTERS, search: "batch-001" })).toBe(true);
    expect(matchesBatchListFilters(makeBatch(), { ...EMPTY_BATCH_LIST_FILTERS, search: "mushroom" })).toBe(false);
  });
});

describe("hasUpcomingAssessment", () => {
  const now = new Date("2026-12-20T06:00:00.000Z");

  it("matches ready or running batches assessed within 30 days, like the dashboard", () => {
    expect(hasUpcomingAssessment({ assessmentDate: "2027-01-10", status: "active" }, now)).toBe(true);
    expect(hasUpcomingAssessment({ assessmentDate: "2026-12-25", status: "ready" }, now)).toBe(true);
  });

  it("leaves out past, far-off, finished and undated assessments", () => {
    expect(hasUpcomingAssessment({ assessmentDate: "2026-12-01", status: "active" }, now)).toBe(false);
    expect(hasUpcomingAssessment({ assessmentDate: "2027-02-20", status: "active" }, now)).toBe(false);
    expect(hasUpcomingAssessment({ assessmentDate: "2027-01-10", status: "completed" }, now)).toBe(false);
    expect(hasUpcomingAssessment({ assessmentDate: null, status: "active" }, now)).toBe(false);
  });
});

describe("parseBatchListFilters", () => {
  it("reads the filters dashboard links use", () => {
    expect(parseBatchListFilters(new URLSearchParams("enrollment=manual_review"))).toMatchObject({ enrollmentStatus: "manual_review" });
    expect(parseBatchListFilters(new URLSearchParams("status=active"))).toMatchObject({ status: "active" });
    expect(parseBatchListFilters(new URLSearchParams("assessment=upcoming"))).toMatchObject({ upcomingAssessment: true });
    expect(parseBatchListFilters(new URLSearchParams("sync=attention"))).toMatchObject({ sync: "attention" });
  });

  it("ignores values it does not recognise", () => {
    const filters = parseBatchListFilters(new URLSearchParams("enrollment=bogus&status=nope&sync=x&assessment=later"));
    expect(filters).toEqual(EMPTY_BATCH_LIST_FILTERS);
    expect(countActiveBatchListFilters(filters)).toBe(0);
  });
});

describe("describeEnrollmentProgress", () => {
  it("says how many learners need review", () => {
    expect(describeEnrollmentProgress(rejectedEnrollmentBatch)).toEqual({ label: "80 need review", tone: "rose" });
  });

  it("says nothing when every learner is enrolled", () => {
    expect(describeEnrollmentProgress(makeBatch())).toBeNull();
  });

  it("reports learners still waiting or not yet enrolled", () => {
    expect(describeEnrollmentProgress(makeBatch({ enrollmentCounts: { queued: 5, synced: 75 } }))).toEqual({ label: "5 waiting to enroll", tone: "sky" });
    expect(describeEnrollmentProgress(makeBatch({ enrollmentCounts: { not_enrolled: 30 } }))).toEqual({ label: "30 not enrolled yet", tone: "slate" });
  });
});

describe("batches closed to new learners", () => {
  const open = {
    batchSize: 80,
    candidateCount: 40,
    enrollmentCounts: { not_enrolled: 40 },
    status: "ready",
    syncState: { batchSync: { status: "synced" }, enrollmentSync: { nextRunAt: null, status: "not_synced" } },
  };

  it("stays open while there are seats and SIDH has nobody yet", () => {
    expect(getClosedToLearnersReason(open)).toBeNull();
    // Waiting for the batch itself to exist on SIDH: nothing is being sent.
    expect(
      getClosedToLearnersReason({ ...open, syncState: { ...open.syncState, enrollmentSync: { nextRunAt: null, status: "queued" } } }),
    ).toBeNull();
  });

  it.each([
    ["enrolled on SIDH", { enrollmentCounts: { manual_review: 1, synced: 79 } }],
    ["full", { candidateCount: 80 }],
    ["cancelled", { status: "cancelled" }],
    ["cancelled", { syncState: { ...open.syncState, batchSync: { remoteStatus: "cancelled", status: "synced" } } }],
    ["being sent to SIDH", { syncState: { ...open.syncState, enrollmentSync: { nextRunAt: null, status: "processing" } } }],
    ["being sent to SIDH", { syncState: { ...open.syncState, enrollmentSync: { nextRunAt: "2026-12-28T10:00:00.000Z", status: "queued" } } }],
  ])("is closed: %s", (label, change) => {
    expect(getClosedToLearnersReason({ ...open, ...change })?.label).toBe(label);
  });
});
