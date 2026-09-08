import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const { connectToDatabase } = await import("@/lib/server/mongodb");
  const { BatchModel } = await import("@/lib/server/models/batch");
  const { BatchCandidateModel } = await import("@/lib/server/models/batch-candidate");
  const { BatchEnrollmentJobModel } = await import("@/lib/server/models/batch-enrollment-job");
  const { BatchSyncStateModel } = await import("@/lib/server/models/batch-sync-state");

  await connectToDatabase();

  const batch = await BatchModel.findOne({
    $or: [{ batchCode: "OF202609097359" }, { batchId: "bat_d5f030137ae54590" }],
  }).lean();

  if (!batch) {
    console.log(JSON.stringify({ error: "batch not found" }));
    return;
  }

  const [jobs, enrollmentBreakdown, syncState, batchTotals] = await Promise.all([
    BatchEnrollmentJobModel.find({ batchId: batch.batchId }).sort({ createdAt: -1 }).lean(),
    BatchCandidateModel.aggregate([
      { $match: { batchId: batch.batchId } },
      { $group: { _id: "$enrollmentStatus", count: { $sum: 1 } } },
    ]),
    BatchSyncStateModel.findOne({ batchId: batch.batchId }).lean(),
    BatchModel.aggregate([
      { $match: { status: { $ne: "cancelled" } } },
      {
        $group: {
          _id: null,
          batches: { $sum: 1 },
          capacity: { $sum: { $ifNull: ["$batchSize", 0] } },
          candidates: { $sum: { $ifNull: ["$candidateCount", 0] } },
        },
      },
    ]),
  ]);

  const enrollmentCounts = Object.fromEntries(enrollmentBreakdown.map((row) => [row._id, row.count]));

  console.log(
    JSON.stringify(
      {
        batch: {
          batchId: batch.batchId,
          batchCode: batch.batchCode,
          batchName: batch.batchName,
          batchSize: batch.batchSize,
          candidateCount: batch.candidateCount,
          status: batch.status,
          sidhBatchId: batch.sidhBatchId ?? null,
        },
        enrollmentCounts,
        enrollmentSync: syncState?.enrollmentSync ?? null,
        batchSync: {
          status: syncState?.batchSync?.status ?? null,
          sidhBatchId: syncState?.sidhBatchId ?? null,
          lastFailureCode: syncState?.batchSync?.lastFailureCode ?? null,
          lastFailureMessage: syncState?.batchSync?.lastFailureMessage ?? null,
        },
        jobs: jobs.map((job) => ({
          enrollmentJobId: job.enrollmentJobId,
          status: job.status,
          totalRows: job.totalRows,
          validRows: job.validRows,
          invalidRows: job.invalidRows,
          duplicateRows: job.duplicateRows,
          committedRows: job.committedRows,
          committedAt: job.committedAt,
          createdAt: job.createdAt,
        })),
        platformTotals: batchTotals[0] ?? null,
      },
      null,
      2,
    ),
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
