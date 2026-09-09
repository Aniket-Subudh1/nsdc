import { loadEnvConfig } from "@next/env";

import { backfillCompletedTrainingStatus } from "../lib/server/services/completed-course-learners";

const EXPLICIT_COMPLETED_CANDIDATE_IDS = [
  "cand_5a34eb5d158c4e56",
  "cand_427429d16a3f465e",
  "cand_6d539d8f9e0b40e5",
  "cand_13437a5f106944e3",
];

async function main() {
  loadEnvConfig(process.cwd());

  const result = await backfillCompletedTrainingStatus(EXPLICIT_COMPLETED_CANDIDATE_IDS);

  console.log(
    `Scanned ${result.scanned} finished-course learners. Updated ${result.updated} profiles to completed. Inserted ${result.historyInserted} history rows.`,
  );
  if (result.candidateIds.length > 0) {
    console.log(result.candidateIds.join("\n"));
  }
}

void main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
