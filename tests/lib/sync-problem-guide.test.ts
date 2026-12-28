import { describe, expect, it } from "vitest";

import {
  cleanProblemMessage,
  describeSharedSidhIdsInBatch,
  explainSyncProblem,
  findSharedSidhIds,
} from "@/lib/sync-problem-guide";

const isFallback = (title?: string) => !title || title === "NSDC_SIDH did not accept this" || title.startsWith("NSDC_SIDH replied:");

// Every kind of reply NSDC_SIDH has actually sent back (numbers and IDs changed).
const REAL_SIDH_REPLIES: Array<{ area: "registration" | "batch" | "enrollment" | "assessment" | "certificate"; message: string; title: RegExp }> = [
  { area: "batch", message: "The selected batch start date cannot be more than 30 days in the past", title: /start date is too far in the past/ },
  { area: "registration", message: "User Already Exist - CAN_12345678", title: /already registered on NSDC_SIDH/ },
  { area: "enrollment", message: "The number of candidates (79) is not equal to the batch size (80)", title: /counted 79 learners, but the batch size is 80/ },
  { area: "batch", message: "Batch Creation is not allowed for this TP:TP123456", title: /not allowed to create batches/ },
  { area: "batch", message: "Error in request", title: /could not sign in/ },
  { area: "enrollment", message: "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body></body>\r\n</html>", title: /not responding/ },
  { area: "batch", message: "Unauthorized : csrf", title: /could not sign in/ },
  { area: "batch", message: "Error in finding Scheme with reference id:mongo: no documents in result", title: /does not recognise this batch's scheme/ },
  { area: "enrollment", message: "Batch already has candidates, cannot enroll more", title: /already has learners in this batch and refused to add more/ },
  { area: "registration", message: "Internal Server Error", title: /not responding/ },
  {
    area: "assessment",
    message: "Failed to update candidate - connection(1.2.3.4:27017[-1]) incomplete read of message header: read tcp: use of closed network connection",
    title: /not responding/,
  },
  { area: "assessment", message: "Not able to enroll and update assessment details as batch is on stage - placement", title: /placement stage/ },
  { area: "batch", message: 'Error in creating batch - parsing time "09:00" as "2006-01-02T15:04:05Z07:00": cannot parse "09:00" as "2006"', title: /batch's dates or times/ },
  { area: "certificate", message: "Data not found", title: /no certificate for this learner yet/ },
  { area: "registration", message: 'parsing time "2005-06-10" as "2006-01-02T15:04:05Z07:00": cannot parse "" as "T"', title: /date for this learner/ },
  { area: "certificate", message: "module : trainingPartner , candidate :CAN_1 , qpCode : undefined : There is no candidate data", title: /no certificate/ },
  { area: "batch", message: "Invalid UserName or Password", title: /login saved on the server is wrong/ },
  { area: "batch", message: "Account Locked. Please Click on Forgot Password to unlock", title: /account used by the app is locked/ },
  { area: "assessment", message: "Training Status must be either Completed or Dropout", title: /Completed or Dropped out first/ },
  { area: "batch", message: "Assessment Mode should not be modified while batch creating or updating", title: /does not accept this Assessment mode/ },
  { area: "enrollment", message: "<html><head><title>503 Service Temporarily Unavailable</title></head></html>", title: /not responding/ },
];

describe("explainSyncProblem", () => {
  it.each(REAL_SIDH_REPLIES)("explains '$message'", ({ area, message, title }) => {
    const explanation = explainSyncProblem({ area, code: "SIDH_REQUEST_REJECTED", message });
    expect(explanation?.title).toMatch(title);
    expect(explanation?.fix.length).toBeGreaterThan(20);
  });

  it("explains every code the app records", () => {
    const codes = [
      "ENROLLMENT_DUPLICATE_SIDH_ID",
      "DUPLICATE_SIDH_ID_IN_BATCH",
      "SIDH_DUPLICATE_CANDIDATE",
      "ENROLLMENT_ROSTER_INCOMPLETE",
      "SIDH_BATCH_ALREADY_ENROLLED",
      "SIDH_REMOTE_BATCH_CANCELLED",
      "REMOTE_BATCH_CANCELLED",
      "SIDH_CANDIDATE_IDS_MISSING",
      "SIDH_BATCH_ID_MISSING",
      "BATCH_NOT_SYNCED",
      "CENTER_SIDH_TC_ID_MISSING",
      "CENTER_NOT_VERIFIED",
      "COURSE_SIDH_MAPPING_MISSING",
      "SCHEME_SYNC_METADATA_INCOMPLETE",
      "SIDH_TP_ID_REQUIRED",
      "BATCH_FEE_INVALID",
      "SIDH_CANDIDATE_ID_MISSING",
      "CANDIDATE_NOT_FOUND",
      "SYNC_NOT_REQUIRED",
      "SIDH_LOGIN_REJECTED",
      "SIDH_ACCESS_DENIED",
      "SIDH_CONFIG_MISSING",
      "SIDH_KEY_MISSING",
      "SIDH_AUTH_FAILED",
      "SIDH_PRECONDITION_FAILED",
      "SIDH_SERVER_ERROR",
      "SYNC_PROCESSING_FAILED",
      "SIDH_CONFLICT",
    ];
    for (const code of codes) {
      expect(isFallback(explainSyncProblem({ code, message: "" })?.title), code).toBe(false);
    }
  });

  it("does not call a rule NSDC_SIDH stated an outage, whatever status it came with", () => {
    // NSDC_SIDH sent this with a 500, so it was filed as a server error and shown as "not responding".
    const wrongMode = explainSyncProblem({
      area: "batch",
      code: "SIDH_SERVER_ERROR",
      message: "Assessment Mode should not be modified while batch creating or updating",
    });
    expect(wrongMode?.title).toBe("NSDC_SIDH does not accept this Assessment mode for the course");
    expect(wrongMode?.fix).toContain("set Assessment mode");
    expect(wrongMode?.retriesAutomatically).toBeFalsy();

    // An unfamiliar statement under a "retry" code is quoted, not replaced by a guess.
    for (const code of ["SIDH_SERVER_ERROR", "SIDH_PRECONDITION_FAILED", "SYNC_PROCESSING_FAILED"]) {
      const unknown = explainSyncProblem({ code, message: "Batch size exceeds the centre capacity" });
      expect(unknown?.title, code).toBe("NSDC_SIDH replied: Batch size exceeds the centre capacity");
      expect(unknown?.quotesMessage, code).toBe(true);
    }

    // With nothing specific said, the code still decides.
    expect(explainSyncProblem({ code: "SIDH_SERVER_ERROR", message: "Internal Server Error" })?.title).toMatch(/not responding/);
    expect(explainSyncProblem({ code: "SIDH_PRECONDITION_FAILED", message: "" })?.title).toMatch(/could not sign in/);
  });

  it("gives enrollment-specific advice when the batch has moved to a later stage", () => {
    const message = "Not able to enroll and update assessment details as batch is on stage - placement";
    expect(explainSyncProblem({ area: "enrollment", message })?.fix).toContain("no longer takes new learners");
    expect(explainSyncProblem({ area: "assessment", message })?.fix).toContain("Assessment details can no longer be changed");
  });

  it("tells the batch-size and missing-ID waits apart", () => {
    expect(
      explainSyncProblem({ code: "ENROLLMENT_ROSTER_INCOMPLETE", message: "SIDH requires exactly 80 learners in one enrollment. This batch has 30." })?.title,
    ).toMatch(/exactly as many learners as its size/);
    expect(
      explainSyncProblem({
        code: "ENROLLMENT_ROSTER_INCOMPLETE",
        message: "SIDH enrollment needs 80 learners with a SIDH candidate ID. This batch has 80, and 2 still need a CAN_ ID.",
      })?.title,
    ).toMatch(/not registered on NSDC_SIDH yet/);
  });

  it("quotes unknown portal messages, or returns nothing when asked", () => {
    expect(explainSyncProblem({ code: "SIDH_REQUEST_REJECTED", message: "Something new" })?.title).toBe("NSDC_SIDH replied: Something new");
    expect(explainSyncProblem({ code: "SOME_NEW_CODE" })?.title).toBe("NSDC_SIDH did not accept this");
    expect(explainSyncProblem({ message: "Select a batch first" }, { fallback: false })).toBeNull();
    expect(explainSyncProblem({})).toBeNull();
  });

  it("marks portal outages as retried automatically", () => {
    expect(explainSyncProblem({ code: "SIDH_SERVER_ERROR", message: "Bad Gateway" })?.retriesAutomatically).toBe(true);
    expect(explainSyncProblem({ code: "ENROLLMENT_DUPLICATE_SIDH_ID", message: "x" })?.retriesAutomatically).toBeFalsy();
  });
});

describe("cleanProblemMessage", () => {
  it("reduces HTML error pages to their title", () => {
    expect(cleanProblemMessage("<html><head><title>502 Bad Gateway</title></head></html>")).toBe("502 Bad Gateway");
    expect(cleanProblemMessage("Plain message")).toBe("Plain message");
  });
});

describe("shared NSDC_SIDH IDs", () => {
  const learners = [
    { candidateId: "cand_a", fullName: "Rajarao Sabar", mobileNumber: "8260417646", sidhCandidateId: "CAN_42095131" },
    { candidateId: "cand_b", fullName: "Rajarao Sabar", mobileNumber: "9860179000", sidhCandidateId: " can_42095131 " },
    { candidateId: "cand_c", fullName: "Someone Else", mobileNumber: "9000000000", sidhCandidateId: "CAN_1" },
    { candidateId: "cand_d", fullName: "No Id", mobileNumber: null, sidhCandidateId: null },
  ];

  it("finds learners holding the same ID, ignoring case and spaces", () => {
    const shared = findSharedSidhIds(learners);
    expect(shared).toHaveLength(1);
    expect(shared[0]?.sidhCandidateId).toBe("CAN_42095131");
    expect(shared[0]?.learners.map((learner) => learner.candidateId)).toEqual(["cand_a", "cand_b"]);
  });

  it("names both learners and says what NSDC_SIDH would count", () => {
    const message = describeSharedSidhIdsInBatch(findSharedSidhIds(learners), 80);
    expect(message).toContain("Rajarao Sabar (mobile 8260417646) and Rajarao Sabar (mobile 9860179000) share CAN_42095131");
    expect(message).toContain("count 79 learners instead of 80");
    expect(message).toContain("Remove the extra learner");
  });
});
