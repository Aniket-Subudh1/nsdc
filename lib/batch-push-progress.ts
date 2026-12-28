/**
 * Follows a push to NSDC_SIDH to its real end. SIDH can take minutes to enroll a full batch and a
 * try can be repeated by the server, so the screen must not call a push finished, failed or stuck
 * before the server does.
 */

export type PushKind = "batch" | "enrollment";

export type PushSyncState = {
  lastFailureCode?: string | null;
  lastFailureMessage?: string | null;
  /** SIDH gave no clear answer to an earlier try, so it may already have it. */
  mayBeOnSidh?: boolean;
  nextRunAt?: string | null;
  status: string;
};

export type PushStatus = {
  batchSync: PushSyncState;
  enrollmentSync: PushSyncState;
  sidhBatchId: string | null;
};

/**
 * - `sending`: queued for the first time, or SIDH is working on it right now
 * - `retrying`: a try failed and the server will try again by itself
 * - `done`: SIDH has it
 * - `stopped`: nothing more happens until a person acts
 */
export type PushStage = "done" | "retrying" | "sending" | "stopped";

/** A little longer than the server allows one enrollment job to run, so the end is always seen. */
export const PUSH_FOLLOW_LIMIT_MS = 12 * 60_000;

/** The server was unreachable this many times in a row: stop asking and say so. */
export const MAX_STATUS_FAILURES = 6;

function hasFailure(state: PushSyncState) {
  return Boolean(state.lastFailureCode || state.lastFailureMessage);
}

/** Queued with a time set: the server will send it by itself. Without a time, nothing would ever happen. */
export function isPushWaitingOrRunning(state: PushSyncState) {
  return state.status === "processing" || (state.status === "queued" && Boolean(state.nextRunAt));
}

/** True while SIDH is being asked, or is about to be. Retry, Link, Edit and Remove make no sense then. */
export function isPushInProgress(state: PushSyncState) {
  return isPushWaitingOrRunning(state) && (state.status === "processing" || !hasFailure(state));
}

export function getPushStage(kind: PushKind, status: PushStatus): PushStage {
  const state = kind === "batch" ? status.batchSync : status.enrollmentSync;

  if (state.status === "synced") {
    // Marked as pushed but without a SIDH ID: someone has to link it.
    return kind === "batch" && !status.sidhBatchId ? "stopped" : "done";
  }
  if (isPushInProgress(state)) {
    return "sending";
  }
  return isPushWaitingOrRunning(state) ? "retrying" : "stopped";
}

/** Often at first, because most pushes end within seconds; less often once SIDH is clearly slow. */
export function getPushPollDelayMs(elapsedMs: number) {
  if (elapsedMs < 30_000) {
    return 2_000;
  }
  return elapsedMs < 2 * 60_000 ? 5_000 : 10_000;
}

export function formatPushElapsed(elapsedMs: number) {
  const seconds = Math.max(0, Math.round(elapsedMs / 1000));
  if (seconds < 60) {
    return `${seconds} seconds`;
  }
  const minutes = Math.floor(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export type FollowPushResult<Status extends PushStatus> =
  | { elapsedMs: number; outcome: "done" | "stopped" | "still_running"; status: Status }
  | { elapsedMs: number; error: unknown; outcome: "unreachable" }
  | { elapsedMs: number; outcome: "left" };

/** Asks for the status until the push ends, the page is left, or the limit is reached. */
export async function followPush<Status extends PushStatus>(options: {
  getStatus: () => Promise<Status>;
  /** False stops asking at once, for example when the login has expired. */
  isTemporaryError?: (error: unknown) => boolean;
  /** Called after every answer, also when the stage did not change, so the waiting time can be shown. */
  onProgress?: (stage: PushStage, elapsedMs: number) => void;
  isActive: () => boolean;
  kind: PushKind;
  limitMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}): Promise<FollowPushResult<Status>> {
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const limitMs = options.limitMs ?? PUSH_FOLLOW_LIMIT_MS;
  const startedAt = now();
  let failuresInARow = 0;

  for (;;) {
    await wait(getPushPollDelayMs(now() - startedAt));
    if (!options.isActive()) {
      return { elapsedMs: now() - startedAt, outcome: "left" };
    }

    let status: Status;
    try {
      status = await options.getStatus();
      failuresInARow = 0;
    } catch (error) {
      failuresInARow += 1;
      if (failuresInARow >= MAX_STATUS_FAILURES || options.isTemporaryError?.(error) === false) {
        return { elapsedMs: now() - startedAt, error, outcome: "unreachable" };
      }
      continue;
    }

    if (!options.isActive()) {
      return { elapsedMs: now() - startedAt, outcome: "left" };
    }

    const elapsedMs = now() - startedAt;
    const stage = getPushStage(options.kind, status);
    options.onProgress?.(stage, elapsedMs);

    if (stage === "done" || stage === "stopped") {
      return { elapsedMs, outcome: stage, status };
    }
    if (elapsedMs >= limitMs) {
      return { elapsedMs, outcome: "still_running", status };
    }
  }
}
