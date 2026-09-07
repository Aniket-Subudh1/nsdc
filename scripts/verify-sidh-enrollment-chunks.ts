import { loadEnvConfig } from "@next/env";
import mongoose from "mongoose";

import { getEnv } from "@/lib/server/env";
import { connectToDatabase } from "@/lib/server/mongodb";
import { SidhApiTransactionModel } from "@/lib/server/models/sidh-api-transaction";
import { chunkSidhEnrollmentItems, SIDH_ENROLLMENT_CHUNK_SIZE } from "@/lib/server/services/batches";

loadEnvConfig(process.cwd());

type EnrollmentTransaction = {
  attemptId?: string | null;
  createdAt?: Date;
  requestPayload?: { candidateIds?: unknown };
  responsePayload?: unknown;
  responseStatus?: number | null;
  success?: boolean;
  syncJobId?: string | null;
  transactionId?: string;
};

function readCandidateIds(payload: EnrollmentTransaction["requestPayload"]) {
  return Array.isArray(payload?.candidateIds) ? payload.candidateIds.map((value) => String(value)) : [];
}

function parseLimit(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

async function inspectRecentEnrollmentTransactions(limit: number) {
  const transactions = (await SidhApiTransactionModel.find({
    operation: "batch.enroll_candidate",
  })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean()) as EnrollmentTransaction[];

  const oversized = transactions.filter((transaction) => readCandidateIds(transaction.requestPayload).length > SIDH_ENROLLMENT_CHUNK_SIZE);

  return {
    oversizedCount: oversized.length,
    oversizedTransactionIds: oversized.map((transaction) => transaction.transactionId).filter(Boolean),
    recent: transactions.map((transaction) => {
      const candidateIds = readCandidateIds(transaction.requestPayload);
      return {
        attemptId: transaction.attemptId ?? null,
        candidateCount: candidateIds.length,
        createdAt: transaction.createdAt ?? null,
        exceedsChunkLimit: candidateIds.length > SIDH_ENROLLMENT_CHUNK_SIZE,
        responsePayload: transaction.responsePayload ?? null,
        responseStatus: transaction.responseStatus ?? null,
        success: Boolean(transaction.success),
        syncJobId: transaction.syncJobId ?? null,
        transactionId: transaction.transactionId ?? null,
      };
    }),
    reviewedCount: transactions.length,
  };
}

async function main() {
  const offline = process.argv.includes("--offline");
  const limit = parseLimit(process.argv.find((argument) => argument.startsWith("--limit="))?.split("=")[1], 50);
  const sampleIds = Array.from({ length: 30 }, (_, index) => `CAN_${String(index + 1).padStart(3, "0")}`);
  const chunkSizes = chunkSidhEnrollmentItems(sampleIds).map((chunk) => chunk.length);

  if (chunkSizes.join(",") !== "12,12,6") {
    throw new Error(`Expected 12+12+6 enrollment chunks, received ${chunkSizes.join("+")}`);
  }

  const report: Record<string, unknown> = {
    chunkPlan: chunkSizes,
    chunkSize: SIDH_ENROLLMENT_CHUNK_SIZE,
    mode: offline ? "offline" : "database",
    sampleSize: sampleIds.length,
  };

  if (offline) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  await connectToDatabase();
  const env = getEnv();
  const transactions = await inspectRecentEnrollmentTransactions(limit);

  report.sidhEnv = env.SIDH_ENV;
  report.transactions = transactions;
  if (transactions.oversizedCount > 0) {
    report.warning = `Found ${transactions.oversizedCount} historical enrollment request(s) larger than ${SIDH_ENROLLMENT_CHUNK_SIZE} candidate IDs. New pushes must stay at or below that limit.`;
  }

  console.log(JSON.stringify(report, null, 2));
}

void main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });
