import { type AssessmentEntry, readWholePercentage } from "@/lib/assessment-entry";

export const ASSESSMENT_EXCEL_HEADERS = [
  "Candidate ID",
  "SIDH Candidate ID",
  "Learner name",
  "Training status",
  "Attendance %",
  "Result",
  "Score %",
  "Grade",
  "Certified",
  "Certificate name",
] as const;

export type AssessmentExcelHeader = (typeof ASSESSMENT_EXCEL_HEADERS)[number];

/** Without these columns a file cannot be read; the others may be left out. */
const REQUIRED_HEADERS: AssessmentExcelHeader[] = ["Training status", "Attendance %", "Result", "Score %", "Certified"];

export type AssessmentExcelRow = {
  candidateId: string;
  entry: AssessmentEntry;
  learnerName: string;
  /** What is wrong with this row, in words. The cell concerned is left blank, never guessed. */
  problems: string[];
  rowNumber: number;
  sidhCandidateId: string;
};

export type AssessmentExcelLearner = {
  candidateId: string;
  candidateName: string | null;
  entry: AssessmentEntry;
  sidhCandidateId: string | null;
};

export type AssessmentExcelApplyResult<T extends AssessmentExcelLearner> = {
  applied: number;
  /** One line per problem, each naming the Excel row and the learner. */
  problems: string[];
  rows: T[];
};

export function extractSidhResponseMessage(responseBody: unknown) {
  if (typeof responseBody === "string" && responseBody.trim()) {
    return responseBody.trim();
  }

  if (responseBody && typeof responseBody === "object") {
    const record = responseBody as Record<string, unknown>;
    for (const key of ["message", "Message", "error", "errorMessage"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }

  return "SIDH accepted the assessment data";
}

export function formatSidhLifecycleLabel(remoteStatus?: string | null) {
  const normalized = remoteStatus?.trim().toLowerCase() ?? "";
  if (normalized === "assessed") {
    return "Assessed / Placement-ready";
  }
  if (normalized === "certified") {
    return "Certified";
  }
  if (normalized === "cancelled") {
    return "Cancelled on SIDH";
  }
  if (normalized === "active") {
    return "Active on SIDH";
  }
  return remoteStatus?.trim() || null;
}

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replace(/[%]/g, " percent ").replace(/[^a-z0-9]+/g, "");
}

function readCell<Value extends string>(text: string, label: string, options: Record<string, Value>, problems: string[], expected: string): Value | "" {
  if (!text) {
    return "";
  }
  const value = options[text.toLowerCase().replace(/[\s_-]+/g, "")];
  if (value === undefined) {
    problems.push(`${label} "${text}" is not ${expected}`);
    return "";
  }
  return value;
}

function readPercentageCell(text: string, label: string, problems: string[]) {
  const value = text.replace(/%$/, "").trim();
  if (!value) {
    return "";
  }
  if (readWholePercentage(value) === null) {
    problems.push(`${label} "${text}" must be a whole number from 0 to 100`);
    return "";
  }
  return String(Number(value));
}

const TRAINING_STATUSES = { complete: "completed", completed: "completed", dropout: "dropout", droppedout: "dropout" } as const;
const RESULTS = { fail: "Fail", failed: "Fail", pass: "Pass", passed: "Pass" } as const;
const YES_NO = { n: "no", no: "no", y: "yes", yes: "yes" } as const;

/** Reads the rows of an assessment sheet. Blank cells stay blank; anything not understood is named. */
export function parseAssessmentExcelObjects(rows: Array<Record<string, unknown>>, firstRowNumber = 2): AssessmentExcelRow[] {
  const headers = new Set(rows.flatMap((row) => Object.keys(row)).map(normalizeHeader));
  const missing = rows.length > 0 ? REQUIRED_HEADERS.filter((header) => !headers.has(normalizeHeader(header))) : [];
  if (missing.length > 0) {
    throw new Error(`The file has no column ${missing.map((header) => `"${header}"`).join(", ")}. Download the Excel from this page and fill that one in.`);
  }

  return rows.map((row, index) => {
    const cells = new Map(Object.entries(row).map(([key, value]) => [normalizeHeader(key), String(value ?? "").trim()]));
    const get = (header: AssessmentExcelHeader) => cells.get(normalizeHeader(header)) ?? "";
    const problems: string[] = [];

    return {
      candidateId: get("Candidate ID"),
      entry: {
        attendance: readPercentageCell(get("Attendance %"), "Attendance", problems),
        certificateName: get("Certificate name"),
        certified: readCell(get("Certified"), "Certified", YES_NO, problems, "Yes or No"),
        grade: get("Grade"),
        result: readCell(get("Result"), "Result", RESULTS, problems, "Pass or Fail"),
        score: readPercentageCell(get("Score %"), "Score", problems),
        trainingStatus: readCell(get("Training status"), "Training status", TRAINING_STATUSES, problems, "completed or dropout"),
      },
      learnerName: get("Learner name"),
      problems,
      rowNumber: firstRowNumber + index,
      sidhCandidateId: get("SIDH Candidate ID"),
    };
  });
}

/** Puts the sheet's values on the learners they belong to, and says which rows could not be used. */
export function applyAssessmentExcelRows<T extends AssessmentExcelLearner>(learners: T[], excelRows: AssessmentExcelRow[]): AssessmentExcelApplyResult<T> {
  const byCandidateId = new Map(learners.map((learner) => [learner.candidateId.toLowerCase(), learner]));
  const bySidhId = new Map(learners.filter((learner) => learner.sidhCandidateId).map((learner) => [learner.sidhCandidateId!.toLowerCase(), learner]));
  const updates = new Map<string, AssessmentExcelRow>();
  const problems: string[] = [];

  for (const row of excelRows) {
    const name = row.learnerName || row.sidhCandidateId || row.candidateId || "no learner ID";
    const label = `Row ${row.rowNumber} (${name})`;
    const byId = row.candidateId ? byCandidateId.get(row.candidateId.toLowerCase()) : undefined;
    const bySidh = row.sidhCandidateId ? bySidhId.get(row.sidhCandidateId.toLowerCase()) : undefined;
    const learner = byId ?? bySidh;

    if (!learner) {
      problems.push(`${label}: this learner is not enrolled in this batch, so the row was not used`);
      continue;
    }
    // Both IDs are given but belong to different people, or one of them to nobody here.
    if ((row.candidateId && row.sidhCandidateId && byId !== bySidh)) {
      problems.push(`${label}: Candidate ID and SIDH Candidate ID do not belong to the same learner, so the row was not used`);
      continue;
    }
    if (updates.has(learner.candidateId)) {
      problems.push(`${label}: this learner is already in row ${updates.get(learner.candidateId)!.rowNumber}, so the row was not used`);
      continue;
    }
    updates.set(learner.candidateId, row);
    problems.push(...row.problems.map((problem) => `${label}: ${problem}`));
  }

  return {
    applied: updates.size,
    problems,
    rows: learners.map((learner) => {
      const row = updates.get(learner.candidateId);
      return row ? { ...learner, entry: { ...row.entry, certificateName: row.entry.certificateName || learner.entry.certificateName } } : learner;
    }),
  };
}
