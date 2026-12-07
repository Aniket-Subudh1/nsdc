export const CANDIDATE_NAME_PREFIX_OPTIONS = ["Mr", "Mrs", "Ms", "Mx"] as const;
export const CANDIDATE_GENDER_OPTIONS = ["Male", "Female", "Transgender"] as const;
/** Default learner programs. Admins can add more; on the server use listLearnerProgramNames for the full list. */
export const CANDIDATE_PROGRAM_OPTIONS = [
  "NSQF School",
  "Fee-Based",
  "CSR",
  "SFS - Skill for Success",
  "ITI",
  "Diploma",
  "Farmer",
  "Farmer - Upskilling",
] as const;

export type CandidateNamePrefix = (typeof CANDIDATE_NAME_PREFIX_OPTIONS)[number];
export type CandidateGender = (typeof CANDIDATE_GENDER_OPTIONS)[number];

export function normalizeCandidateNamePrefix(value: unknown) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return "";
  }

  const match = CANDIDATE_NAME_PREFIX_OPTIONS.find((option) => option.toLowerCase() === trimmed.toLowerCase());
  return match ?? trimmed;
}

export function normalizeCandidateGender(value: unknown) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return "";
  }

  const match = CANDIDATE_GENDER_OPTIONS.find((option) => option.toLowerCase() === trimmed.toLowerCase());
  return match ?? trimmed;
}

export function normalizeCandidateProgram(value: unknown) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return "";
  }

  const match = CANDIDATE_PROGRAM_OPTIONS.find((option) => option.toLowerCase() === trimmed.toLowerCase());
  return match ?? trimmed;
}

/** Finds a program in the list, ignoring case and extra spaces. Returns the name as saved in the list, or null. */
export function matchLearnerProgram(value: unknown, programs: readonly string[]): string | null {
  const key = String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return programs.find((program) => program.toLowerCase() === key) ?? null;
}

/** A learner's saved program, or null when it is blank or a Master Data program ID (prg_...). */
export function toCandidateProgram(value: unknown): string | null {
  const normalized = normalizeCandidateProgram(value);
  return !normalized || normalized === "candidate_registration" || /^prg_[a-z0-9]+$/i.test(normalized) ? null : normalized;
}

export function getCandidateProgramLabel(programId?: string | null) {
  const trimmed = String(programId ?? "").trim();
  if (!trimmed || trimmed === "candidate_registration") {
    return "";
  }

  return normalizeCandidateProgram(trimmed);
}

export const CANDIDATE_NAME_PREFIX_ERROR = `Name prefix must be one of: ${CANDIDATE_NAME_PREFIX_OPTIONS.join(", ")}`;
export const CANDIDATE_GENDER_ERROR = `Gender must be one of: ${CANDIDATE_GENDER_OPTIONS.join(", ")}`;

export function buildCandidateProgramError(programs: readonly string[]) {
  return `Program must be one of: ${programs.join(", ")}`;
}
