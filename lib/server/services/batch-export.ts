import { resolveBatchSize } from "@/lib/batch-size";
import { ApiError } from "@/lib/server/http";
import { BatchModel } from "@/lib/server/models/batch";
import { BatchSyncStateModel } from "@/lib/server/models/batch-sync-state";
import { CourseModel } from "@/lib/server/models/course";
import { SchemeModel } from "@/lib/server/models/scheme";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import { connectToDatabase } from "@/lib/server/mongodb";
import { getPermissionsForRoles } from "@/lib/server/rbac";
import {
  loadEnrollmentsByBatchAndProgram,
  OTHER_LEARNER_PROGRAM,
  sumEnrollments,
} from "@/lib/server/services/enrollment-analytics";
import { listLearnerProgramNames } from "@/lib/server/services/learner-programs";
import { type AuthSession } from "@/lib/server/services/session";
import { workbookToArrayBuffer } from "@/lib/spreadsheet/excel-template";

const DATE_FORMAT = "dd/mm/yyyy";

const COLUMNS = [
  { header: "Batch Code", key: "batchCode", width: 24 },
  { header: "Batch Name", key: "batchName", width: 40 },
  { header: "SIDH Batch ID", key: "sidhBatchId", width: 18 },
  { header: "Course", key: "course", width: 40 },
  { header: "SIDH Course ID", key: "sidhCourseId", width: 20 },
  { header: "Program", key: "program", width: 32 },
  { header: "Training Center", key: "center", width: 36 },
  { header: "District", key: "district", width: 18 },
  { header: "Scheme", key: "scheme", width: 24 },
  { header: "Start Date", key: "startDate", width: 13 },
  { header: "End Date", key: "endDate", width: 13 },
  { header: "Assessment Date", key: "assessmentDate", width: 16 },
  { header: "Timing", key: "timing", width: 15 },
  { header: "Batch Size", key: "batchSize", width: 11 },
  { header: "Enrolled", key: "enrolled", width: 11 },
  { header: "Seats Left", key: "seatsLeft", width: 11 },
  { header: "Learners Synced to SIDH", key: "synced", width: 24 },
  { header: "Batch Status", key: "status", width: 14 },
  { header: "SIDH Sync Status", key: "syncStatus", width: 18 },
] as const;

function toLabel(value: string) {
  const text = value.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Excel list of every batch the user can see, whatever filter is on screen. */
export async function exportBatches(actor: AuthSession) {
  await connectToDatabase();
  if (!getPermissionsForRoles(actor.user.roles).includes("batches:read")) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to batches");
  }

  const batches = await BatchModel.find(
    actor.user.roles.includes("platform_admin") ? {} : { centerId: { $in: actor.user.centerIds } },
  )
    .sort({ createdAt: -1 })
    .lean();
  const batchIds = batches.map((batch) => batch.batchId);

  const [courses, centers, schemes, syncStates, enrollmentsByBatch] = await Promise.all([
    CourseModel.find({ courseId: { $in: batches.map((batch) => batch.courseId) } })
      .select({ courseId: 1, courseName: 1, sidhCourseId: 1 })
      .lean(),
    TrainingCenterModel.find({ centerId: { $in: batches.map((batch) => batch.centerId) } })
      .select({ centerId: 1, centerName: 1, district: 1 })
      .lean(),
    SchemeModel.find({ schemeId: { $in: batches.map((batch) => batch.schemeId) } })
      .select({ schemeId: 1, name: 1 })
      .lean(),
    BatchSyncStateModel.find({ batchId: { $in: batchIds } })
      .select({ batchId: 1, sidhBatchId: 1, "batchSync.status": 1 })
      .lean(),
    listLearnerProgramNames().then((programs) => loadEnrollmentsByBatchAndProgram(batchIds, programs)),
  ]);
  const courseById = new Map(courses.map((course) => [course.courseId, course]));
  const centerById = new Map(centers.map((center) => [center.centerId, center]));
  const schemeById = new Map(schemes.map((scheme) => [scheme.schemeId, scheme]));
  const syncStateById = new Map(syncStates.map((state) => [state.batchId, state]));

  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Batches", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = COLUMNS.map((column) => ({ ...column }));
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
  for (const key of ["startDate", "endDate", "assessmentDate"]) {
    sheet.getColumn(key).numFmt = DATE_FORMAT;
  }

  for (const batch of batches) {
    const course = courseById.get(batch.courseId);
    const center = centerById.get(batch.centerId);
    const syncState = syncStateById.get(batch.batchId);
    const sidhBatchId = batch.sidhBatchId ?? syncState?.sidhBatchId ?? null;
    const syncStatus = syncState?.batchSync?.status ?? "not_synced";
    const byProgram = [...(enrollmentsByBatch.get(batch.batchId) ?? [])].sort(
      ([, left], [, right]) => right.enrolled - left.enrolled,
    );
    const { enrolled, synced } = sumEnrollments(enrollmentsByBatch.get(batch.batchId));
    const batchSize = resolveBatchSize(batch.batchSize);

    sheet.addRow({
      batchCode: batch.batchCode,
      batchName: batch.batchName ?? "",
      sidhBatchId: sidhBatchId ?? "",
      course: course?.courseName ?? "",
      sidhCourseId: course?.sidhCourseId ?? "",
      program: byProgram
        .map(([programId, counts]) => {
          const name = programId === OTHER_LEARNER_PROGRAM.programId ? OTHER_LEARNER_PROGRAM.programName : programId;
          return byProgram.length > 1 ? `${name} (${counts.enrolled})` : name;
        })
        .join(", "),
      center: center?.centerName ?? "",
      district: center?.district ?? "",
      scheme: schemeById.get(batch.schemeId)?.name ?? "",
      startDate: batch.startDate ?? null,
      endDate: batch.endDate ?? null,
      assessmentDate: batch.assessmentDate ?? null,
      timing: `${batch.startTime ?? "09:00"} - ${batch.endTime ?? "17:00"}`,
      batchSize,
      enrolled,
      seatsLeft: Math.max(0, batchSize - enrolled),
      synced,
      status: toLabel(batch.status),
      // Same wording as the batch screen for a batch marked synced without an ID.
      syncStatus: syncStatus === "synced" && !sidhBatchId ? "Missing SIDH ID" : toLabel(syncStatus),
    });
  }

  return workbookToArrayBuffer(workbook);
}
