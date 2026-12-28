import { describe, expect, it } from "vitest";

import { getAttemptOutcome, getErrorOutcome, listUnsettledCreates, listUnsettledEnrollments, type PushAttempt } from "@/lib/server/push-attempts";
import { isEnrollmentConfirmed, readLoggedOutcome, SidhConnectorError } from "@/lib/server/services/sidh-connector";

const attempt = (values: Partial<PushAttempt>): PushAttempt => ({ status: "failed", ...values });

describe("what became of a push", () => {
  it.each<[string, Partial<PushAttempt>, string]>([
    ["cut off after the request was put on record", { requestFingerprint: "abc", status: "processing" }, "unknown"],
    ["cut off before anything was sent", { status: "processing" }, "not_sent"],
    ["recorded outcome wins", { failureCode: "SIDH_TIMEOUT", outcome: "cleared" }, "cleared"],
    // Attempts saved by older versions of the app have no outcome.
    ["old: success", { status: "succeeded" }, "accepted"],
    ["old: gateway error", { failureCode: "SIDH_SERVER_ERROR", responseCode: 502 }, "unknown"],
    ["old: timeout", { failureCode: "SIDH_TIMEOUT" }, "unknown"],
    ["old: SIDH said yes without a number", { failureCode: "SIDH_BATCH_ID_MISSING", responseCode: 200, status: "manual_review" }, "unknown"],
    ["old: refused by SIDH", { failureCode: "SIDH_REQUEST_REJECTED", responseCode: 400, status: "manual_review" }, "refused"],
    ["old: refused by a rule SIDH reports as 500", { failureCode: "SIDH_REQUEST_REJECTED", responseCode: 500, status: "manual_review" }, "refused"],
    ["old: session ended", { failureCode: "SIDH_AUTH_FAILED", responseCode: 401 }, "not_sent"],
    ["old: stopped by our own check", { failureCode: "CENTER_NOT_VERIFIED", status: "manual_review" }, "not_sent"],
  ])("%s", (_label, values, outcome) => {
    expect(getAttemptOutcome(attempt(values))).toBe(outcome);
  });

  it("only counts an error on the request itself", () => {
    const error = (code: string, operation: string | null, extra = {}) => new SidhConnectorError({ code, message: "x", operation, ...extra });
    expect(getErrorOutcome(error("SIDH_SERVER_ERROR", "auth.login", { status: 502 }), "batch.create")).toBe("not_sent");
    expect(getErrorOutcome(error("SIDH_SERVER_ERROR", "batch.create", { status: 500 }), "batch.create")).toBe("unknown");
    expect(getErrorOutcome(error("SIDH_REQUEST_REJECTED", "batch.create", { status: 500 }), "batch.create")).toBe("refused");
    expect(getErrorOutcome(error("SIDH_AUTH_FAILED", "batch.create", { status: 403 }), "batch.create")).toBe("not_sent");
    expect(getErrorOutcome(error("BATCH_SYNC_FAILED", null), "batch.create")).toBe("not_sent");
  });

  it("keeps an open batch creation open, whatever SIDH answers to a later one", () => {
    const open = attempt({ outcome: "unknown" });
    expect(listUnsettledCreates([open, attempt({ outcome: "refused" }), attempt({ outcome: "cleared" })])).toEqual([open]);
  });

  it("closes an open enrollment with SIDH's next clear answer, but not with a try that never arrived", () => {
    const open = attempt({ outcome: "unknown" });
    expect(listUnsettledEnrollments([open, attempt({ outcome: "not_sent" })])).toEqual([open]);
    expect(listUnsettledEnrollments([open, attempt({ outcome: "refused" })])).toEqual([]);
    expect(listUnsettledEnrollments(undefined)).toEqual([]);
  });
});

describe("what the request log says", () => {
  it.each<[string, Parameters<typeof readLoggedOutcome>[0], string]>([
    ["accepted", { responsePayload: { batchId: 4050902 }, responseStatus: 201, success: true }, "accepted"],
    ["refused", { responsePayload: { message: "Batch name is required" }, responseStatus: 400, success: false }, "refused"],
    ["refused by a rule reported as 500", { responsePayload: { message: "Assessment Mode should not be modified while batch creating or updating" }, responseStatus: 500, success: false }, "refused"],
    ["refused inside a 200 reply", { responsePayload: { message: "No", success: false }, responseStatus: 200, success: false }, "refused"],
    // The app signs in and sends it again after these, so the last word is missing.
    ["session ended (403)", { responsePayload: "Unauthorized : csrf", responseStatus: 403, success: false }, "unknown"],
    ["session ended (401)", { responsePayload: {}, responseStatus: 401, success: false }, "unknown"],
    ["session ended (412)", { responsePayload: { message: "expired" }, responseStatus: 412, success: false }, "unknown"],
    ["gateway error", { responsePayload: "<html>502</html>", responseStatus: 502, success: false }, "unknown"],
    ["no answer", { responsePayload: { message: "timed out" }, responseStatus: null, success: false }, "unknown"],
    ["a 200 reply that confirms nothing", { responsePayload: "", responseStatus: 200, success: false }, "unknown"],
  ])("%s", (_label, row, outcome) => {
    expect(readLoggedOutcome(row)).toBe(outcome);
  });

  it("takes only SIDH's own words as a confirmed enrollment", () => {
    expect(isEnrollmentConfirmed("Candidates Enrolled Successfully")).toBe(true);
    expect(isEnrollmentConfirmed({ message: "Candidates Enrolled Successfully" })).toBe(true);
    expect(isEnrollmentConfirmed({ candidateBatchId: "E1" })).toBe(true);
    for (const reply of ["", {}, "OK", "<html>Service is under maintenance</html>", { message: "Request received" }]) {
      expect(isEnrollmentConfirmed(reply), JSON.stringify(reply)).toBe(false);
    }
  });
});
