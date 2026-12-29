/**
 * Plain-language explanations for every problem the NSDC_SIDH sync can record: what went wrong
 * and what to do about it. Shown next to the original message wherever a failure appears.
 *
 * The message patterns come from replies the NSDC_SIDH portal has actually sent; the codes are
 * the ones this app records. Add a rule here when a new kind of failure shows up.
 */

export type ProblemArea = "registration" | "batch" | "enrollment" | "assessment" | "certificate";

export type ProblemExplanation = {
  /** One line: what went wrong. */
  title: string;
  /** What the user should do about it. */
  fix: string;
  /** True when the app retries on its own, so waiting may be enough. */
  retriesAutomatically?: boolean;
  /** True when the title already quotes the original message, so it need not be repeated as details. */
  quotesMessage?: boolean;
};

type ProblemInput = {
  area?: ProblemArea;
  code?: string | null;
  message?: string | null;
};

type Rule = {
  match: (input: { area?: ProblemArea; code: string; message: string }) => RegExpMatchArray | boolean | null;
  explain: (match: RegExpMatchArray | null, input: ProblemInput) => ProblemExplanation;
};

const SIDH_DOWN: ProblemExplanation = {
  title: "SIDH is not answering",
  fix: "The problem is at SIDH, not in your data. It is tried again by itself. If it still does not work, try again later.",
  retriesAutomatically: true,
};

const SIDH_SIGN_IN: ProblemExplanation = {
  title: "Could not log in to SIDH",
  fix: "This usually goes away and is tried again by itself. If not, ask your developer to check the SIDH login.",
  retriesAutomatically: true,
};

const SHARED_SIDH_ID: ProblemExplanation = {
  title: "Two learners have the same SIDH ID",
  fix: "For SIDH one ID is one person, so only one of them can be in the batch. Press Remove on one of them, add another learner, then press Send learners to SIDH. If they really are two different people, ask the SIDH helpdesk to give the second person a new ID.",
};

const OUTAGE_PATTERN =
  /Bad Gateway|Service Temporarily Unavailable|Gateway Time-?out|Internal Server Error|closed network connection|timed? ?out|ECONNRESET|ECONNREFUSED|fetch failed|socket hang up/i;
const SIGN_IN_PATTERN = /csrf|Error in request/i;

/**
 * True when NSDC_SIDH said something of its own, such as a rule the data broke. NSDC_SIDH often
 * sends those with a "server error" or "retry" status, so the status alone must not be read as
 * "the portal is down": the message is the real reason and has to be shown.
 */
function saysSomethingSpecific(message: string) {
  return Boolean(message) && !/<html/i.test(message) && !OUTAGE_PATTERN.test(message) && !SIGN_IN_PATTERN.test(message);
}

/** Matches a code only when the message adds nothing; a specific message is explained on its own. */
function byCodeWithoutDetail(codes: string[], explain: Rule["explain"]): Rule {
  return { match: ({ code, message }) => codes.includes(code) && !saysSomethingSpecific(message), explain };
}

function byMessage(pattern: RegExp, explain: Rule["explain"]): Rule {
  return { match: ({ message }) => message.match(pattern), explain };
}

function byCode(codes: string[], explain: Rule["explain"]): Rule {
  return { match: ({ code }) => codes.includes(code), explain };
}

// Most specific first: what NSDC_SIDH said beats the generic code it was filed under.
const RULES: Rule[] = [
  // ---- Duplicates ---------------------------------------------------------------------------
  byCode(["ENROLLMENT_DUPLICATE_SIDH_ID", "DUPLICATE_SIDH_ID_IN_BATCH"], () => SHARED_SIDH_ID),
  byCode(["SIDH_DUPLICATE_CANDIDATE"], () => ({
    title: "SIDH says this learner already has an ID, and it belongs to another learner here",
    fix: "If it is the same person added twice, delete this one and use the other. If they are different people, correct the name, date of birth and mobile number as on the ID proof, then press Send to SIDH again.",
  })),

  // ---- Enrollment ---------------------------------------------------------------------------
  byMessage(/number of candidates \((\d+)\) is not equal to the batch size \((\d+)\)/i, (m) => ({
    title: `SIDH counted ${m?.[1] ?? "a different number of"} learners, but the batch needs ${m?.[2] ?? "different"}`,
    fix: "Look for two learners with the same SIDH ID in this batch and remove one of them. Then add learners until the batch is full, and press Send learners to SIDH.",
  })),
  {
    match: ({ code, message }) => code === "SIDH_BATCH_ALREADY_ENROLLED" || message.match(/already has candidates, cannot enroll more/i),
    explain: () => ({
      title: "SIDH already has the learners of this batch and takes no more",
      fix: "The learners marked Please check were not added on SIDH. Compare them with the list of this batch on the SIDH website. If a learner is not in that list, remove the learner here and use another batch. If a learner is in that list, ask your developer to correct it here.",
    }),
  },
  byCode(["ENROLLMENT_ROSTER_INCOMPLETE"], (_m, input) =>
    /CAN_ ID/i.test(input.message ?? "")
      ? {
          title: "Some learners of this batch are not on SIDH yet",
          fix: "Every learner needs a SIDH ID (CAN_…). Open the Learners page and press Send to SIDH for them, or use other learners. Then press Send learners to SIDH.",
        }
      : {
          title: "The batch does not have the right number of learners",
          fix: "Add or remove learners until the batch is exactly full, then press Send learners to SIDH.",
        },
  ),
  byCode(["SIDH_REMOTE_BATCH_CANCELLED", "REMOTE_BATCH_CANCELLED"], () => ({
    title: "This batch was cancelled on SIDH",
    fix: "Make a new batch and add the learners there.",
  })),
  byCode(["SIDH_CANDIDATE_IDS_MISSING"], () => ({
    title: "No learner of this batch has a SIDH ID",
    fix: "Open the Learners page and press Send to SIDH for them. Then press Send learners to SIDH here.",
  })),

  // ---- Batch push ---------------------------------------------------------------------------
  byMessage(/Assessment Mode should not be modified/i, () => ({
    title: "SIDH does not accept what is chosen under Who does the assessment",
    fix: "It must be the same as on the course at SIDH. Press Edit on the batch, choose what is shown under the box, save, and press Send to SIDH again. If the course was changed on SIDH, first change it in Courses & Setup.",
  })),
  byMessage(/start date cannot be more than (\d+) days in the past/i, (m) => ({
    title: "The start date of the batch is too old",
    fix: `SIDH takes only batches that started in the last ${m?.[1] ?? "a few"} days. Correct the start date and send again. If the batch is already on SIDH, press Enter SIDH ID.`,
  })),
  byMessage(/Batch Creation is not allowed for this TP/i, () => ({
    title: "Your training partner ID is not allowed to make batches on SIDH",
    fix: "Ask NSDC to allow it. Until then, make the batch on the SIDH website and press Enter SIDH ID here.",
  })),
  byMessage(/finding Scheme with reference id/i, () => ({
    title: "SIDH does not know the scheme of this batch",
    fix: "Open Courses & Setup, then Schemes. Correct the scheme reference ID so it is the same as on SIDH, then send the batch again.",
  })),
  byCode(["SIDH_BATCH_CREATE_UNCONFIRMED"], () => ({
    title: "It is not clear if this batch is on SIDH",
    fix: "SIDH gave no clear answer. Look for the batch on the SIDH website. If it is there, press Enter SIDH ID and type its number. If it is not there, press Send again.",
  })),
  byCode(["ENROLLMENT_PUSH_IN_PROGRESS"], () => ({
    title: "The learners of this batch are being sent to SIDH now",
    fix: "Please wait a few minutes, then try again.",
  })),
  byCode(["ENROLLMENT_UNCONFIRMED", "SIDH_ENROLLMENT_UNCONFIRMED"], () => ({
    title: "It is not clear if these learners are on SIDH",
    fix: "SIDH gave no clear answer. Open the batch and press Send learners to SIDH again. Nobody is added twice. Until then the learners of the batch cannot be changed.",
  })),
  byCode(["SIDH_BATCH_ID_IN_USE"], (_m, input) => ({
    title: "Another batch already has this SIDH batch ID",
    fix: `${input.message ?? ""} Two batches cannot have the same SIDH batch ID.`.trim(),
    quotesMessage: true,
  })),
  byCode(["BATCH_SYNC_IN_PROGRESS"], () => ({
    title: "This batch is being sent to SIDH now",
    fix: "Please wait a little, then try again.",
  })),
  byCode(["SIDH_BATCH_ID_MISSING", "SIDH_BATCH_ID_REQUIRED", "BATCH_NOT_SYNCED"], () => ({
    title: "This batch is not on SIDH yet",
    fix: "First press Send to SIDH. If the batch is already on SIDH, press Enter SIDH ID.",
  })),
  byCode(["CENTER_SIDH_TC_ID_MISSING", "CENTER_NOT_VERIFIED", "CENTER_REQUIRED_FOR_SYNC", "CENTER_INACTIVE", "CENTER_PROGRAM_MISMATCH"], () => ({
    title: "The training center is not ready for SIDH",
    fix: "Open Training Centers. The center must be open, marked as checked, have its center ID on SIDH, and teach the program of this batch. Then send again.",
  })),
  byCode(["COURSE_SIDH_MAPPING_MISSING", "COURSE_NOT_SYNC_ELIGIBLE", "COURSE_VALIDITY_INVALID", "COURSE_SCHEME_MISMATCH"], () => ({
    title: "The course is not ready for SIDH",
    fix: "Open Courses & Setup, then Courses. The course needs its course ID on SIDH, the right scheme, and dates that include the batch. Then send again.",
  })),
  byCode(["SCHEME_SYNC_METADATA_INCOMPLETE", "SCHEME_INACTIVE", "SCHEME_VALIDITY_INVALID"], () => ({
    title: "The scheme is not ready for SIDH",
    fix: "Open Courses & Setup, then Schemes. The scheme must be in use and have its SIDH IDs and dates. Then send again.",
  })),
  byCode(["SIDH_TP_ID_REQUIRED"], () => ({
    title: "The training partner ID is missing",
    fix: "Press Edit on the batch and choose the training partner ID, then send again.",
  })),
  byCode(["BATCH_FEE_INVALID"], () => ({
    title: "The batch fee is not correct",
    fix: "Press Edit on the batch and type the fee (0 if learners pay nothing), then send again.",
  })),

  // ---- Learner registration -----------------------------------------------------------------
  byMessage(/User Already Exist/i, () => ({
    title: "This person is already on SIDH",
    fix: "Open the Learners page, press Already on SIDH and type the CAN_ ID shown in the message.",
  })),
  byCode(["SIDH_CANDIDATE_ID_MISSING"], () => ({
    title: "SIDH gave no ID for this learner",
    fix: "Send the learner again. If it happens again, look for the learner on the SIDH website. If the learner is there, press Already on SIDH here and type the CAN_ ID.",
  })),
  byCode(["CANDIDATE_NOT_FOUND"], () => ({
    title: "This learner was deleted",
    fix: "You do not need to do anything.",
  })),
  byCode(["SYNC_NOT_REQUIRED"], () => ({
    title: "This learner was already on SIDH",
    fix: "You do not need to do anything. The learner can be added to a batch.",
  })),

  // ---- Assessment and certificates ----------------------------------------------------------
  byMessage(/batch is on stage\s*-\s*(\w+)/i, (m, input) => ({
    title: `SIDH has already finished this batch (stage: ${m?.[1] ?? "next"})`,
    fix:
      input.area === "enrollment"
        ? "SIDH takes no more learners for this batch. Make a new batch for them, or ask the SIDH helpdesk to open it again."
        : "SIDH already has the results, and they cannot be changed. If they are wrong, ask the SIDH helpdesk.",
  })),
  {
    match: ({ code, message }) => code === "ASSESSMENT_UNCONFIRMED" || message.match(/may or may not have saved the assessment/i),
    explain: () => ({
      title: "It is not clear if SIDH has the results",
      fix: "Nothing you typed is lost. Press Send again. Nothing is saved twice.",
    }),
  },
  {
    match: ({ code, message }) => code === "SIDH_CERTIFICATE_UNCONFIRMED" || message.match(/without confirming the certificate/i),
    explain: () => ({
      title: "It is not clear if the certificate was made",
      fix: "Try again in a few minutes. You can do this as often as you like.",
    }),
  },
  byMessage(/Training Status must be either Completed or Dropout/i, () => ({
    title: "Choose Completed or Dropout for every learner first",
    fix: "Fill in the training status of every learner, then send again.",
  })),
  byMessage(/no candidate data|Data not found/i, () => ({
    title: "SIDH has no certificate for this learner yet",
    fix: "First send the results on the Assessment page. When SIDH has approved them, try again.",
  })),

  // ---- Dates in the wrong format ------------------------------------------------------------
  byMessage(/parsing time|cannot parse/i, (_m, input) =>
    input.area === "registration"
      ? {
          title: "The date of birth of this learner is not correct",
          fix: "Correct the date of birth, then send again.",
        }
      : {
          title: "A date or time of the batch is not correct",
          fix: "Press Edit on the batch. Check that all dates and times are filled in, then send again. If it still fails, show this message to your developer.",
        },
  ),

  // ---- NSDC_SIDH account and connection -----------------------------------------------------
  byMessage(/Account Locked/i, () => ({
    title: "The SIDH login is locked",
    fix: "Open the SIDH website and use Forgot Password. If you choose a new password, tell your developer.",
  })),
  byMessage(/Invalid UserName or Password/i, () => ({
    title: "The SIDH password saved here is wrong",
    fix: "Ask your developer to correct the SIDH username and password.",
  })),
  byCode(["SIDH_LOGIN_REJECTED"], () => ({
    title: "SIDH did not accept the login",
    fix: "Ask your developer to check the SIDH login.",
  })),
  byCode(["SIDH_ACCESS_DENIED"], () => ({
    title: "SIDH does not allow this for your training partner ID",
    fix: "Ask NSDC to allow it, or do it on the SIDH website.",
  })),
  byCode(["SIDH_CONFIG_MISSING", "SIDH_KEY_MISSING"], () => ({
    title: "The connection to SIDH is not set up",
    fix: "Ask your developer to set it up.",
  })),
  byMessage(SIGN_IN_PATTERN, () => SIDH_SIGN_IN),
  byCodeWithoutDetail(["SIDH_AUTH_FAILED", "SIDH_PRECONDITION_FAILED", "SIDH_CSRF_MISSING"], () => SIDH_SIGN_IN),
  byMessage(OUTAGE_PATTERN, () => SIDH_DOWN),
  byCodeWithoutDetail(["SIDH_SERVER_ERROR", "SYNC_PROCESSING_FAILED"], () => SIDH_DOWN),
  byCode(["SIDH_CONFLICT"], () => ({
    title: "SIDH says this is already there",
    fix: "Look for it on the SIDH website. For a learner, press Already on SIDH here. For a batch, press Enter SIDH ID here. Then type the ID.",
  })),
];

const FALLBACK_FIX =
  "Correct what the message says, then try again. If you do not understand it, send it to the SIDH helpdesk.";

/** For messages no rule knows: put NSDC_SIDH's own words up front, since they are the only explanation there is. */
function explainUnknown(message: string): ProblemExplanation {
  const text = cleanProblemMessage(message);
  if (!text) {
    return { title: "SIDH did not accept this", fix: "Try again. If it still fails, ask the SIDH helpdesk." };
  }

  const quoted = text.length > 160 ? `${text.slice(0, 157)}…` : text;
  return { title: `SIDH says: ${quoted}`, fix: FALLBACK_FIX, quotesMessage: text.length <= 160 };
}

/**
 * Returns null when there is no problem to explain. With `fallback: false`, also returns null for
 * messages no rule recognises (such as the app's own form errors), so they can be shown as they are.
 */
export function explainSyncProblem(input: ProblemInput, options: { fallback?: boolean } = {}): ProblemExplanation | null {
  const code = (input.code ?? "").trim();
  const message = (input.message ?? "").trim();
  if (!code && !message) {
    return null;
  }

  for (const rule of RULES) {
    const result = rule.match({ area: input.area, code, message });
    if (result) {
      return rule.explain(Array.isArray(result) ? (result as RegExpMatchArray) : null, input);
    }
  }

  return options.fallback === false ? null : explainUnknown(message);
}

/** Strips HTML error pages down to their title, so raw gateway pages stay readable. */
export function cleanProblemMessage(message?: string | null) {
  const text = (message ?? "").trim();
  if (!/<html/i.test(text)) {
    return text;
  }
  const title = text.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
  return title || "SIDH showed an error page";
}

/** One line for toasts: the explanation and what to do. */
export function describeSyncProblem(input: ProblemInput) {
  const explanation = explainSyncProblem(input);
  if (!explanation) {
    return "";
  }
  return `${explanation.title}. ${explanation.fix}`;
}

export type SidhIdHolder = {
  candidateId: string;
  fullName?: string | null;
  mobileNumber?: string | null;
  sidhCandidateId?: string | null;
};

export const SIDH_CANDIDATE_ID_PATTERN = /^CAN_\d+$/;

export function normalizeSidhCandidateId(value?: string | null) {
  return (value ?? "").trim().toUpperCase();
}

function describeLearner(learner: SidhIdHolder) {
  const name = learner.fullName?.trim() || learner.candidateId;
  return learner.mobileNumber ? `${name} (mobile ${learner.mobileNumber})` : name;
}

/** Groups learners by NSDC_SIDH ID and returns only the IDs held by more than one learner. */
export function findSharedSidhIds<T extends SidhIdHolder>(learners: T[]) {
  const byId = new Map<string, T[]>();
  for (const learner of learners) {
    const id = normalizeSidhCandidateId(learner.sidhCandidateId);
    if (!id) {
      continue;
    }
    const group = byId.get(id) ?? [];
    if (!group.some((item) => item.candidateId === learner.candidateId)) {
      group.push(learner);
    }
    byId.set(id, group);
  }

  return [...byId.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([sidhCandidateId, group]) => ({ learners: group, sidhCandidateId }));
}

/** Batch-level message naming every pair of learners that share an ID. */
export function describeSharedSidhIdsInBatch(shared: Array<{ learners: SidhIdHolder[]; sidhCandidateId: string }>, batchSize?: number) {
  const pairs = shared.map((group) => `${group.learners.map(describeLearner).join(" and ")} have the same ID ${group.sidhCandidateId}`);
  const extra = shared.reduce((sum, group) => sum + group.learners.length - 1, 0);
  const counted = batchSize ? ` SIDH would count ${batchSize - extra} learners, not ${batchSize}, and refuse the batch.` : "";
  return `${pairs.join("; ")}. For SIDH one ID is one person.${counted} Remove one of them, add another learner, then press Send learners to SIDH.`;
}

/** Per-learner message for a learner whose ID is also held by others. */
export function describeSharedSidhIdForLearner(sidhCandidateId: string, others: SidhIdHolder[]) {
  return `Same SIDH ID (${sidhCandidateId}) as ${others.map(describeLearner).join(", ")}. For SIDH they are one person, so put only one of them in a batch.`;
}

/** Message when NSDC_SIDH answers a new registration with an ID another learner here already has. */
export function describeDuplicateRegistration(sidhCandidateId: string, existing: SidhIdHolder) {
  return `SIDH says this person already has the ID ${sidhCandidateId}, and here that ID belongs to ${describeLearner(existing)}. If it is the same person added twice, delete this one. If they are different people, correct the name, date of birth or mobile number as on the ID proof, then send again.`;
}

/** Message when a learner being added to a batch has the same ID as someone already in it. */
export function describeSharedSidhIdOnAssignment(learner: SidhIdHolder, existing: SidhIdHolder) {
  return `${describeLearner(learner)} has the same SIDH ID (${normalizeSidhCandidateId(learner.sidhCandidateId)}) as ${describeLearner(existing)}, who is already in this batch. For SIDH they are one person, so add only one of them. If they really are two different people, ask the SIDH helpdesk to give the second person a new ID.`;
}
