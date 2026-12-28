/**
 * A certificate is about 1.2 MB and the server holds a whole zip in memory, so one zip is kept to
 * this many learners. The screen asks for one part after another.
 */
export const MAX_CERTIFICATES_PER_ZIP = 100;

/** The file inside the zip that names everyone whose certificate is missing from it. */
export const MISSING_CERTIFICATES_FILE = "NOT DOWNLOADED.txt";

export type CertificateFailure = { message: string; sidhCandidateId: string };

const MAX_REASONS = 3;
const MAX_REASON_LENGTH = 120;

/** Who is missing and why, small enough for a response header: the body is the zip itself. */
export function packCertificateFailures(failures: CertificateFailure[]) {
  const idsByReason = new Map<string, string[]>();
  for (const failure of failures) {
    const message = failure.message.slice(0, MAX_REASON_LENGTH);
    const reason = idsByReason.has(message) || idsByReason.size < MAX_REASONS ? message : `See "${MISSING_CERTIFICATES_FILE}" in the zip for the reason`;
    idsByReason.set(reason, [...(idsByReason.get(reason) ?? []), failure.sidhCandidateId]);
  }
  return encodeURIComponent(JSON.stringify([...idsByReason].map(([reason, ids]) => [reason, ids.join(".")])));
}

export function unpackCertificateFailures(header: string | null): CertificateFailure[] {
  if (!header) {
    return [];
  }
  const groups = JSON.parse(decodeURIComponent(header)) as Array<[string, string]>;
  return groups.flatMap(([message, ids]) => ids.split(".").map((sidhCandidateId) => ({ message, sidhCandidateId })));
}
