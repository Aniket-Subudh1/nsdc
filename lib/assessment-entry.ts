/**
 * One learner's assessment as a person fills it in, and the rules it must meet before it may go to
 * NSDC_SIDH. The screen, the Excel upload and the server all use these, so they cannot disagree.
 */
export type AssessmentEntry = {
  attendance: string;
  certificateName: string;
  certified: "" | "no" | "yes";
  /** Follows the score until someone enters another one. Left blank, the score decides when it is sent. */
  grade: string;
  result: "" | "Fail" | "Pass";
  score: string;
  /** SIDH takes only these two; a learner still in training cannot be assessed. */
  trainingStatus: "" | "completed" | "dropout";
};

export const EMPTY_ASSESSMENT_ENTRY: AssessmentEntry = {
  attendance: "",
  certificateName: "",
  certified: "",
  grade: "",
  result: "",
  score: "",
  trainingStatus: "",
};

/** Editable starting values for a new assessment entry. */
export const USUAL_ASSESSMENT_ENTRY: AssessmentEntry = {
  ...EMPTY_ASSESSMENT_ENTRY,
  attendance: "100",
  certified: "yes",
  grade: "A",
  result: "Pass",
  score: "100",
  trainingStatus: "completed",
};

export function gradeFromPercentage(percentage: number) {
  if (percentage >= 80) return "A";
  if (percentage >= 60) return "B";
  if (percentage >= 40) return "C";
  return "D";
}

/** The number when the text is a whole number from 0 to 100, else null. */
export function readWholePercentage(value: string) {
  const text = value.trim();
  if (!/^\d{1,3}$/.test(text)) {
    return null;
  }
  const number = Number(text);
  return number <= 100 ? number : null;
}

function describePercentageProblem(label: string, value: string) {
  if (!value.trim()) {
    return `${label} is empty`;
  }
  return readWholePercentage(value) === null ? `${label} "${value.trim()}" must be a whole number from 0 to 100` : null;
}

const gradeOfScore = (score: string) => {
  const percentage = readWholePercentage(score);
  return percentage === null ? "" : gradeFromPercentage(percentage);
};

/** The server compares with these two, to say what came in instead. */
export const NO_TRAINING_STATUS = "training status is empty";
export const NO_RESULT = "result is empty";

/** What still has to be filled in or corrected for this learner. Empty when it can be sent. */
export function listAssessmentEntryProblems(entry: AssessmentEntry): string[] {
  const problems: Array<string | null> = [
    entry.trainingStatus ? null : NO_TRAINING_STATUS,
    describePercentageProblem("attendance", entry.attendance),
    entry.result ? null : NO_RESULT,
    describePercentageProblem("score", entry.score),
    entry.certified ? null : "certified (yes or no) is empty",
    entry.certificateName.trim() ? null : "name of the certificate is empty",
  ];

  if (entry.trainingStatus === "dropout" && entry.result === "Pass") {
    problems.push("a learner who left cannot have Pass");
  }
  if (entry.certified === "yes" && entry.result === "Fail") {
    problems.push("a learner with Fail cannot be certified");
  }
  return problems.filter((problem): problem is string => problem !== null);
}

/**
 * Applies a change and what follows from it by definition: a dropout has not passed, and someone who
 * has not passed is not certified. Choosing Pass suggests Certified, but only while it is blank.
 * The grade follows the score unless someone gave another grade.
 */
export function updateAssessmentEntry(entry: AssessmentEntry, change: Partial<AssessmentEntry>): AssessmentEntry {
  const next = { ...entry, ...change };
  if (change.trainingStatus === "dropout") {
    next.result = "Fail";
  }
  if (next.result === "Fail" && (change.result === "Fail" || change.trainingStatus === "dropout")) {
    next.certified = "no";
  }
  if (change.result === "Pass" && !entry.certified && change.certified === undefined) {
    next.certified = "yes";
  }
  if (change.score !== undefined && change.grade === undefined && entry.grade.trim() === gradeOfScore(entry.score)) {
    next.grade = gradeOfScore(next.score);
  }
  return next;
}

/** A learner whose attendance or score was entered for them alone keeps it; everyone else has the batch's number. */
export type WithOwnNumbers = { entry: AssessmentEntry; own: { attendance: boolean; score: boolean } };

export function applyBatchNumber<T extends WithOwnNumbers>(rows: T[], name: "attendance" | "score", value: string): T[] {
  return rows.map((row) => (row.own[name] ? row : { ...row, entry: updateAssessmentEntry(row.entry, { [name]: value }) }));
}

/** Notes which numbers now belong to this learner alone. An emptied box follows the batch's number again. */
export function markOwnNumbers<T extends WithOwnNumbers>(row: T, change: Partial<AssessmentEntry>): T {
  const own = { ...row.own };
  for (const name of ["attendance", "score"] as const) {
    if (change[name] !== undefined) {
      own[name] = change[name].trim() !== "";
    }
  }
  return { ...row, own };
}

export type AssessmentTotals = { certified: number; dropout: number; fail: number; highestAttendance: number; lowestAttendance: number; pass: number };

/** The numbers a person confirms before sending. Only call it with complete entries. */
export function summarizeAssessmentEntries(entries: AssessmentEntry[]): AssessmentTotals {
  const attendance = entries.map((entry) => readWholePercentage(entry.attendance) ?? 0);
  return {
    certified: entries.filter((entry) => entry.certified === "yes").length,
    dropout: entries.filter((entry) => entry.trainingStatus === "dropout").length,
    fail: entries.filter((entry) => entry.result === "Fail").length,
    highestAttendance: attendance.length ? Math.max(...attendance) : 0,
    lowestAttendance: attendance.length ? Math.min(...attendance) : 0,
    pass: entries.filter((entry) => entry.result === "Pass").length,
  };
}
