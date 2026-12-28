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
  title: "The NSDC_SIDH portal was not responding",
  fix: "This is a problem on the NSDC_SIDH side, not with your data. The app tries again by itself; if it still fails, try again later.",
  retriesAutomatically: true,
};

const SIDH_SIGN_IN: ProblemExplanation = {
  title: "The app could not sign in to the NSDC_SIDH portal",
  fix: "This is usually temporary and is retried automatically. If it keeps happening, ask the administrator to check the SIDH username, password and TP ID in the server settings.",
  retriesAutomatically: true,
};

const SHARED_SIDH_ID: ProblemExplanation = {
  title: "Two learners have the same NSDC_SIDH ID",
  fix: "NSDC_SIDH counts one ID as one person, so only one of them can be in a batch. Remove the extra one from the batch (Remove on their row) and add another learner in their place, then push the enrollment again. If they really are two different people, ask the NSDC_SIDH helpdesk to give the second person their own ID.",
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
    title: "NSDC_SIDH says this learner is already registered, under another learner's ID",
    fix: "If it is the same person registered twice, delete this record (it has no NSDC_SIDH ID of its own) and use the other one. If they are different people, edit this learner so the name, date of birth and mobile number match their ID proof, then add them to the queue again.",
  })),

  // ---- Enrollment ---------------------------------------------------------------------------
  byMessage(/number of candidates \((\d+)\) is not equal to the batch size \((\d+)\)/i, (m) => ({
    title: `NSDC_SIDH counted ${m?.[1] ?? "a different number of"} learners, but the batch size is ${m?.[2] ?? "different"}`,
    fix: "NSDC_SIDH needs exactly one learner per seat, each with a different NSDC_SIDH ID. Look for two learners in this batch with the same NSDC_SIDH ID (it counts that ID once) and remove the extra one, make sure the batch has exactly as many learners as its size, then push the enrollment again.",
  })),
  {
    match: ({ code, message }) => code === "SIDH_BATCH_ALREADY_ENROLLED" || message.match(/already has candidates, cannot enroll more/i),
    explain: () => ({
      title: "NSDC_SIDH already has learners in this batch and refused to add more",
      fix: "NSDC_SIDH takes one enrollment per batch, so the learners marked Needs review here were not enrolled by this push. Compare this list with the batch's learners on the NSDC_SIDH portal. Remove from this batch anyone who is not on the portal's list; they can join another batch. If a learner marked here is on the portal's list, ask your developer to record them as enrolled.",
    }),
  },
  byCode(["ENROLLMENT_ROSTER_INCOMPLETE"], (_m, input) =>
    /CAN_ ID/i.test(input.message ?? "")
      ? {
          title: "Some learners in this batch are not registered on NSDC_SIDH yet",
          fix: "Every learner needs a NSDC_SIDH ID (CAN_…) before the batch can be enrolled. Register the missing learners from the Learners page, or replace them, then push the enrollment again.",
        }
      : {
          title: "The batch does not have exactly as many learners as its size",
          fix: "NSDC_SIDH enrolls the whole batch at once and needs exactly one learner per seat. Add or remove learners until the count matches the batch size, then push the enrollment again.",
        },
  ),
  byCode(["SIDH_REMOTE_BATCH_CANCELLED", "REMOTE_BATCH_CANCELLED"], () => ({
    title: "This batch was cancelled on the NSDC_SIDH portal",
    fix: "A cancelled batch cannot take learners. Create a new batch and enroll the learners there.",
  })),
  byCode(["SIDH_CANDIDATE_IDS_MISSING"], () => ({
    title: "No learner in this batch has a NSDC_SIDH ID",
    fix: "Register the learners on NSDC_SIDH from the Learners page first, then push the enrollment again.",
  })),

  // ---- Batch push ---------------------------------------------------------------------------
  byMessage(/Assessment Mode should not be modified/i, () => ({
    title: "NSDC_SIDH does not accept this Assessment mode for the course",
    fix: "The assessment mode is chosen for each course when the course is created on NSDC_SIDH, and a batch must be sent with the same one. Edit the batch, set Assessment mode to the course's own (shown under the field), save, and push again. If the course was created or changed on NSDC_SIDH with a different mode, record that on the course in Master data first.",
  })),
  byMessage(/start date cannot be more than (\d+) days in the past/i, (m) => ({
    title: "The batch start date is too far in the past",
    fix: `NSDC_SIDH only accepts batches that started at most ${m?.[1] ?? "a few"} days ago. Edit the batch to a start date within that window and push again. If the batch already exists on the NSDC_SIDH portal, use Link SIDH ID instead.`,
  })),
  byMessage(/Batch Creation is not allowed for this TP/i, () => ({
    title: "This training partner account is not allowed to create batches on NSDC_SIDH",
    fix: "Ask NSDC to enable batch creation for your training partner ID. Until then, create the batch on the NSDC_SIDH portal and connect it here with Link SIDH ID.",
  })),
  byMessage(/finding Scheme with reference id/i, () => ({
    title: "NSDC_SIDH does not recognise this batch's scheme",
    fix: "In Master data → Schemes, correct the SIDH Scheme Reference ID for this batch's scheme so it matches the NSDC_SIDH portal, then push the batch again.",
  })),
  byCode(["SIDH_BATCH_CREATE_UNCONFIRMED"], () => ({
    title: "It is not certain whether NSDC_SIDH created this batch",
    fix: "NSDC_SIDH gave no clear answer, and trying again could create the batch twice. Look for the batch on the NSDC_SIDH portal. If it is there, use Link SIDH ID with its number. If it is not, press Retry push and confirm that you looked.",
  })),
  byCode(["ENROLLMENT_PUSH_IN_PROGRESS"], () => ({
    title: "This batch is being enrolled on NSDC_SIDH right now",
    fix: "Wait until it finishes, then try again. A large batch can take a few minutes.",
  })),
  byCode(["ENROLLMENT_UNCONFIRMED", "SIDH_ENROLLMENT_UNCONFIRMED"], () => ({
    title: "It is not certain whether NSDC_SIDH enrolled these learners",
    fix: "NSDC_SIDH gave no clear answer. Open the batch and press Push enrollments to SIDH again. It cannot enroll anyone twice: if NSDC_SIDH already has the list it says so, and the learners are marked as enrolled. Until then the list cannot be changed.",
  })),
  byCode(["SIDH_BATCH_ID_IN_USE"], (_m, input) => ({
    title: "This SIDH batch ID already belongs to another batch",
    fix: `${input.message ?? ""} Two batches here cannot be the same batch on NSDC_SIDH.`.trim(),
    quotesMessage: true,
  })),
  byCode(["BATCH_SYNC_IN_PROGRESS"], () => ({
    title: "This batch is being sent to NSDC_SIDH right now",
    fix: "Wait until the push has ended, then try again.",
  })),
  byCode(["SIDH_BATCH_ID_MISSING", "SIDH_BATCH_ID_REQUIRED", "BATCH_NOT_SYNCED"], () => ({
    title: "This batch is not on NSDC_SIDH yet",
    fix: "Push the batch to NSDC_SIDH first, or connect an existing one with Link SIDH ID, then enroll the learners.",
  })),
  byCode(["CENTER_SIDH_TC_ID_MISSING", "CENTER_NOT_VERIFIED", "CENTER_REQUIRED_FOR_SYNC", "CENTER_INACTIVE", "CENTER_PROGRAM_MISMATCH"], () => ({
    title: "The training center is not ready for NSDC_SIDH",
    fix: "On the Training centers page, make sure the center is active, verified and has its approved SIDH TC ID, and that it offers this batch's program. Then push again.",
  })),
  byCode(["COURSE_SIDH_MAPPING_MISSING", "COURSE_NOT_SYNC_ELIGIBLE", "COURSE_VALIDITY_INVALID", "COURSE_SCHEME_MISMATCH"], () => ({
    title: "The course is not set up for NSDC_SIDH",
    fix: "In Master data → Courses, check the course has its SIDH course ID, a validity period covering the batch dates, and the right scheme. Then push again.",
  })),
  byCode(["SCHEME_SYNC_METADATA_INCOMPLETE", "SCHEME_INACTIVE", "SCHEME_VALIDITY_INVALID"], () => ({
    title: "The scheme is not set up for NSDC_SIDH",
    fix: "In Master data → Schemes, make sure the scheme is active and its SIDH IDs and dates are filled in. Then push again.",
  })),
  byCode(["SIDH_TP_ID_REQUIRED"], () => ({
    title: "The training partner ID is missing",
    fix: "Fill in the TP ID on the batch, or ask the administrator to set it in the server settings, then push again.",
  })),
  byCode(["BATCH_FEE_INVALID"], () => ({
    title: "The batch fee is missing or not valid",
    fix: "Edit the batch and enter the fee (0 if learners pay nothing), then push again.",
  })),

  // ---- Learner registration -----------------------------------------------------------------
  byMessage(/User Already Exist/i, () => ({
    title: "This person is already registered on NSDC_SIDH",
    fix: "Use Link existing NSDC_SIDH ID on the Learners page with the CAN_ ID shown in the message, instead of registering again.",
  })),
  byCode(["SIDH_CANDIDATE_ID_MISSING"], () => ({
    title: "NSDC_SIDH did not return an ID for this learner",
    fix: "Send the learner again. If it repeats, search for the learner on the NSDC_SIDH portal and, if they are there, link their CAN_ ID here.",
  })),
  byCode(["CANDIDATE_NOT_FOUND"], () => ({
    title: "This learner record no longer exists",
    fix: "The learner was deleted after being queued. Nothing needs to be sent; you can ignore this job.",
  })),
  byCode(["SYNC_NOT_REQUIRED"], () => ({
    title: "This learner was linked from NSDC_SIDH, so they need no registration",
    fix: "Nothing to do: enroll the learner in a batch when ready.",
  })),

  // ---- Assessment and certificates ----------------------------------------------------------
  byMessage(/batch is on stage\s*-\s*(\w+)/i, (m, input) => ({
    title: `NSDC_SIDH has already moved this batch on to the ${m?.[1] ?? "next"} stage`,
    fix:
      input.area === "enrollment"
        ? "NSDC_SIDH no longer takes new learners for this batch. Ask the NSDC_SIDH helpdesk to reopen it for enrollment, or create a new batch for these learners."
        : "Assessment details can no longer be changed on NSDC_SIDH for this batch. If they are wrong, contact the NSDC_SIDH helpdesk.",
  })),
  {
    match: ({ code, message }) => code === "ASSESSMENT_UNCONFIRMED" || message.match(/may or may not have saved the assessment/i),
    explain: () => ({
      title: "NSDC_SIDH gave no clear answer, so the assessment may or may not be saved there",
      fix: "Everything you entered is kept. Press Send again: if NSDC_SIDH already has the first one, it says so, the batch is marked as assessed and nothing is saved twice.",
    }),
  },
  {
    match: ({ code, message }) => code === "SIDH_CERTIFICATE_UNCONFIRMED" || message.match(/without confirming the certificate/i),
    explain: () => ({
      title: "NSDC_SIDH did not confirm that the certificate was made",
      fix: "NSDC_SIDH may be under maintenance. Try again in a few minutes: asking twice for the same certificate does no harm.",
    }),
  },
  byMessage(/Training Status must be either Completed or Dropout/i, () => ({
    title: "Learners must be marked Completed or Dropped out first",
    fix: "Set every learner's training status to Completed or Dropout before submitting the assessment.",
  })),
  byMessage(/no candidate data|Data not found/i, () => ({
    title: "NSDC_SIDH has no certificate for this learner yet",
    fix: "Certificates appear on NSDC_SIDH only after the learner's assessment result is submitted and approved. Submit the assessment first, then try again later.",
  })),

  // ---- Dates in the wrong format ------------------------------------------------------------
  byMessage(/parsing time|cannot parse/i, (_m, input) =>
    input.area === "registration"
      ? {
          title: "NSDC_SIDH could not read a date for this learner",
          fix: "Check the learner's date of birth is filled in and correct, then send again.",
        }
      : {
          title: "NSDC_SIDH could not read one of the batch's dates or times",
          fix: "Edit the batch and check the start and end dates, start and end times and assessment date are all filled in, then push again. If it keeps failing, report this message to the developer.",
        },
  ),

  // ---- NSDC_SIDH account and connection -----------------------------------------------------
  byMessage(/Account Locked/i, () => ({
    title: "The NSDC_SIDH account used by the app is locked",
    fix: "Unlock it on the NSDC_SIDH portal with Forgot Password. If the password changes, ask the administrator to update it in the server settings. Then try again.",
  })),
  byMessage(/Invalid UserName or Password/i, () => ({
    title: "The NSDC_SIDH login saved on the server is wrong",
    fix: "Ask the administrator to update the SIDH username and password in the server settings, then try again.",
  })),
  byCode(["SIDH_LOGIN_REJECTED"], () => ({
    title: "NSDC_SIDH rejected the app's login",
    fix: "Ask the administrator to check the SIDH username, password and TP ID in the server settings for the environment in use.",
  })),
  byCode(["SIDH_ACCESS_DENIED"], () => ({
    title: "NSDC_SIDH refused this action for the training partner account",
    fix: "The account may not have permission for it. Ask NSDC to check the training partner's access, or do it on the NSDC_SIDH portal.",
  })),
  byCode(["SIDH_CONFIG_MISSING", "SIDH_KEY_MISSING"], () => ({
    title: "The NSDC_SIDH connection is not set up on the server",
    fix: "Ask the administrator to fill in the SIDH settings on the server.",
  })),
  byMessage(SIGN_IN_PATTERN, () => SIDH_SIGN_IN),
  byCodeWithoutDetail(["SIDH_AUTH_FAILED", "SIDH_PRECONDITION_FAILED", "SIDH_CSRF_MISSING"], () => SIDH_SIGN_IN),
  byMessage(OUTAGE_PATTERN, () => SIDH_DOWN),
  byCodeWithoutDetail(["SIDH_SERVER_ERROR", "SYNC_PROCESSING_FAILED"], () => SIDH_DOWN),
  byCode(["SIDH_CONFLICT"], () => ({
    title: "NSDC_SIDH says this already exists",
    fix: "Find the existing record on the NSDC_SIDH portal and connect it here (Link existing NSDC_SIDH ID for learners, Link SIDH ID for batches).",
  })),
];

const FALLBACK_FIX =
  "Correct the detail the message points to, then try again. If it is unclear, send the message to the NSDC_SIDH helpdesk.";

/** For messages no rule knows: put NSDC_SIDH's own words up front, since they are the only explanation there is. */
function explainUnknown(message: string): ProblemExplanation {
  const text = cleanProblemMessage(message);
  if (!text) {
    return { title: "NSDC_SIDH did not accept this", fix: "Try again. If it keeps failing, contact the NSDC_SIDH helpdesk." };
  }

  const quoted = text.length > 160 ? `${text.slice(0, 157)}…` : text;
  return { title: `NSDC_SIDH replied: ${quoted}`, fix: FALLBACK_FIX, quotesMessage: text.length <= 160 };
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
  return title || "The portal returned an error page";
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
  const pairs = shared.map((group) => `${group.learners.map(describeLearner).join(" and ")} share ${group.sidhCandidateId}`);
  const extra = shared.reduce((sum, group) => sum + group.learners.length - 1, 0);
  const counted = batchSize ? ` NSDC_SIDH would count ${batchSize - extra} learners instead of ${batchSize} and reject the batch.` : "";
  return `${pairs.join("; ")}. NSDC_SIDH counts each ID once.${counted} Remove the extra learner from the batch and add another learner in their place, then push the enrollment again.`;
}

/** Per-learner message for a learner whose ID is also held by others. */
export function describeSharedSidhIdForLearner(sidhCandidateId: string, others: SidhIdHolder[]) {
  return `Same NSDC_SIDH ID (${sidhCandidateId}) as ${others.map(describeLearner).join(", ")}. NSDC_SIDH sees them as one person, so keep only one of them in a batch.`;
}

/** Message when NSDC_SIDH answers a new registration with an ID another learner here already has. */
export function describeDuplicateRegistration(sidhCandidateId: string, existing: SidhIdHolder) {
  return `NSDC_SIDH says this person is already registered as ${sidhCandidateId}, and that ID already belongs to ${describeLearner(existing)} here, so NSDC_SIDH treats them as one person. If it is the same person registered twice, delete this record and keep the other. If they are different people, correct this learner's name, date of birth or mobile number to match their ID proof, then send again.`;
}

/** Message when a learner being added to a batch has the same ID as someone already in it. */
export function describeSharedSidhIdOnAssignment(learner: SidhIdHolder, existing: SidhIdHolder) {
  return `${describeLearner(learner)} has the same NSDC_SIDH ID (${normalizeSidhCandidateId(learner.sidhCandidateId)}) as ${describeLearner(existing)}, who is already in this batch. NSDC_SIDH counts one ID once, so the batch would come up a learner short. Add only one of them. If they really are two different people, ask the NSDC_SIDH helpdesk to give the second person their own ID.`;
}
