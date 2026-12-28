import { getEnv } from "@/lib/server/env";
import { createPrefixedId } from "@/lib/server/ids";
import { connectToDatabase } from "@/lib/server/mongodb";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { SyncJobModel } from "@/lib/server/models/sync-job";
import { notifyBatchSyncQueue, notifyEnrollmentSyncQueue } from "@/lib/server/services/batches";
import { notifyCandidateSyncQueue } from "@/lib/server/services/candidate-sync-worker";

export type ReconcileResult = {
  backstopNotified: {
    batch: number;
    candidate: number;
    enrollment: number;
  };
  leasesReleased: {
    batch: number;
    candidate: number;
    enrollment: number;
  };
};

const BACKSTOP_LIMIT = 500;

async function releaseExpiredCandidateLeases(now: Date) {
  const leaseCutoff = new Date(now.getTime() - getEnv().SIDH_LEASE_TTL_MS);
  const result = await SyncJobModel.updateMany(
    {
      entityType: "candidate",
      lockedAt: { $lte: leaseCutoff },
      status: "processing",
    },
    {
      $set: {
        lockId: null,
        lockedAt: null,
        nextRunAt: now,
        status: "queued",
      },
    },
  );

  if (result.modifiedCount > 0) {
    await notifyCandidateSyncQueue();
  }

  return result.modifiedCount;
}

async function releaseExpiredBatchLeases(now: Date, key: "batchSync" | "enrollmentSync") {
  const env = getEnv();
  const leaseMs = key === "enrollmentSync" ? env.SIDH_ENROLLMENT_LEASE_TTL_MS : env.SIDH_LEASE_TTL_MS;
  const leaseCutoff = new Date(now.getTime() - leaseMs);
  const expired = {
    $or: [{ [`${key}.lockedAt`]: { $lte: leaseCutoff } }, { [`${key}.lockedAt`]: null }],
    [`${key}.status`]: "processing",
  };

  if (key === "batchSync") {
    // Every push goes on record when it starts. One without a record was started by an older version of
    // the app, which kept none, so SIDH may have the batch. Say so, or it would be created a second time.
    await BatchSyncStateModel.updateMany(
      { ...expired, $expr: { $ne: [{ $last: "$batchSync.attempts.status" }, "processing"] } },
      {
        $push: {
          "batchSync.attempts": {
            attemptId: createPrefixedId("batatt"),
            operation: "batch_sync",
            requestFingerprint: "not recorded",
            startedAt: leaseCutoff,
            status: "processing",
          },
        },
      },
    );
  }

  const result = await BatchSyncStateModel.updateMany(expired, {
    $set: {
      [`${key}.lockId`]: null,
      [`${key}.lockedAt`]: null,
      [`${key}.nextRunAt`]: now,
      [`${key}.status`]: "queued",
    },
  });

  if (result.modifiedCount > 0) {
    if (key === "batchSync") {
      await notifyBatchSyncQueue();
    } else {
      await notifyEnrollmentSyncQueue();
    }
  }

  return result.modifiedCount;
}

async function notifyCandidateBackstop(now: Date) {
  const readyCount = await SyncJobModel.countDocuments({
    entityType: "candidate",
    nextRunAt: { $lte: now },
    status: "queued",
  });

  if (readyCount > 0) {
    await notifyCandidateSyncQueue();
  }

  return Math.min(readyCount, BACKSTOP_LIMIT);
}

async function notifyBatchBackstop(now: Date, key: "batchSync" | "enrollmentSync") {
  const readyCount = await BatchSyncStateModel.countDocuments({
    [`${key}.nextRunAt`]: { $lte: now },
    [`${key}.status`]: "queued",
  });

  if (readyCount > 0) {
    if (key === "batchSync") {
      await notifyBatchSyncQueue();
    } else {
      await notifyEnrollmentSyncQueue();
    }
  }

  return Math.min(readyCount, BACKSTOP_LIMIT);
}

/**
 * Periodic reconciler that keeps Mongo as the source of truth:
 * 1. Release expired processing leases back to queued. The worker that picks the job up next first
 *    looks for what SIDH answered before the crash, and saves it with every normal check.
 * 2. Notify queue drivers about any ready queued work (covers Redis flush / missed notifies)
 */
export async function runSyncReconciler(now = new Date()): Promise<ReconcileResult> {
  await connectToDatabase();

  const [candidateLeases, batchLeases, enrollmentLeases] = await Promise.all([
    releaseExpiredCandidateLeases(now),
    releaseExpiredBatchLeases(now, "batchSync"),
    releaseExpiredBatchLeases(now, "enrollmentSync"),
  ]);

  const [candidateBackstop, batchBackstop, enrollmentBackstop] = await Promise.all([
    notifyCandidateBackstop(now),
    notifyBatchBackstop(now, "batchSync"),
    notifyBatchBackstop(now, "enrollmentSync"),
  ]);

  return {
    backstopNotified: {
      batch: batchBackstop,
      candidate: candidateBackstop,
      enrollment: enrollmentBackstop,
    },
    leasesReleased: {
      batch: batchLeases,
      candidate: candidateLeases,
      enrollment: enrollmentLeases,
    },
  };
}

export function startSyncReconciler(options: { intervalMs?: number } = {}) {
  const intervalMs = Math.max(15_000, options.intervalMs ?? 60_000);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;

  const tick = async () => {
    if (stopped) {
      return;
    }

    try {
      const result = await runSyncReconciler();
      const activity =
        result.leasesReleased.candidate +
        result.leasesReleased.batch +
        result.leasesReleased.enrollment;

      if (activity > 0) {
        console.log(JSON.stringify({ reconciler: result, at: new Date().toISOString() }));
      }
    } catch (error) {
      console.error("[reconciler] tick failed", error);
    } finally {
      if (!stopped) {
        timer = setTimeout(() => {
          inFlight = tick();
        }, intervalMs);
        timer.unref?.();
      }
    }
  };

  inFlight = tick();

  return {
    async close() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
      }
      await inFlight;
    },
  };
}
