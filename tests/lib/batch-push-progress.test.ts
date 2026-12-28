import { describe, expect, it, vi } from "vitest";

import {
  followPush,
  formatPushElapsed,
  getPushStage,
  isPushInProgress,
  isPushWaitingOrRunning,
  MAX_STATUS_FAILURES,
  PUSH_FOLLOW_LIMIT_MS,
  type PushStatus,
} from "@/lib/batch-push-progress";

function status(enrollment: Partial<PushStatus["enrollmentSync"]>, batch: Partial<PushStatus["batchSync"]> = {}, sidhBatchId: string | null = "4049550"): PushStatus {
  return {
    batchSync: { status: "synced", ...batch },
    enrollmentSync: { nextRunAt: "2026-12-28T10:00:00.000Z", status: "queued", ...enrollment },
    sidhBatchId,
  };
}

/** A clock that only moves when the follower waits. */
function fakeClock() {
  let time = 0;
  return { now: () => time, wait: async (ms: number) => void (time += ms) };
}

describe("push stage", () => {
  it("counts a push as running while it is queued or being sent", () => {
    expect(isPushInProgress({ status: "processing" })).toBe(true);
    expect(isPushInProgress({ nextRunAt: "2026-12-28T10:00:00.000Z", status: "queued" })).toBe(true);
  });

  it("does not call a push running that has no time to run at, or its buttons would stay hidden for ever", () => {
    const stuck = { nextRunAt: null, status: "queued" };
    expect(isPushInProgress(stuck)).toBe(false);
    expect(isPushWaitingOrRunning(stuck)).toBe(false);
    expect(getPushStage("enrollment", status(stuck))).toBe("stopped");
  });

  it("does not count a push waiting between two tries as running, so a person may act", () => {
    const waiting = { lastFailureCode: "SIDH_UNAVAILABLE", lastFailureMessage: "502", nextRunAt: "2026-12-28T10:00:00.000Z", status: "queued" };
    expect(isPushInProgress(waiting)).toBe(false);
    expect(getPushStage("enrollment", status(waiting))).toBe("retrying");
  });

  it("is done only when SIDH has it", () => {
    expect(getPushStage("enrollment", status({ status: "synced" }))).toBe("done");
    expect(getPushStage("batch", status({}, { status: "synced" }))).toBe("done");
    expect(getPushStage("batch", status({}, { status: "synced" }, null))).toBe("stopped");
  });

  it.each(["failed", "manual_review", "cancelled", "not_synced"])("stops at %s", (value) => {
    expect(getPushStage("enrollment", status({ status: value }))).toBe("stopped");
  });
});

describe("following a push", () => {
  it("keeps following a slow enrollment past 30 seconds and reports its real end", async () => {
    const clock = fakeClock();
    const result = await followPush({
      ...clock,
      getStatus: async () => status({ status: clock.now() < 4 * 60_000 ? "processing" : "synced" }),
      isActive: () => true,
      kind: "enrollment",
    });
    expect(result.outcome).toBe("done");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(4 * 60_000);
  });

  it("follows the server's own retry instead of calling the first failure the end", async () => {
    const clock = fakeClock();
    const answers = [
      status({ status: "processing" }),
      status({ lastFailureMessage: "502 Bad Gateway", status: "queued" }),
      status({ lastFailureMessage: "502 Bad Gateway", status: "processing" }),
      status({ status: "synced" }),
    ];
    const stages: string[] = [];
    const result = await followPush({
      ...clock,
      getStatus: async () => answers.shift()!,
      isActive: () => true,
      kind: "enrollment",
      onProgress: (stage) => stages.push(stage),
    });
    expect(stages).toEqual(["sending", "retrying", "sending", "done"]);
    expect(result.outcome).toBe("done");
  });

  it("does not give up because one status request failed", async () => {
    const clock = fakeClock();
    const getStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue(status({ status: "synced" }));
    const result = await followPush({ ...clock, getStatus, isActive: () => true, kind: "enrollment" });
    expect(result.outcome).toBe("done");
    expect(getStatus).toHaveBeenCalledTimes(3);
  });

  it("stops asking when the site stays unreachable, and at once when the login expired", async () => {
    const getStatus = vi.fn().mockRejectedValue(new Error("down"));
    const down = await followPush({ ...fakeClock(), getStatus, isActive: () => true, kind: "batch" });
    expect(down.outcome).toBe("unreachable");
    expect(getStatus).toHaveBeenCalledTimes(MAX_STATUS_FAILURES);

    getStatus.mockClear();
    const expired = await followPush({ ...fakeClock(), getStatus, isActive: () => true, isTemporaryError: () => false, kind: "batch" });
    expect(expired.outcome).toBe("unreachable");
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it("says it is still running at the limit, never that it failed", async () => {
    const result = await followPush({
      ...fakeClock(),
      getStatus: async () => status({ status: "processing" }),
      isActive: () => true,
      kind: "enrollment",
    });
    expect(result.outcome).toBe("still_running");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(PUSH_FOLLOW_LIMIT_MS);
    expect(result.elapsedMs).toBeLessThan(PUSH_FOLLOW_LIMIT_MS + 60_000);
  });

  it("stops when the page is left", async () => {
    const getStatus = vi.fn();
    const result = await followPush({ ...fakeClock(), getStatus, isActive: () => false, kind: "enrollment" });
    expect(result.outcome).toBe("left");
    expect(getStatus).not.toHaveBeenCalled();
  });
});

it("writes the waiting time in words", () => {
  expect(formatPushElapsed(42_000)).toBe("42 seconds");
  expect(formatPushElapsed(61_000)).toBe("1 minute");
  expect(formatPushElapsed(190_000)).toBe("3 minutes");
});
