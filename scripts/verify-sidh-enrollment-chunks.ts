import { loadEnvConfig } from "@next/env";
import mongoose from "mongoose";

loadEnvConfig(process.cwd());

import { getEnv } from "@/lib/server/env";
import { connectToDatabase } from "@/lib/server/mongodb";
import { BatchModel } from "@/lib/server/models/batch";
import { SidhApiTransactionModel } from "@/lib/server/models/sidh-api-transaction";
import { describeEnrollmentRosterWait } from "@/lib/server/services/batches";

type EnrollmentTransaction = {
  attemptId?: string | null;
  createdAt?: Date;
  requestPayload?: { batchId?: unknown; candidateIds?: unknown };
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

  const sidhBatchIds = [...new Set(transactions.map((transaction) => String(transaction.requestPayload?.batchId ?? "")).filter(Boolean))];
  const batches = sidhBatchIds.length
    ? ((await BatchModel.find({ sidhBatchId: { $in: sidhBatchIds } }).select({ batchSize: 1, sidhBatchId: 1 }).lean()) as Array<{
        batchSize?: number;
        sidhBatchId?: string | null;
      }>)
    : [];
  const batchSizeBySidhId = new Map(batches.map((batch) => [String(batch.sidhBatchId), batch.batchSize ?? 80]));

  const mismatched = transactions.filter((transaction) => {
    const candidateCount = readCandidateIds(transaction.requestPayload).length;
    const expectedSize = batchSizeBySidhId.get(String(transaction.requestPayload?.batchId ?? ""));
    return expectedSize != null && candidateCount !== expectedSize;
  });

  return {
    mismatchedCount: mismatched.length,
    mismatchedTransactionIds: mismatched.map((transaction) => transaction.transactionId).filter(Boolean),
    recent: transactions.map((transaction) => {
      const candidateIds = readCandidateIds(transaction.requestPayload);
      const expectedSize = batchSizeBySidhId.get(String(transaction.requestPayload?.batchId ?? "")) ?? null;
      return {
        attemptId: transaction.attemptId ?? null,
        candidateCount: candidateIds.length,
        createdAt: transaction.createdAt ?? null,
        expectedSize,
        matchesBatchSize: expectedSize == null ? null : candidateIds.length === expectedSize,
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

  const report: Record<string, unknown> = {
    enrollmentRule: "one request matching batch size",
    mode: offline ? "offline" : "database",
    sampleWaitMessage: describeEnrollmentRosterWait(80, 30),
  };

  if (offline) {
    if (report.sampleWaitMessage !== "SIDH requires exactly 80 learners in one enrollment. This batch has 30.") {
      throw new Error(`Unexpected wait message: ${String(report.sampleWaitMessage)}`);
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  await connectToDatabase();
  const env = getEnv();
  const transactions = await inspectRecentEnrollmentTransactions(limit);

  report.sidhEnv = env.SIDH_ENV;
  report.transactions = transactions;
  if (transactions.mismatchedCount > 0) {
    report.warning = `Found ${transactions.mismatchedCount} enrollment request(s) whose candidate count does not match the SIDH batch size. New pushes must send the full roster in one request.`;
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
