import { matchLearnerProgram } from "@/lib/candidate-field-options";
import { buildCacheKey, buildCacheScope, cachedJson, resolveCacheTtlSeconds } from "@/lib/server/cache/redis-cache";
import { connectToDatabase } from "@/lib/server/mongodb";
import { BatchCandidateModel } from "@/lib/server/models/batch-candidate";
import { BatchModel } from "@/lib/server/models/batch";
import { CandidateModel } from "@/lib/server/models/candidate";
import { CourseModel } from "@/lib/server/models/course";
import { ProgramModel } from "@/lib/server/models/program";
import { SectorModel } from "@/lib/server/models/sector";
import { TrainingCenterModel } from "@/lib/server/models/training-center";
import { ApiError } from "@/lib/server/http";
import { listLearnerProgramNames } from "@/lib/server/services/learner-programs";
import { type AuthSession } from "@/lib/server/services/session";

export type EnrollmentAnalyticsFilters = {
  financialYear?: string; // "2024-25" or "all"
  district?: string;
  sectorId?: string;
  /** Learner program label (e.g. "Farmer") or OTHER_LEARNER_PROGRAM.programId. */
  programId?: string;
  centerId?: string;
};

export type DistrictSummaryRow = {
  district: string;
  enrolled: number;
  synced: number;
  batchSize: number;
  batches: number;
};

export type DistrictTrendRow = {
  district: string;
  years: Record<string, { enrolled: number; synced: number }>;
  total: number;
};

export type SectorwiseRow = {
  sectorId: string;
  sectorName: string;
  enrolled: number;
  synced: number;
  batchSize: number;
  courseCount: number;
};

export type CoursewiseRow = {
  courseId: string;
  courseName: string;
  sectorName: string;
  enrolled: number;
  synced: number;
  batchSize: number;
  batches: number;
};

export type CenterwiseRow = {
  centerId: string;
  centerName: string;
  district: string;
  state: string;
  enrolled: number;
  synced: number;
  batchSize: number;
  batches: number;
};

export type ProgramwiseRow = {
  programId: string;
  programName: string;
  enrolled: number;
  synced: number;
  batches: number;
};

export type EnrollmentAnalyticsData = {
  availableFinancialYears: string[];
  availableDistricts: string[];
  availableSectors: Array<{ sectorId: string; sectorName: string }>;
  availablePrograms: Array<{ programId: string; programName: string }>;
  districtSummary: DistrictSummaryRow[];
  districtTrend: DistrictTrendRow[];
  sectorwise: SectorwiseRow[];
  coursewise: CoursewiseRow[];
  centerwise: CenterwiseRow[];
  programwise: ProgramwiseRow[];
  totalEnrolled: number;
  totalSynced: number;
  totalBatchSize: number;
  /** Seats taken in the matching batches by learners of any program. */
  totalOccupied: number;
  asOf: string;
};

export const OTHER_LEARNER_PROGRAM = {
  programId: "other",
  programName: "Other / not set",
} as const;

type EnrollmentCounts = { enrolled: number; synced: number };

type BatchProgramEnrollmentRow = {
  _id: { batchId: string; programId: string | null };
  enrolled: number;
  synced: number;
};

function resolveLearnerProgramId(
  programId: string | null,
  masterProgramNameById: Map<string, string>,
  programs: readonly string[],
) {
  const id = String(programId ?? "").trim();
  return matchLearnerProgram(masterProgramNameById.get(id) ?? id, programs) ?? OTHER_LEARNER_PROGRAM.programId;
}

/**
 * Counts enrollments per batch and learner program. The program saved on the enrollment wins, so a learner
 * who later moves to another program keeps their earlier batches under the program they were in at the time.
 */
export async function loadEnrollmentsByBatchAndProgram(batchIds: string[], programs: readonly string[]) {
  const enrollmentsByBatch = new Map<string, Map<string, EnrollmentCounts>>();
  if (batchIds.length === 0) {
    return enrollmentsByBatch;
  }

  const rows = await BatchCandidateModel.aggregate<BatchProgramEnrollmentRow>([
    {
      $match: {
        batchId: { $in: batchIds },
        enrollmentStatus: { $ne: "cancelled" },
      },
    },
    {
      $lookup: {
        from: CandidateModel.collection.name,
        localField: "candidateId",
        foreignField: "candidateId",
        as: "candidate",
      },
    },
    {
      $group: {
        _id: {
          batchId: "$batchId",
          programId: { $ifNull: ["$programId", { $arrayElemAt: ["$candidate.programId", 0] }] },
        },
        enrolled: { $sum: 1 },
        synced: {
          $sum: { $cond: [{ $eq: ["$enrollmentStatus", "synced"] }, 1, 0] },
        },
      },
    },
  ]);

  // Learners linked before the popup used learner programs carry a Master Data program ID instead of a label.
  const unresolvedProgramIds = [
    ...new Set(
      rows
        .map((row) => String(row._id.programId ?? "").trim())
        .filter((id) => id && !matchLearnerProgram(id, programs)),
    ),
  ];
  const masterPrograms =
    unresolvedProgramIds.length > 0
      ? await ProgramModel.find({ programId: { $in: unresolvedProgramIds } })
          .select({ programId: 1, name: 1 })
          .lean()
      : [];
  const masterProgramNameById = new Map(masterPrograms.map((program) => [program.programId, program.name]));

  for (const row of rows) {
    const programId = resolveLearnerProgramId(row._id.programId, masterProgramNameById, programs);
    const byProgram = enrollmentsByBatch.get(row._id.batchId) ?? new Map<string, EnrollmentCounts>();
    const existing = byProgram.get(programId) ?? { enrolled: 0, synced: 0 };
    byProgram.set(programId, {
      enrolled: existing.enrolled + row.enrolled,
      synced: existing.synced + row.synced,
    });
    enrollmentsByBatch.set(row._id.batchId, byProgram);
  }

  return enrollmentsByBatch;
}

export function sumEnrollments(byProgram: Map<string, EnrollmentCounts> | undefined, programId?: string): EnrollmentCounts {
  const total = { enrolled: 0, synced: 0 };
  for (const [key, counts] of byProgram ?? []) {
    if (!programId || key === programId) {
      total.enrolled += counts.enrolled;
      total.synced += counts.synced;
    }
  }
  return total;
}

function getBatchFinancialYear(date: Date): string {
  const month = date.getMonth() + 1;
  const year = date.getFullYear();
  if (month >= 4) {
    const nextYearShort = String(year + 1).slice(2);
    return `${year}-${nextYearShort}`;
  }
  const prevYear = year - 1;
  const currYearShort = String(year).slice(2);
  return `${prevYear}-${currYearShort}`;
}

function getFinancialYearDates(fy: string): { start: Date; end: Date } {
  const [startYearStr] = fy.split("-");
  const startYear = parseInt(startYearStr, 10);
  return {
    start: new Date(Date.UTC(startYear, 3, 1)), // April 1
    end: new Date(Date.UTC(startYear + 1, 2, 31, 23, 59, 59, 999)), // March 31
  };
}

function isSyntheticCenter(centerId: string): boolean {
  return centerId === "candidate_registration" || centerId.startsWith("candidate_center_");
}

export async function getDashboardEnrollmentAnalytics(
  actor: AuthSession,
  filters: EnrollmentAnalyticsFilters,
): Promise<EnrollmentAnalyticsData> {
  return cachedJson(
    buildCacheKey("dash:enrollment-analytics:v2", buildCacheScope(actor), filters),
    resolveCacheTtlSeconds("analytics"),
    () => computeDashboardEnrollmentAnalytics(actor, filters),
  );
}

export async function computeDashboardEnrollmentAnalytics(
  actor: AuthSession,
  filters: EnrollmentAnalyticsFilters,
): Promise<EnrollmentAnalyticsData> {
  await connectToDatabase();

  const isPlatformAdmin = actor.user.roles.includes("platform_admin");
  if (!isPlatformAdmin) {
    if (actor.user.centerIds.length === 0) {
      throw new ApiError(403, "FORBIDDEN", "No training center is given to you yet. Ask the admin");
    }
  }

  const baseBatchFilter: Record<string, unknown> = {
    status: { $ne: "cancelled" },
  };

  if (!isPlatformAdmin) {
    baseBatchFilter.centerId = { $in: actor.user.centerIds };
  }

  // Load all batches in scope for filter discovery + trend data
  const allBatches = await BatchModel.find(baseBatchFilter)
    .select({ batchId: 1, courseId: 1, centerId: 1, schemeId: 1, startDate: 1, batchSize: 1, status: 1 })
    .lean();

  // Build available financial years from batch start dates
  const fySet = new Set<string>();
  for (const batch of allBatches) {
    fySet.add(getBatchFinancialYear(new Date(batch.startDate)));
  }
  const availableFinancialYears = [...fySet].sort().reverse();

  // Load all referenced masters upfront
  const allCourseIds = [...new Set(allBatches.map((b) => b.courseId))];
  const allCenterIds = [
    ...new Set(allBatches.map((b) => b.centerId).filter((id) => !isSyntheticCenter(id))),
  ];

  const [programs, allCourses, allCenters] = await Promise.all([
    listLearnerProgramNames(),
    allCourseIds.length > 0
      ? CourseModel.find({ courseId: { $in: allCourseIds } })
          .select({ courseId: 1, courseName: 1, sectorId: 1 })
          .lean()
      : Promise.resolve([]),
    allCenterIds.length > 0
      ? TrainingCenterModel.find({ centerId: { $in: allCenterIds } })
          .select({ centerId: 1, centerName: 1, district: 1, state: 1 })
          .lean()
      : Promise.resolve([]),
  ]);

  const courseById = new Map(allCourses.map((c) => [c.courseId, c]));
  const centerById = new Map(allCenters.map((c) => [c.centerId, c]));

  const allSectorIds = [...new Set(allCourses.map((c) => c.sectorId))];

  const [allSectors, enrollmentsByBatch] = await Promise.all([
    allSectorIds.length > 0
      ? SectorModel.find({ sectorId: { $in: allSectorIds } })
          .select({ sectorId: 1, name: 1, code: 1 })
          .lean()
      : Promise.resolve([]),
    loadEnrollmentsByBatchAndProgram(allBatches.map((b) => b.batchId), programs),
  ]);

  const sectorById = new Map(allSectors.map((s) => [s.sectorId, s]));

  // Build available filter options
  const availableDistricts = [
    ...new Set(allCenters.map((c) => c.district).filter(Boolean)),
  ].sort();
  const availableSectors = allSectors
    .map((s) => ({ sectorId: s.sectorId, sectorName: s.name }))
    .sort((a, b) => a.sectorName.localeCompare(b.sectorName));
  const hasOtherProgramLearners = [...enrollmentsByBatch.values()].some((byProgram) =>
    byProgram.has(OTHER_LEARNER_PROGRAM.programId),
  );
  const availablePrograms: Array<{ programId: string; programName: string }> = [
    ...programs.map((program) => ({ programId: program, programName: program })),
    ...(hasOtherProgramLearners ? [{ ...OTHER_LEARNER_PROGRAM }] : []),
  ];

  // Counts for a batch, limited to the selected program's learners when the program filter is on
  const countEnrollments = (batchId: string) => sumEnrollments(enrollmentsByBatch.get(batchId), filters.programId);

  // Everything except the financial year, which the trend ignores so it can compare years
  const trendBatches = allBatches.filter((batch) => {
    if (filters.centerId && batch.centerId !== filters.centerId) return false;
    if (filters.sectorId && courseById.get(batch.courseId)?.sectorId !== filters.sectorId) return false;
    if (filters.district && centerById.get(batch.centerId)?.district !== filters.district) return false;
    if (filters.programId && countEnrollments(batch.batchId).enrolled === 0) return false;
    return true;
  });

  let filteredBatches = trendBatches;
  if (filters.financialYear && filters.financialYear !== "all") {
    const { start, end } = getFinancialYearDates(filters.financialYear);
    filteredBatches = trendBatches.filter((b) => {
      const d = new Date(b.startDate);
      return d >= start && d <= end;
    });
  }

  if (filteredBatches.length === 0) {
    return {
      availableFinancialYears,
      availableDistricts,
      availableSectors,
      availablePrograms,
      districtSummary: [],
      districtTrend: [],
      sectorwise: [],
      coursewise: [],
      centerwise: [],
      programwise: [],
      totalEnrolled: 0,
      totalSynced: 0,
      totalBatchSize: 0,
      totalOccupied: 0,
      asOf: new Date().toISOString(),
    };
  }

  // --- District Summary ---
  const districtMap = new Map<
    string,
    { enrolled: number; synced: number; batchSize: number; batches: number }
  >();
  for (const batch of filteredBatches) {
    const center = centerById.get(batch.centerId);
    const district = center?.district ?? "Unknown";
    const enrollment = countEnrollments(batch.batchId);
    const existing = districtMap.get(district) ?? { enrolled: 0, synced: 0, batchSize: 0, batches: 0 };
    districtMap.set(district, {
      enrolled: existing.enrolled + enrollment.enrolled,
      synced: existing.synced + enrollment.synced,
      batchSize: existing.batchSize + (batch.batchSize ?? 0),
      batches: existing.batches + 1,
    });
  }
  const districtSummary: DistrictSummaryRow[] = [...districtMap.entries()]
    .map(([district, stats]) => ({ district, ...stats }))
    .sort((a, b) => b.enrolled - a.enrolled);

  // --- District Trend (all FYs, applying non-FY filters) ---
  const districtYearMap = new Map<string, Map<string, { enrolled: number; synced: number }>>();

  for (const batch of trendBatches) {
    const center = centerById.get(batch.centerId);
    const district = center?.district ?? "Unknown";
    const fy = getBatchFinancialYear(new Date(batch.startDate));
    const enrollment = countEnrollments(batch.batchId);

    if (!districtYearMap.has(district)) {
      districtYearMap.set(district, new Map());
    }
    const yearMap = districtYearMap.get(district)!;
    const existing = yearMap.get(fy) ?? { enrolled: 0, synced: 0 };
    yearMap.set(fy, {
      enrolled: existing.enrolled + enrollment.enrolled,
      synced: existing.synced + enrollment.synced,
    });
  }

  const districtTrend: DistrictTrendRow[] = [...districtYearMap.entries()]
    .map(([district, yearMap]) => ({
      district,
      years: Object.fromEntries([...yearMap.entries()]),
      total: [...yearMap.values()].reduce((sum, v) => sum + v.enrolled, 0),
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 15);

  // --- Sector-wise ---
  const sectorMap = new Map<
    string,
    { sectorName: string; enrolled: number; synced: number; batchSize: number; courseIds: Set<string> }
  >();
  for (const batch of filteredBatches) {
    const course = courseById.get(batch.courseId);
    if (!course) continue;
    const sector = sectorById.get(course.sectorId);
    const sectorId = course.sectorId;
    const sectorName = sector?.name ?? "Unknown Sector";
    const enrollment = countEnrollments(batch.batchId);
    const existing = sectorMap.get(sectorId) ?? {
      sectorName,
      enrolled: 0,
      synced: 0,
      batchSize: 0,
      courseIds: new Set<string>(),
    };
    existing.enrolled += enrollment.enrolled;
    existing.synced += enrollment.synced;
    existing.batchSize += batch.batchSize ?? 0;
    existing.courseIds.add(course.courseId);
    sectorMap.set(sectorId, existing);
  }
  const sectorwise: SectorwiseRow[] = [...sectorMap.entries()]
    .map(([sectorId, stats]) => ({
      sectorId,
      sectorName: stats.sectorName,
      enrolled: stats.enrolled,
      synced: stats.synced,
      batchSize: stats.batchSize,
      courseCount: stats.courseIds.size,
    }))
    .sort((a, b) => b.enrolled - a.enrolled);

  // --- Course-wise ---
  const courseMap = new Map<
    string,
    { courseName: string; sectorName: string; enrolled: number; synced: number; batchSize: number; batches: number }
  >();
  for (const batch of filteredBatches) {
    const course = courseById.get(batch.courseId);
    if (!course) continue;
    const sector = sectorById.get(course.sectorId);
    const sectorName = sector?.name ?? "Unknown";
    const enrollment = countEnrollments(batch.batchId);
    const existing = courseMap.get(batch.courseId) ?? {
      courseName: course.courseName,
      sectorName,
      enrolled: 0,
      synced: 0,
      batchSize: 0,
      batches: 0,
    };
    existing.enrolled += enrollment.enrolled;
    existing.synced += enrollment.synced;
    existing.batchSize += batch.batchSize ?? 0;
    existing.batches += 1;
    courseMap.set(batch.courseId, existing);
  }
  const coursewise: CoursewiseRow[] = [...courseMap.entries()]
    .map(([courseId, stats]) => ({ courseId, ...stats }))
    .sort((a, b) => b.enrolled - a.enrolled);

  // --- Center-wise ---
  const centerMap = new Map<
    string,
    { centerName: string; district: string; state: string; enrolled: number; synced: number; batchSize: number; batches: number }
  >();
  for (const batch of filteredBatches) {
    const center = centerById.get(batch.centerId);
    const centerName = center?.centerName ?? "Added without a center";
    const district = center?.district ?? "—";
    const state = center?.state ?? "—";
    const enrollment = countEnrollments(batch.batchId);
    const existing = centerMap.get(batch.centerId) ?? {
      centerName,
      district,
      state,
      enrolled: 0,
      synced: 0,
      batchSize: 0,
      batches: 0,
    };
    existing.enrolled += enrollment.enrolled;
    existing.synced += enrollment.synced;
    existing.batchSize += batch.batchSize ?? 0;
    existing.batches += 1;
    centerMap.set(batch.centerId, existing);
  }
  const centerwise: CenterwiseRow[] = [...centerMap.entries()]
    .map(([centerId, stats]) => ({ centerId, ...stats }))
    .sort((a, b) => b.enrolled - a.enrolled);

  // --- Program-wise (by learner, so a batch with two programs is split between them) ---
  const programwise: ProgramwiseRow[] = availablePrograms
    .filter((program) => !filters.programId || program.programId === filters.programId)
    .map((program) => {
      const row = { ...program, enrolled: 0, synced: 0, batches: 0 };
      for (const batch of filteredBatches) {
        const counts = enrollmentsByBatch.get(batch.batchId)?.get(program.programId);
        if (counts) {
          row.enrolled += counts.enrolled;
          row.synced += counts.synced;
          row.batches += 1;
        }
      }
      return row;
    })
    .filter((row) => row.programId !== OTHER_LEARNER_PROGRAM.programId || row.enrolled > 0)
    .sort((a, b) => b.enrolled - a.enrolled);

  let totalEnrolled = 0;
  let totalSynced = 0;
  let totalBatchSize = 0;
  let totalOccupied = 0;
  for (const batch of filteredBatches) {
    const counts = countEnrollments(batch.batchId);
    totalEnrolled += counts.enrolled;
    totalSynced += counts.synced;
    totalBatchSize += batch.batchSize ?? 0;
    totalOccupied += sumEnrollments(enrollmentsByBatch.get(batch.batchId)).enrolled;
  }

  return {
    availableFinancialYears,
    availableDistricts,
    availableSectors,
    availablePrograms,
    districtSummary,
    districtTrend,
    sectorwise,
    coursewise,
    centerwise,
    programwise,
    totalEnrolled,
    totalSynced,
    totalBatchSize,
    totalOccupied,
    asOf: new Date().toISOString(),
  };
}
