import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyUpdate, matches } from "../helpers/document-double";

type Doc = Record<string, unknown>;
const db = vi.hoisted(() => ({ states: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/server/env", () => ({ getEnv: () => ({ SIDH_ENROLLMENT_LEASE_TTL_MS: 600_000, SIDH_LEASE_TTL_MS: 120_000 }) }));
vi.mock("@/lib/server/mongodb", () => ({ connectToDatabase: vi.fn() }));
vi.mock("@/lib/server/models/sync-job", () => ({ SyncJobModel: { countDocuments: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ modifiedCount: 0 })) } }));
vi.mock("@/lib/server/models/batch-sync-state", () => ({
  BatchSyncStateModel: {
    countDocuments: vi.fn(async () => 0),
    updateMany: vi.fn(async (filter: Doc, update: Doc) => {
      const hits = db.states.filter((state) => matches(state, filter));
      hits.forEach((state) => applyUpdate(state, update));
      return { modifiedCount: hits.length };
    }),
  },
}));
vi.mock("@/lib/server/services/batches", () => ({ notifyBatchSyncQueue: vi.fn(), notifyEnrollmentSyncQueue: vi.fn() }));
vi.mock("@/lib/server/services/candidate-sync-worker", () => ({ notifyCandidateSyncQueue: vi.fn() }));

import { listUnsettledCreates, type PushAttempt } from "@/lib/server/push-attempts";
import { runSyncReconciler } from "@/lib/server/queue/reconciler";

const now = new Date("2026-12-28T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

async function reconcile(key: "batchSync" | "enrollmentSync", state: Doc) {
  const document = { batchId: "bat_1", [key]: { attempts: [], lockId: "lock_1", status: "processing", ...state } };
  db.states = [document];
  await runSyncReconciler(now);
  return document[key] as { attempts: PushAttempt[]; lockId: string | null; status: string };
}

describe("letting go of a push that was cut off", () => {
  beforeEach(() => {
    db.states = [];
  });

  it("queues it again only after its time is up", async () => {
    expect(await reconcile("batchSync", { lockedAt: minutesAgo(1) })).toMatchObject({ lockId: "lock_1", status: "processing" });
    expect(await reconcile("batchSync", { lockedAt: minutesAgo(3) })).toMatchObject({ lockId: null, status: "queued" });
    // SIDH may take minutes to enroll a large batch.
    expect(await reconcile("enrollmentSync", { lockedAt: minutesAgo(5) })).toMatchObject({ status: "processing" });
    expect(await reconcile("enrollmentSync", { lockedAt: minutesAgo(11) })).toMatchObject({ status: "queued" });
  });

  it("notes that SIDH may have the batch when an older version left no record of the push", async () => {
    const earlier = { status: "failed" as const, outcome: "refused" as const };
    const released = await reconcile("batchSync", { attempts: [earlier], lockedAt: minutesAgo(3) });
    expect(listUnsettledCreates(released.attempts)).toHaveLength(1);
  });

  it("adds nothing when the push is on record", async () => {
    const released = await reconcile("batchSync", { attempts: [{ requestFingerprint: null, status: "processing" }], lockedAt: null });
    expect(released).toMatchObject({ status: "queued" });
    expect(released.attempts).toHaveLength(1);
    // Nothing had been sent yet, so it may simply be pushed.
    expect(listUnsettledCreates(released.attempts)).toHaveLength(0);
  });
});
