import { buildCandidateProgramError, matchLearnerProgram, toCandidateProgram } from "@/lib/candidate-field-options";
import { MAX_CANDIDATE_LINK_ROWS } from "@/lib/candidate-link-template-excel";
import type { CandidateLinkOutcome, CandidateLinkResult, CandidateLinkRowResult } from "@/lib/candidate-link-types";
import { bustDashboardCaches } from "@/lib/server/cache/invalidation";
import { ApiError } from "@/lib/server/http";
import { createPrefixedId } from "@/lib/server/ids";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { CandidateModel } from "@/lib/server/models/candidate";
import { ProgramModel } from "@/lib/server/models/program";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import { connectToDatabase } from "@/lib/server/mongodb";
import { canAccessCenters } from "@/lib/server/rbac";
import { writeAuditLog } from "@/lib/server/services/audit";
import {
  createDuplicateHash,
  ensureCanWriteCandidates,
  ensureProgramExists,
  ensureTrainingCenterExists,
  getCellValue,
  normalizeFullName,
  normalizeIdValue,
  normalizeImportHeader,
  normalizeMobileNumber,
  normalizeWhitespace,
  parseDate,
  resolveScopedCenterFilter,
  serializeCandidate,
} from "@/lib/server/services/candidates";
import { listLearnerProgramNames } from "@/lib/server/services/learner-programs";
import { type AuthSession } from "@/lib/server/services/session";
import { parseUserDateInput } from "@/lib/server/sidh-payload";
import { type LinkExistingSidhCandidateInput } from "@/lib/server/validation";
import { readWorkbookSheetsFromArrayBuffer } from "@/lib/spreadsheet/node";
import { excelRowNumber } from "@/lib/spreadsheet/shared";
import { SIDH_CANDIDATE_ID_PATTERN } from "@/lib/sync-problem-guide";

const WRITE_CONCURRENCY = 25;

type LinkInput = {
  centerId: string;
  centerName: string;
  dateOfBirth: string;
  fullName: string;
  mobileNumber: string;
  programId: string;
  sidhCandidateId: string;
};

type ExistingLearner = {
  candidateId: string;
  centerId: string;
  dateOfBirth: Date | string;
  fullName: string;
  mobileNumber: string;
  programId: string;
  sidhCandidateId?: string | null;
  syncState?: { status?: string | null } | null;
};

type LinkChange =
  | { outcome: "create"; message: string }
  | { outcome: "attach"; existing: ExistingLearner; message: string }
  | { outcome: "move"; existing: ExistingLearner; message: string };

type LinkDecision =
  | LinkChange
  | { outcome: "unchanged"; message: string }
  | { outcome: "error"; code: string; message: string };

const EXISTING_LEARNER_FIELDS = {
  candidateId: 1,
  centerId: 1,
  dateOfBirth: 1,
  fullName: 1,
  mobileNumber: 1,
  programId: 1,
  sidhCandidateId: 1,
  syncState: 1,
} as const;

function linkError(code: string, message: string): LinkDecision {
  return { outcome: "error", code, message };
}

function isDuplicateKeyError(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === 11000);
}

/**
 * Decides what linking one learner would do. Phones are shared in families and many learners have a 1 January
 * date of birth, so no single field is enough to treat two records as the same person.
 */
function decideLink(
  actor: AuthSession,
  input: LinkInput,
  bySidhId: ExistingLearner | undefined,
  byMobile: ExistingLearner[],
): LinkDecision {
  const existing = bySidhId ?? byMobile[0];
  if (!existing) {
    return { outcome: "create", message: "New learner" };
  }

  if (!canAccessCenters(actor.user.roles, actor.user.centerIds, [existing.centerId])) {
    return linkError("FORBIDDEN", "This learner is already in the portal under a center you cannot access");
  }

  const sameDateOfBirth = parseUserDateInput(existing.dateOfBirth) === input.dateOfBirth;

  if (bySidhId) {
    if (byMobile.some((learner) => learner.candidateId !== bySidhId.candidateId)) {
      return linkError("DUPLICATE_MOBILE_NUMBER", "This SIDH ID and this mobile number belong to two different learners");
    }
    const sameMobile = byMobile.length > 0;
    const sameName = normalizeFullName(bySidhId.fullName) === normalizeFullName(input.fullName);
    if (!sameDateOfBirth || (!sameMobile && !sameName)) {
      return linkError(
        "SIDH_CANDIDATE_MISMATCH",
        `This SIDH ID is saved for ${bySidhId.fullName}. Check the ID, date of birth and mobile number`,
      );
    }

    const changes = [
      existing.programId === input.programId ? "" : `program to ${input.programId}`,
      existing.centerId === input.centerId ? "" : `center to ${input.centerName}`,
    ].filter(Boolean);
    return changes.length > 0
      ? { outcome: "move", existing, message: `Changes ${changes.join(" and ")}` }
      : { outcome: "unchanged", message: "Already linked, nothing to change" };
  }

  if (byMobile.length > 1) {
    return linkError("DUPLICATE_MOBILE_NUMBER", "More than one learner in the portal has this mobile number");
  }
  if (existing.sidhCandidateId) {
    return linkError(
      "DUPLICATE_MOBILE_NUMBER",
      `This mobile number is already used by ${existing.fullName} (${existing.sidhCandidateId})`,
    );
  }
  if (!sameDateOfBirth) {
    return linkError(
      "DUPLICATE_MOBILE_NUMBER",
      `This mobile number is already used by ${existing.fullName}, who has a different date of birth`,
    );
  }
  if (["queued", "processing"].includes(String(existing.syncState?.status ?? ""))) {
    return linkError("CANDIDATE_SYNC_IN_PROGRESS", `${existing.fullName} is in the SIDH sync queue. Try again after it finishes`);
  }

  return { outcome: "attach", existing, message: `Adds the SIDH ID to ${existing.fullName}, already in the portal` };
}

function buildLinkedLearner(actor: AuthSession, input: LinkInput) {
  const emptyAddress = {
    address: null,
    state: null,
    district: null,
    pinCode: null,
    city: null,
    tehsil: null,
    constituency: null,
  };

  return {
    candidateId: createPrefixedId("cand"),
    registrationMode: "existing_sidh_link" as const,
    fullName: normalizeWhitespace(input.fullName),
    normalizedFullName: normalizeFullName(input.fullName),
    dateOfBirth: parseDate(input.dateOfBirth),
    guardiansName: "Linked from SIDH",
    disability: false,
    idType: "SIDH_CANDIDATE_ID",
    idNumber: input.sidhCandidateId,
    normalizedIdNumber: normalizeIdValue(input.sidhCandidateId),
    countryCode: "91",
    mobileNumber: input.mobileNumber,
    permanentAddress: emptyAddress,
    communicationAddress: { sameAsPermanent: true, ...emptyAddress },
    programId: input.programId,
    centerId: input.centerId,
    centerName: input.centerName,
    duplicateHash: createDuplicateHash({
      dateOfBirth: input.dateOfBirth,
      fullName: input.fullName,
      idNumber: input.sidhCandidateId,
      idType: "SIDH_CANDIDATE_ID",
      mobileNumber: input.mobileNumber,
    }),
    sidhCandidateId: input.sidhCandidateId,
    syncState: {
      status: "linked" as const,
      lastJobId: null,
      lastAttemptAt: null,
      lastSuccessAt: new Date(),
      lastFailureCode: null,
      lastFailureMessage: null,
      retryCount: 0,
    },
    createdByUserId: actor.user.id,
    updatedByUserId: actor.user.id,
  };
}

/** Keeps a learner's earlier batches under the program they were in before it changes. */
async function keepProgramOnEarlierEnrollments(
  existing: ExistingLearner,
  nextProgramId: string,
  programs: readonly string[],
) {
  if (existing.programId === nextProgramId) {
    return;
  }

  const previousProgram =
    toCandidateProgram(existing.programId) ??
    matchLearnerProgram(
      (await ProgramModel.findOne({ programId: existing.programId }).select({ name: 1 }))?.name,
      programs,
    );

  if (previousProgram) {
    await BatchCandidateModel.updateMany(
      { candidateId: existing.candidateId, programId: null },
      { $set: { programId: previousProgram } },
    );
  }
}

async function applyLink(
  actor: AuthSession,
  input: LinkInput,
  decision: LinkChange,
  programs: readonly string[],
  requestId?: string,
) {
  let saved;

  if (decision.outcome === "create") {
    saved = await CandidateModel.create(buildLinkedLearner(actor, input));
  } else {
    const { existing } = decision;
    await keepProgramOnEarlierEnrollments(existing, input.programId, programs);

    const placement = {
      programId: input.programId,
      centerId: input.centerId,
      centerName: input.centerName,
      updatedByUserId: actor.user.id,
    };
    // The filters repeat the checks above, in case the learner changed in the meantime.
    saved =
      decision.outcome === "move"
        ? await CandidateModel.findOneAndUpdate(
            { candidateId: existing.candidateId, sidhCandidateId: existing.sidhCandidateId },
            { $set: placement },
            { returnDocument: "after" },
          )
        : await CandidateModel.findOneAndUpdate(
            {
              candidateId: existing.candidateId,
              sidhCandidateId: { $in: [null, ""] },
              "syncState.status": { $nin: ["queued", "processing"] },
            },
            {
              $set: {
                ...placement,
                sidhCandidateId: input.sidhCandidateId,
                "syncState.status": "linked",
                "syncState.lastSuccessAt": new Date(),
                "syncState.lastFailureCode": null,
                "syncState.lastFailureMessage": null,
              },
            },
            { returnDocument: "after" },
          );

    if (!saved) {
      throw new ApiError(409, "CANDIDATE_CHANGED", "This learner was just changed by someone else. Check the file again");
    }
  }

  await writeAuditLog({
    action: decision.outcome === "move" ? "candidate.sidh_link_moved" : "candidate.sidh_linked",
    actorUserId: actor.user.id,
    entityType: "candidate",
    entityId: saved.candidateId,
    metadata: {
      centerId: input.centerId,
      programId: input.programId,
      sidhCandidateId: input.sidhCandidateId,
      ...(decision.outcome === "create"
        ? {}
        : { previousCenterId: decision.existing.centerId, previousProgramId: decision.existing.programId }),
    },
    requestId,
  });

  return saved;
}

export async function linkExistingSidhCandidate(actor: AuthSession, body: LinkExistingSidhCandidateInput, requestId?: string) {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);
  resolveScopedCenterFilter(actor, body.centerId);

  const programs = await listLearnerProgramNames();
  const learnerProgram = matchLearnerProgram(body.programId, programs);
  const [center] = await Promise.all([
    ensureTrainingCenterExists(body.centerId),
    learnerProgram ? null : ensureProgramExists(body.programId),
  ]);
  const input: LinkInput = {
    ...body,
    centerName: center.centerName,
    programId: learnerProgram ?? body.programId,
  };

  const [bySidhId, byMobile] = await Promise.all([
    CandidateModel.findOne({ sidhCandidateId: input.sidhCandidateId }).select({ candidateId: 1 }).lean(),
    CandidateModel.find({ mobileNumber: input.mobileNumber }).select(EXISTING_LEARNER_FIELDS).lean<ExistingLearner[]>(),
  ]);

  if (bySidhId) {
    throw new ApiError(409, "SIDH_CANDIDATE_ALREADY_LINKED", "This SIDH candidate is already linked internally");
  }

  const decision = decideLink(actor, input, undefined, byMobile);
  if (decision.outcome === "error") {
    throw new ApiError(decision.code === "FORBIDDEN" ? 403 : 409, decision.code, decision.message);
  }
  if (decision.outcome === "unchanged") {
    throw new ApiError(409, "SIDH_CANDIDATE_ALREADY_LINKED", "This SIDH candidate is already linked internally");
  }

  let saved;
  try {
    saved = await applyLink(actor, input, decision, programs, requestId);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(409, "DUPLICATE_CANDIDATE", "This learner is already in the portal");
    }
    throw error;
  }

  await bustDashboardCaches();
  return serializeCandidate(saved as never);
}

function parseDateOfBirthCell(value: unknown) {
  // DD-MM-YYYY and DD.MM.YYYY would otherwise be read as month first.
  return parseUserDateInput(
    typeof value === "string" ? value.trim().replace(/^(\d{1,2})[-.](\d{1,2})[-.](\d{4})$/, "$1/$2/$3") : value,
  );
}

async function readLinkRows(workbookBuffer: ArrayBuffer) {
  let sheets: Awaited<ReturnType<typeof readWorkbookSheetsFromArrayBuffer>>;
  try {
    sheets = await readWorkbookSheetsFromArrayBuffer(workbookBuffer, { defaultValue: "" });
  } catch {
    throw new ApiError(400, "LINK_WORKBOOK_UNREADABLE", "Unable to read the Excel file. Download the template and try again");
  }

  const sheet = sheets.find(({ rows }) => {
    const headers = new Set(Object.keys(rows[0] ?? {}).map(normalizeImportHeader));
    return headers.has("sidhcandidateid") && headers.has("program");
  });
  if (!sheet) {
    throw new ApiError(
      400,
      "LINK_SHEET_INVALID",
      "No learners found. Download the link template, fill in the rows and keep the column names as they are",
    );
  }
  if (sheet.rows.length > MAX_CANDIDATE_LINK_ROWS) {
    throw new ApiError(
      400,
      "LINK_TOO_MANY_ROWS",
      `This file has ${sheet.rows.length} rows. Split it into files of up to ${MAX_CANDIDATE_LINK_ROWS} rows`,
    );
  }

  return sheet.rows.map((row, index) => {
    const text = (keys: string[]) => normalizeWhitespace(String(getCellValue(row, keys)));
    const mobileDigits = normalizeMobileNumber(text(["Mobile", "Mobile Number", "Phone"]));
    return {
      centerName: text(["Center Name", "Centre Name"]),
      dateOfBirth: parseDateOfBirthCell(getCellValue(row, ["DOB (DD/MM/YYYY)", "DOB", "Date of Birth"])),
      fullName: text(["Full Name", "Name"]),
      mobileNumber: mobileDigits.length === 12 && mobileDigits.startsWith("91") ? mobileDigits.slice(2) : mobileDigits,
      program: text(["Program"]),
      rowNumber: excelRowNumber(row, index),
      sidhCandidateId: normalizeIdValue(text(["SIDH Candidate ID"])),
    };
  });
}

type LinkRow = Awaited<ReturnType<typeof readLinkRows>>[number];

function isValidDateOfBirth(value: string) {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value &&
    parsed.getUTCFullYear() >= 1900 &&
    parsed.getTime() < Date.now()
  );
}

function countValues(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

async function loadCentersByName() {
  const centers = await TrainingCenterModel.find({ status: "active" }).select({ centerId: 1, centerName: 1 }).lean();
  const byName = new Map<string, Array<{ centerId: string; centerName: string }>>();
  for (const center of centers) {
    const key = normalizeFullName(center.centerName);
    byName.set(key, [...(byName.get(key) ?? []), { centerId: center.centerId, centerName: center.centerName }]);
  }
  return byName;
}

export async function bulkLinkExistingSidhCandidates(
  actor: AuthSession,
  workbookBuffer: ArrayBuffer,
  mode: "preview" | "commit",
  requestId?: string,
): Promise<CandidateLinkResult> {
  await connectToDatabase();
  ensureCanWriteCandidates(actor);

  const rows = await readLinkRows(workbookBuffer);
  const sidhIds = [...new Set(rows.map((row) => row.sidhCandidateId).filter(Boolean))];
  const mobileNumbers = [...new Set(rows.map((row) => row.mobileNumber).filter(Boolean))];

  const [programs, centersByName, learners] = await Promise.all([
    listLearnerProgramNames(),
    loadCentersByName(),
    CandidateModel.find({ $or: [{ sidhCandidateId: { $in: sidhIds } }, { mobileNumber: { $in: mobileNumbers } }] })
      .select(EXISTING_LEARNER_FIELDS)
      .lean<ExistingLearner[]>(),
  ]);

  const learnersBySidhId = new Map<string, ExistingLearner[]>();
  const learnersByMobile = new Map<string, ExistingLearner[]>();
  for (const learner of learners) {
    if (learner.sidhCandidateId) {
      learnersBySidhId.set(learner.sidhCandidateId, [...(learnersBySidhId.get(learner.sidhCandidateId) ?? []), learner]);
    }
    learnersByMobile.set(learner.mobileNumber, [...(learnersByMobile.get(learner.mobileNumber) ?? []), learner]);
  }

  const sidhIdCounts = countValues(rows.map((row) => row.sidhCandidateId));
  const mobileCounts = countValues(rows.map((row) => row.mobileNumber));

  function checkRow(row: LinkRow): { decision: LinkDecision; input?: LinkInput } {
    const problems: string[] = [];
    if (!SIDH_CANDIDATE_ID_PATTERN.test(row.sidhCandidateId)) {
      problems.push("SIDH Candidate ID must look like CAN_12345678");
    } else if ((sidhIdCounts.get(row.sidhCandidateId) ?? 0) > 1) {
      problems.push("SIDH Candidate ID is repeated in this file");
    }
    if (row.fullName.length < 2 || row.fullName.length > 160) {
      problems.push("Full Name is required");
    }
    if (!/^\d{10}$/.test(row.mobileNumber)) {
      problems.push("Mobile must be 10 digits");
    } else if ((mobileCounts.get(row.mobileNumber) ?? 0) > 1) {
      problems.push("Mobile is repeated in this file");
    }
    if (!isValidDateOfBirth(row.dateOfBirth)) {
      problems.push("DOB must be a valid date like 25/06/1990");
    }

    const programId = matchLearnerProgram(row.program, programs);
    if (!programId) {
      problems.push(buildCandidateProgramError(programs));
    }

    const namedCenters = centersByName.get(normalizeFullName(row.centerName)) ?? [];
    const centers = namedCenters.filter((center) =>
      canAccessCenters(actor.user.roles, actor.user.centerIds, [center.centerId]),
    );
    if (centers.length !== 1) {
      problems.push(
        centers.length > 1
          ? "More than one center has this name"
          : namedCenters.length > 0
            ? "You do not have access to this center"
            : "Center Name does not match an active center",
      );
    }

    if (problems.length > 0 || !programId) {
      return { decision: linkError("INVALID_ROW", problems.join(". ")) };
    }

    const sameSidhId = learnersBySidhId.get(row.sidhCandidateId) ?? [];
    if (sameSidhId.length > 1) {
      return {
        decision: linkError("SIDH_CANDIDATE_MISMATCH", "More than one learner in the portal has this SIDH ID"),
      };
    }

    const input: LinkInput = {
      ...centers[0],
      dateOfBirth: row.dateOfBirth,
      fullName: row.fullName,
      mobileNumber: row.mobileNumber,
      programId,
      sidhCandidateId: row.sidhCandidateId,
    };
    return {
      decision: decideLink(actor, input, sameSidhId[0], learnersByMobile.get(row.mobileNumber) ?? []),
      input,
    };
  }

  async function processRow(row: LinkRow): Promise<CandidateLinkRowResult> {
    const { decision, input } = checkRow(row);
    const result: CandidateLinkRowResult = {
      rowNumber: row.rowNumber,
      sidhCandidateId: row.sidhCandidateId,
      fullName: row.fullName,
      outcome: decision.outcome,
      message: decision.message,
    };

    if (mode === "preview" || !input || decision.outcome === "error" || decision.outcome === "unchanged") {
      return result;
    }

    try {
      await applyLink(actor, input, decision, programs, requestId);
      return result;
    } catch (error) {
      if (!(error instanceof ApiError) && !isDuplicateKeyError(error)) {
        console.error("[candidate-sidh-link] row failed", { rowNumber: result.rowNumber, error });
      }
      return {
        ...result,
        outcome: "error",
        message:
          error instanceof ApiError
            ? error.message
            : isDuplicateKeyError(error)
              ? "This learner is already in the portal"
              : "Could not save this learner. Upload the file again to retry",
      };
    }
  }

  const results: CandidateLinkRowResult[] = [];
  for (let start = 0; start < rows.length; start += WRITE_CONCURRENCY) {
    results.push(...(await Promise.all(rows.slice(start, start + WRITE_CONCURRENCY).map(processRow))));
  }

  const counts: Record<CandidateLinkOutcome, number> = { create: 0, attach: 0, move: 0, unchanged: 0, error: 0 };
  for (const result of results) {
    counts[result.outcome] += 1;
  }

  if (mode === "commit") {
    await bustDashboardCaches();
  }

  return { mode, totalRows: rows.length, counts, rows: results };
}
