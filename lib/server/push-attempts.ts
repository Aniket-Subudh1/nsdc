/**
 * What became of each push to NSDC_SIDH.
 *
 * SIDH creates the same batch twice if asked twice, enrolls a batch only once, and deletes nothing.
 * So before anything is sent, removed or deleted, the question is always the same: could SIDH already
 * have it? Every attempt records the answer, and every such decision is made from that record.
 */

/**
 * - `accepted`: SIDH confirmed it
 * - `refused`: SIDH answered with a clear no
 * - `not_sent`: the request never reached SIDH, or SIDH turned it away before looking at it
 * - `unknown`: no usable answer (crash, timeout, gateway error), so SIDH may have done it
 * - `cleared`: it was unknown, and a person checked the portal: SIDH does not have it
 */
export const PUSH_OUTCOMES = ["accepted", "refused", "not_sent", "unknown", "cleared"] as const;
export type PushOutcome = (typeof PUSH_OUTCOMES)[number];

export type PushAttempt = {
  failureCode?: string | null;
  outcome?: PushOutcome | null;
  requestFingerprint?: string | null;
  responseCode?: number | null;
  startedAt?: Date | null;
  status: "failed" | "manual_review" | "processing" | "succeeded";
};

/** SIDH turned the login away, not the request. */
const SESSION_CODES = ["SIDH_AUTH_FAILED", "SIDH_PRECONDITION_FAILED"];
const UNANSWERED_CODES = ["SIDH_BATCH_ID_MISSING", "SIDH_NETWORK_ERROR", "SIDH_SERVER_ERROR", "SIDH_TIMEOUT"];

export function getAttemptOutcome(attempt: PushAttempt): PushOutcome {
  if (attempt.outcome) {
    return attempt.outcome;
  }
  if (attempt.status === "processing") {
    // The fingerprint is saved right before the call, so without one nothing was sent.
    return attempt.requestFingerprint ? "unknown" : "not_sent";
  }
  if (attempt.status === "succeeded") {
    return "accepted";
  }
  // Saved before outcomes were recorded: work it out from the error.
  if (UNANSWERED_CODES.includes(attempt.failureCode ?? "")) {
    return "unknown";
  }
  const answered = typeof attempt.responseCode === "number";
  return answered && !SESSION_CODES.includes(attempt.failureCode ?? "") ? "refused" : "not_sent";
}

/** What a failed call means for the request it was about. `operation` is that request's own SIDH call. */
export function getErrorOutcome(error: { code: string; operation: string | null; outcomeUnknown: boolean }, operation: string): PushOutcome {
  if (error.operation !== operation) {
    return "not_sent";
  }
  if (error.outcomeUnknown) {
    return "unknown";
  }
  return SESSION_CODES.includes(error.code) ? "not_sent" : "refused";
}

/** Attempts that may have created the batch. A later refusal settles nothing: each one is a batch of its own. */
export function listUnsettledCreates<Attempt extends PushAttempt>(attempts: Attempt[] = []) {
  return attempts.filter((attempt) => getAttemptOutcome(attempt) === "unknown");
}

/**
 * Attempts that may have enrolled their list. SIDH enrolls a batch once, so its first clear answer
 * after them settles them all.
 */
export function listUnsettledEnrollments<Attempt extends PushAttempt>(attempts: Attempt[] = []) {
  const unsettled: Attempt[] = [];
  for (const attempt of [...attempts].reverse()) {
    const outcome = getAttemptOutcome(attempt);
    if (outcome === "accepted" || outcome === "refused") {
      break;
    }
    if (outcome === "unknown") {
      unsettled.push(attempt);
    }
  }
  return unsettled;
}
