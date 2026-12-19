"use client";

import { startTransition, useEffect, useMemo, useState } from "react";

import { useRefreshableLoad } from "@/lib/client/use-refreshable-load";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconClipboardCheck,
  IconDownload,
  IconLoader2,
  IconRefresh,
  IconSend,
  IconUpload,
} from "@tabler/icons-react";
import { toast } from "sonner";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  applyAssessmentExcelRows,
  defaultAssessmentScores,
  extractSidhResponseMessage,
} from "@/lib/assessment-excel";
import { downloadAssessmentExcelWorkbook, parseAssessmentExcelFile } from "@/lib/assessment-excel-workbook";
import { apiFetch, ClientApiError } from "@/lib/client/api";
import { fetchAllPages } from "@/lib/client/use-api-swr";
import { toastSyncProblem } from "@/components/management/sync-problem-notice";
import { usePortalOptions } from "@/lib/client/use-portal-options";
import { cn } from "@/lib/utils";

type AssessmentUpdateManagerProps = {
  portal: "admin" | "training_partner";
};

type BatchListItem = {
  batchCode: string;
  batchId: string;
  batchName: string | null;
  candidateCount: number;
  courseId: string;
  sidhBatchId: string | null;
  syncState: {
    batchSync: { status: string };
  };
};

type PagedBatches = {
  items: BatchListItem[];
};

type CourseOption = {
  courseId: string;
  courseName: string;
};

type PagedCourses = {
  items: CourseOption[];
};

type AttendanceSummary = {
  assessmentEligibilityThreshold: number;
  batchId: string;
  candidates: Array<{
    attendancePercentage: number;
    candidateId: string;
    candidateName: string | null;
    eligibleForAssessment: boolean;
    enrollmentStatus: string;
    sidhCandidateId: string | null;
    trainingStatus: string | null;
  }>;
  totalSessions: number;
};

type SharedDefaults = {
  assessmentAgency: string;
  assessmentDataUploadedOn: string;
  assessorID: string;
  assessorName: string;
  certifyingAgency: string;
  certificationDate: string;
  certificationName: string;
};

type AssessmentSubmissionResult = {
  learners: Array<{
    candidateId: string;
    candidateName: string | null;
    sidhCandidateId: string | null;
  }>;
  message: string;
  submittedAt: string;
};

type CandidateAssessmentRow = {
  candidateId: string;
  candidateName: string | null;
  eligibleForAssessment: boolean;
  selected: boolean;
  sidhCandidateId: string | null;
  submittedAt?: string | null;
  assessmentDetails: {
    assessmentAgency: string;
    assessmentDataUploadedOn: string;
    assessmentPercentage: number;
    assessmentStatus: string;
    assessorID: string;
    assessorName: string;
    grade: string;
  };
  certificationDetails: {
    certificationDate: string;
    certificationName: string;
    certifyingAgency: string;
    isCertified: boolean;
  };
  trainingDetails: {
    attendance: number;
    trainingStatus: string;
  };
};

const portalContent = {
  admin: {
    description:
      "Submit training, assessment, and certification details to SIDH for enrolled learners in a synced batch.",
    heading: "Assessment Update",
  },
  training_partner: {
    description:
      "Record assessment results and certification details for your batch learners and push them to SIDH.",
    heading: "Assessment Update",
  },
} as const;

const ASSESSMENT_STATUS_OPTIONS = ["Pass", "Fail"] as const;
const TRAINING_STATUS_OPTIONS = ["completed", "ongoing", "dropout"] as const;

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function gradeFromPercentage(percentage: number) {
  if (percentage >= 80) return "A";
  if (percentage >= 60) return "B";
  if (percentage >= 40) return "C";
  return "D";
}

function applySharedDefaults(row: CandidateAssessmentRow, defaults: SharedDefaults): CandidateAssessmentRow {
  const assessmentPercentage = Number.isFinite(row.assessmentDetails.assessmentPercentage)
    ? row.assessmentDetails.assessmentPercentage
    : 0;
  const assessmentStatus = row.assessmentDetails.assessmentStatus;

  return {
    ...row,
    assessmentDetails: {
      ...row.assessmentDetails,
      assessmentAgency: defaults.assessmentAgency.trim() || row.assessmentDetails.assessmentAgency,
      assessmentDataUploadedOn: defaults.assessmentDataUploadedOn || row.assessmentDetails.assessmentDataUploadedOn,
      assessorID: defaults.assessorID.trim() || row.assessmentDetails.assessorID,
      assessorName: defaults.assessorName.trim() || row.assessmentDetails.assessorName,
      grade: row.assessmentDetails.grade.trim() || gradeFromPercentage(assessmentPercentage),
    },
    certificationDetails: {
      ...row.certificationDetails,
      certificationDate: defaults.certificationDate || row.certificationDetails.certificationDate,
      certificationName: defaults.certificationName.trim() || row.certificationDetails.certificationName,
      certifyingAgency: defaults.certifyingAgency.trim() || row.certificationDetails.certifyingAgency,
      isCertified: assessmentStatus === "Pass" ? true : row.certificationDetails.isCertified,
    },
  };
}

function FieldSelect({
  children,
  id,
  onChange,
  value,
}: {
  children: React.ReactNode;
  id: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <select
      id={id}
      className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-2 focus:ring-sky-100"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {children}
    </select>
  );
}

function RowField({
  children,
  htmlFor,
  label,
}: {
  children: React.ReactNode;
  htmlFor?: string;
  label: string;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </label>
      {children}
    </div>
  );
}

function buildRowFromSummary(
  candidate: AttendanceSummary["candidates"][number],
  defaults: SharedDefaults,
): CandidateAssessmentRow {
  const trainingStatus = candidate.trainingStatus ?? "completed";
  const isDropout = trainingStatus === "dropout";
  const scores = defaultAssessmentScores(isDropout);

  return {
    candidateId: candidate.candidateId,
    candidateName: candidate.candidateName,
    eligibleForAssessment: !isDropout,
    selected: !isDropout && Boolean(candidate.sidhCandidateId),
    sidhCandidateId: candidate.sidhCandidateId,
    submittedAt: null,
    trainingDetails: {
      attendance: scores.attendance,
      trainingStatus,
    },
    assessmentDetails: {
      assessmentAgency: defaults.assessmentAgency,
      assessmentDataUploadedOn: defaults.assessmentDataUploadedOn,
      assessmentPercentage: scores.score,
      assessmentStatus: scores.result,
      assessorID: defaults.assessorID,
      assessorName: defaults.assessorName,
      grade: scores.grade,
    },
    certificationDetails: {
      certificationDate: defaults.certificationDate,
      certificationName: defaults.certificationName,
      certifyingAgency: defaults.certifyingAgency,
      isCertified: scores.certified,
    },
  };
}

export default function AssessmentUpdateManager({ portal }: AssessmentUpdateManagerProps) {
  const content = portalContent[portal];
  const [batches, setBatches] = useState<BatchListItem[]>([]);
  const { courses: portalCourses } = usePortalOptions();
  const courses = useMemo(
    () =>
      portalCourses.map((course) => ({
        courseId: course.courseId,
        courseName: course.courseName,
      })) as CourseOption[],
    [portalCourses],
  );
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [summary, setSummary] = useState<AttendanceSummary | null>(null);
  const [rows, setRows] = useState<CandidateAssessmentRow[]>([]);
  const [defaults, setDefaults] = useState<SharedDefaults>({
    assessmentAgency: "Self",
    assessmentDataUploadedOn: todayIsoDate(),
    assessorID: "",
    assessorName: "",
    certifyingAgency: "Self",
    certificationDate: todayIsoDate(),
    certificationName: "",
  });
  const loadState = useRefreshableLoad();
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isImportingExcel, setIsImportingExcel] = useState(false);
  const [showOnlyEligible, setShowOnlyEligible] = useState(false);
  const [submissionResult, setSubmissionResult] = useState<AssessmentSubmissionResult | null>(null);

  const selectedBatch = useMemo(
    () => batches.find((batch) => batch.batchId === selectedBatchId) ?? null,
    [batches, selectedBatchId],
  );

  const courseMap = useMemo(() => new Map(courses.map((course) => [course.courseId, course])), [courses]);

  const visibleRows = useMemo(
    () => (showOnlyEligible ? rows.filter((row) => row.eligibleForAssessment) : rows),
    [rows, showOnlyEligible],
  );

  const selectedRows = useMemo(() => rows.filter((row) => row.selected), [rows]);

  async function loadBatches() {
    loadState.begin();

    try {
      // Every batch, not just the newest 100, so older batches can still be picked.
      const batchPage = await fetchAllPages<PagedBatches["items"][number]>("/api/v1/batches");
      setBatches(batchPage.items);
    } catch (error) {
      toast.error(error instanceof ClientApiError ? error.message : "Unable to load batches");
    } finally {
      loadState.end();
    }
  }

  async function loadBatchSummary(batchId: string) {
    if (!batchId) {
      setSummary(null);
      setRows([]);
      setSubmissionResult(null);
      return;
    }

    setSubmissionResult(null);

    setIsLoadingSummary(true);

    try {
      const attendanceSummary = await apiFetch<AttendanceSummary>(`/api/v1/batches/${batchId}/attendance-summary`);
      const batch = batches.find((item) => item.batchId === batchId);
      const courseName = batch ? courseMap.get(batch.courseId)?.courseName ?? "" : "";
      const nextDefaults: SharedDefaults = {
        assessmentAgency: "Self",
        assessmentDataUploadedOn: todayIsoDate(),
        assessorID: defaults.assessorID,
        assessorName: defaults.assessorName,
        certifyingAgency: "Self",
        certificationDate: todayIsoDate(),
        certificationName: courseName,
      };

      setDefaults(nextDefaults);
      setSummary(attendanceSummary);
      setRows(
        attendanceSummary.candidates.map((candidate) =>
          buildRowFromSummary(candidate, nextDefaults),
        ),
      );
    } catch (error) {
      toast.error(error instanceof ClientApiError ? error.message : "Unable to load batch learners");
      setSummary(null);
      setRows([]);
    } finally {
      setIsLoadingSummary(false);
    }
  }

  useEffect(() => {
    void loadBatches();
  }, []);

  useEffect(() => {
    if (selectedBatchId) {
      void loadBatchSummary(selectedBatchId);
    }
  }, [selectedBatchId]);

  function updateRow(candidateId: string, patch: Partial<CandidateAssessmentRow>) {
    setRows((current) =>
      current.map((row) => {
        if (row.candidateId !== candidateId) {
          return row;
        }

        if (patch.assessmentDetails) {
          return {
            ...row,
            ...patch,
            assessmentDetails: {
              ...row.assessmentDetails,
              ...patch.assessmentDetails,
            },
          };
        }

        if (patch.certificationDetails) {
          return {
            ...row,
            ...patch,
            certificationDetails: {
              ...row.certificationDetails,
              ...patch.certificationDetails,
            },
          };
        }

        if (patch.trainingDetails) {
          return {
            ...row,
            ...patch,
            trainingDetails: {
              ...row.trainingDetails,
              ...patch.trainingDetails,
            },
          };
        }

        return { ...row, ...patch };
      }),
    );
  }

  function applyDefaultsToSelected() {
    setRows((current) =>
      current.map((row) =>
        row.selected
          ? {
              ...row,
              assessmentDetails: {
                ...row.assessmentDetails,
                assessmentAgency: defaults.assessmentAgency,
                assessmentDataUploadedOn: defaults.assessmentDataUploadedOn,
                assessorID: defaults.assessorID,
                assessorName: defaults.assessorName,
              },
              certificationDetails: {
                ...row.certificationDetails,
                certificationDate: defaults.certificationDate,
                certificationName: defaults.certificationName,
                certifyingAgency: defaults.certifyingAgency,
              },
            }
          : row,
      ),
    );
    toast.success("Shared values applied to selected learners");
  }

  function toggleAllVisible(checked: boolean) {
    const visibleIds = new Set(visibleRows.map((row) => row.candidateId));
    setRows((current) => current.map((row) => (visibleIds.has(row.candidateId) ? { ...row, selected: checked } : row)));
  }

  async function handleSubmit() {
    if (!selectedBatchId) {
      toast.error("Select a batch before submitting assessment data");
      return;
    }

    if (!selectedBatch?.sidhBatchId) {
      toast.error("This batch is not synced to SIDH yet. Sync the batch before submitting assessments.");
      return;
    }

    const payloadCandidates = selectedRows
      .filter((row) => row.sidhCandidateId)
      .map((row) => {
        const merged = applySharedDefaults(row, defaults);
        return {
          candidateID: merged.sidhCandidateId as string,
          trainingDetails: merged.trainingDetails,
          assessmentDetails: merged.assessmentDetails,
          certificationDetails: merged.certificationDetails,
        };
      });

    if (payloadCandidates.length === 0) {
      toast.error("Select at least one learner with a verified SIDH candidate ID");
      return;
    }

    if (!defaults.assessorID.trim() || !defaults.assessorName.trim()) {
      toast.error("Assessor ID and assessor name are required");
      return;
    }

    const missingAssessor = payloadCandidates.some(
      (candidate) => !candidate.assessmentDetails.assessorID.trim() || !candidate.assessmentDetails.assessorName.trim(),
    );
    if (missingAssessor) {
      toast.error("Every selected learner needs assessor ID and assessor name");
      return;
    }

    setIsSubmitting(true);

    try {
      const result = await apiFetch<{ responseBody?: unknown }>(`/api/v1/batches/${selectedBatchId}/assessment`, {
        body: JSON.stringify({
          batchId: selectedBatch.sidhBatchId,
          candidates: payloadCandidates,
        }),
        method: "POST",
      });
      const submittedAt = new Date().toISOString();
      const submittedIds = new Set(selectedRows.filter((row) => row.sidhCandidateId).map((row) => row.candidateId));
      const learners = selectedRows
        .filter((row) => submittedIds.has(row.candidateId))
        .map((row) => ({
          candidateId: row.candidateId,
          candidateName: row.candidateName,
          sidhCandidateId: row.sidhCandidateId,
        }));

      setSubmissionResult({
        learners,
        message: extractSidhResponseMessage(result?.responseBody),
        submittedAt,
      });
      setRows((current) =>
        current.map((row) => (submittedIds.has(row.candidateId) ? { ...row, submittedAt, selected: false } : row)),
      );
      void loadBatches();
      toast.success(`Assessment data submitted for ${payloadCandidates.length} learner(s)`);
    } catch (error) {
      toastSyncProblem(error instanceof ClientApiError ? error.message : "Unable to submit assessment data to SIDH", "assessment");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDownloadAssessmentExcel() {
    if (rows.length === 0) {
      toast.error("Load a batch before downloading the assessment template");
      return;
    }

    await downloadAssessmentExcelWorkbook(
      `${selectedBatch?.batchCode ?? "batch"}_assessment.xlsx`,
      rows.map((row) => ({
        attendance: row.trainingDetails.attendance,
        candidateId: row.candidateId,
        certificateName: row.certificationDetails.certificationName,
        certified: row.certificationDetails.isCertified,
        grade: row.assessmentDetails.grade,
        learnerName: row.candidateName ?? "",
        result: row.assessmentDetails.assessmentStatus,
        score: row.assessmentDetails.assessmentPercentage,
        sidhCandidateId: row.sidhCandidateId ?? "",
        trainingStatus: row.trainingDetails.trainingStatus,
      })),
    );
  }

  async function handleUploadAssessmentExcel(file: File | undefined) {
    if (!file) {
      return;
    }

    setIsImportingExcel(true);

    try {
      const excelRows = await parseAssessmentExcelFile(file);
      if (excelRows.length === 0) {
        toast.error("The Excel file does not contain any assessment rows");
        return;
      }

      const result = applyAssessmentExcelRows(rows, excelRows);
      setRows(result.rows);
      toast.success(
        `Applied ${result.applied} row(s)` +
          (result.unmatched ? ` · ${result.unmatched} unmatched` : "") +
          (result.invalid ? ` · ${result.invalid} invalid` : ""),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to read the assessment Excel file");
    } finally {
      setIsImportingExcel(false);
    }
  }

  if (loadState.isInitialLoading) {
    return (
      <div className="flex flex-1 items-center justify-center bg-slate-100 py-24 text-slate-400">
        <IconLoader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-5 bg-slate-100 px-4 py-4 md:gap-6 md:px-8 md:py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-sky-600">Operations</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">{content.heading}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{content.description}</p>
        </div>
        <button
          type="button"
          disabled={loadState.isRefreshing}
          onClick={() => startTransition(() => void loadBatches())}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-sky-300 disabled:opacity-60 sm:w-auto sm:shrink-0"
        >
          <IconRefresh className={cn("h-4 w-4", loadState.isRefreshing && "animate-spin")} />
          Refresh
        </button>
      </div>

      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div className="space-y-2">
            <Label htmlFor="batchId">Training batch</Label>
            <FieldSelect
              id="batchId"
              value={selectedBatchId}
              onChange={(value) => {
                setSelectedBatchId(value);
              }}
            >
              <option value="">Select a batch with enrolled learners</option>
              {batches.map((batch) => {
                const course = courseMap.get(batch.courseId);
                return (
                  <option key={batch.batchId} value={batch.batchId}>
                    {batch.batchName ?? batch.batchCode}
                    {course ? ` · ${course.courseName}` : ""} · {batch.candidateCount} learners
                    {batch.sidhBatchId ? ` · SIDH ${batch.sidhBatchId}` : " · not synced"}
                  </option>
                );
              })}
            </FieldSelect>
          </div>

          {selectedBatch ? (
            <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3 text-sm text-slate-600">
              <p className="font-medium text-slate-900">{selectedBatch.batchName ?? selectedBatch.batchCode}</p>
              <p className="mt-1 text-xs">
                SIDH batch ID:{" "}
                <span className="font-semibold text-slate-800">{selectedBatch.sidhBatchId ?? "Not synced yet"}</span>
              </p>
              {summary ? (
                <p className="mt-1 text-xs">
                  Attendance threshold: {summary.assessmentEligibilityThreshold}% · {summary.totalSessions} session(s)
                  recorded
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {selectedBatch && !selectedBatch.sidhBatchId ? (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>Sync this batch to SIDH before submitting assessment data. Assessment updates require an NSDC_SIDH batch ID.</p>
          </div>
        ) : null}
      </section>

      {selectedBatchId ? (
        <>
          <section className="rounded-3xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
              <h2 className="text-sm font-semibold text-slate-900">Shared assessment settings</h2>
              <p className="text-xs text-slate-500">
                Set common assessor and certification values, then apply them to selected learners.
              </p>
            </div>
            <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 sm:p-5">
              <div className="space-y-2">
                <Label htmlFor="assessorID">Assessor ID</Label>
                <Input
                  id="assessorID"
                  value={defaults.assessorID}
                  onChange={(event) => setDefaults((current) => ({ ...current, assessorID: event.target.value }))}
                  placeholder="ASSR_001"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="assessorName">Assessor name</Label>
                <Input
                  id="assessorName"
                  value={defaults.assessorName}
                  onChange={(event) => setDefaults((current) => ({ ...current, assessorName: event.target.value }))}
                  placeholder="Assessor One"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="assessmentAgency">Assessment agency</Label>
                <Input
                  id="assessmentAgency"
                  value={defaults.assessmentAgency}
                  onChange={(event) => setDefaults((current) => ({ ...current, assessmentAgency: event.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="assessmentDataUploadedOn">Assessment uploaded on</Label>
                <Input
                  id="assessmentDataUploadedOn"
                  type="date"
                  value={defaults.assessmentDataUploadedOn}
                  onChange={(event) =>
                    setDefaults((current) => ({ ...current, assessmentDataUploadedOn: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="certificationName">Certification name</Label>
                <Input
                  id="certificationName"
                  value={defaults.certificationName}
                  onChange={(event) => setDefaults((current) => ({ ...current, certificationName: event.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="certifyingAgency">Certifying agency</Label>
                <Input
                  id="certifyingAgency"
                  value={defaults.certifyingAgency}
                  onChange={(event) => setDefaults((current) => ({ ...current, certifyingAgency: event.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="certificationDate">Certification date</Label>
                <Input
                  id="certificationDate"
                  type="date"
                  value={defaults.certificationDate}
                  onChange={(event) => setDefaults((current) => ({ ...current, certificationDate: event.target.value }))}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2 border-t border-slate-100 px-4 py-4 sm:px-5">
              <button
                type="button"
                onClick={applyDefaultsToSelected}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:border-sky-300"
              >
                Apply to selected learners
              </button>
            </div>
          </section>

          <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Learner assessment records</h2>
                <p className="text-xs text-slate-500">
                  Review attendance, enter assessment scores, and submit selected learners to SIDH.
                </p>
              </div>
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
                <button
                  type="button"
                  disabled={rows.length === 0}
                  onClick={() => void handleDownloadAssessmentExcel()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-sky-300 disabled:opacity-60 sm:w-auto"
                >
                  <IconDownload className="h-4 w-4" />
                  Download Excel
                </button>
                <label className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-sky-300 sm:w-auto">
                  {isImportingExcel ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconUpload className="h-4 w-4" />}
                  Upload Excel
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    className="hidden"
                    onChange={(event) => {
                      void handleUploadAssessmentExcel(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
                <label className="inline-flex w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 sm:w-auto">
                  <input
                    type="checkbox"
                    checked={showOnlyEligible}
                    onChange={(event) => setShowOnlyEligible(event.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Show eligible only
                </label>
                <button
                  type="button"
                  disabled={isSubmitting || selectedRows.length === 0}
                  onClick={() => void handleSubmit()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto"
                >
                  {isSubmitting ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconSend className="h-4 w-4" />}
                  Submit {selectedRows.length > 0 ? selectedRows.length : ""} to SIDH
                </button>
              </div>
            </div>

            {submissionResult ? (
              <div className="border-b border-emerald-100 bg-emerald-50 px-4 py-4 sm:px-5">
                <div className="flex items-start gap-2">
                  <IconCircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-emerald-900">SIDH accepted the assessment</p>
                    <p className="mt-1 text-sm text-emerald-800">{submissionResult.message}</p>
                    <p className="mt-1 text-xs text-emerald-700">
                      {submissionResult.learners.length} learner(s) ·{" "}
                      {new Date(submissionResult.submittedAt).toLocaleString()}
                    </p>
                    <ul className="mt-2 space-y-1 text-xs text-emerald-800">
                      {submissionResult.learners.map((learner) => (
                        <li key={learner.candidateId}>
                          {learner.candidateName ?? "Unnamed learner"} · {learner.sidhCandidateId ?? learner.candidateId}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            ) : null}

            {isLoadingSummary ? (
              <div className="flex items-center justify-center py-16 text-slate-400">
                <IconLoader2 className="h-6 w-6 animate-spin" />
              </div>
            ) : visibleRows.length === 0 ? (
              <div className="px-4 py-16 text-center text-sm text-slate-500 sm:px-5">
                {rows.length === 0
                  ? "No learners enrolled in this batch yet."
                  : "No eligible learners match the current filter."}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-[1100px] w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/90 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="w-10 px-3 py-3">
                        <input
                          type="checkbox"
                          checked={visibleRows.length > 0 && visibleRows.every((row) => row.selected)}
                          onChange={(event) => toggleAllVisible(event.target.checked)}
                          aria-label="Select all visible learners"
                        />
                      </th>
                      <th className="px-3 py-3">Learner</th>
                      <th className="px-3 py-3">Training</th>
                      <th className="px-3 py-3">Assessment</th>
                      <th className="px-3 py-3">Certification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleRows.map((row) => (
                      <tr key={row.candidateId} className={cn(row.submittedAt ? "bg-emerald-50/50" : !row.eligibleForAssessment && "bg-amber-50/40")}>
                        <td className="px-3 py-3 align-top">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            disabled={!row.sidhCandidateId}
                            onChange={(event) => updateRow(row.candidateId, { selected: event.target.checked })}
                            aria-label={`Select ${row.candidateName ?? row.candidateId}`}
                          />
                        </td>
                        <td className="px-3 py-3 align-top">
                          <p className="font-medium text-slate-900">{row.candidateName ?? "Unnamed learner"}</p>
                          <p className="text-xs text-slate-500">{row.sidhCandidateId ?? "No SIDH ID"}</p>
                          {row.submittedAt ? (
                            <p className="mt-1 text-[11px] font-medium text-emerald-700">Submitted to SIDH</p>
                          ) : !row.eligibleForAssessment ? (
                            <p className="mt-1 text-[11px] font-medium text-amber-700">Below attendance threshold</p>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 align-top">
                          <div className="grid min-w-45 gap-2">
                            <RowField htmlFor={`trainingStatus-${row.candidateId}`} label="Training status">
                              <FieldSelect
                                id={`trainingStatus-${row.candidateId}`}
                                value={row.trainingDetails.trainingStatus}
                                onChange={(value) =>
                                  updateRow(row.candidateId, {
                                    trainingDetails: { ...row.trainingDetails, trainingStatus: value },
                                  })
                                }
                              >
                                {TRAINING_STATUS_OPTIONS.map((option) => (
                                  <option key={option} value={option}>
                                    {option === "dropout" ? "Dropout" : option === "ongoing" ? "Ongoing" : "Completed"}
                                  </option>
                                ))}
                              </FieldSelect>
                            </RowField>
                            <RowField htmlFor={`attendance-${row.candidateId}`} label="Attendance %">
                              <Input
                                id={`attendance-${row.candidateId}`}
                                min={0}
                                max={100}
                                type="number"
                                value={row.trainingDetails.attendance}
                                onChange={(event) => {
                                  const attendance = Number(event.target.value);
                                  const threshold = summary?.assessmentEligibilityThreshold ?? 70;
                                  updateRow(row.candidateId, {
                                    eligibleForAssessment:
                                      attendance >= threshold && row.trainingDetails.trainingStatus !== "dropout",
                                    trainingDetails: {
                                      ...row.trainingDetails,
                                      attendance,
                                    },
                                  });
                                }}
                                placeholder="0–100"
                              />
                            </RowField>
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <div className="grid min-w-55 gap-2">
                            <RowField htmlFor={`assessmentStatus-${row.candidateId}`} label="Result">
                              <FieldSelect
                                id={`assessmentStatus-${row.candidateId}`}
                                value={row.assessmentDetails.assessmentStatus}
                                onChange={(value) =>
                                  updateRow(row.candidateId, {
                                    assessmentDetails: { ...row.assessmentDetails, assessmentStatus: value },
                                    certificationDetails: {
                                      ...row.certificationDetails,
                                      isCertified: value === "Pass",
                                    },
                                  })
                                }
                              >
                                {ASSESSMENT_STATUS_OPTIONS.map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </FieldSelect>
                            </RowField>
                            <div className="grid grid-cols-2 gap-2">
                              <RowField htmlFor={`assessmentScore-${row.candidateId}`} label="Score %">
                                <Input
                                  id={`assessmentScore-${row.candidateId}`}
                                  min={0}
                                  max={100}
                                  type="number"
                                  value={row.assessmentDetails.assessmentPercentage}
                                  onChange={(event) => {
                                    const assessmentPercentage = Number(event.target.value);
                                    updateRow(row.candidateId, {
                                      assessmentDetails: {
                                        ...row.assessmentDetails,
                                        assessmentPercentage,
                                        grade: gradeFromPercentage(assessmentPercentage),
                                      },
                                    });
                                  }}
                                  placeholder="0–100"
                                />
                              </RowField>
                              <RowField htmlFor={`grade-${row.candidateId}`} label="Grade">
                                <Input
                                  id={`grade-${row.candidateId}`}
                                  value={row.assessmentDetails.grade}
                                  onChange={(event) =>
                                    updateRow(row.candidateId, {
                                      assessmentDetails: { ...row.assessmentDetails, grade: event.target.value },
                                    })
                                  }
                                  placeholder="A"
                                />
                              </RowField>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <div className="grid min-w-45 gap-2">
                            <RowField label="Certified">
                              <label className="inline-flex h-11 items-center gap-2 text-sm text-slate-700">
                                <input
                                  type="checkbox"
                                  checked={row.certificationDetails.isCertified}
                                  onChange={(event) =>
                                    updateRow(row.candidateId, {
                                      certificationDetails: {
                                        ...row.certificationDetails,
                                        isCertified: event.target.checked,
                                      },
                                    })
                                  }
                                />
                                Yes
                              </label>
                            </RowField>
                            <RowField htmlFor={`certificationName-${row.candidateId}`} label="Certificate name">
                              <Input
                                id={`certificationName-${row.candidateId}`}
                                value={row.certificationDetails.certificationName}
                                onChange={(event) =>
                                  updateRow(row.candidateId, {
                                    certificationDetails: {
                                      ...row.certificationDetails,
                                      certificationName: event.target.value,
                                    },
                                  })
                                }
                                placeholder="Certificate name"
                              />
                            </RowField>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : (
        <section className="rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center shadow-sm">
          <span className="mx-auto inline-flex rounded-2xl bg-sky-50 p-3 text-sky-600">
            <IconClipboardCheck className="h-6 w-6" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-slate-900">Choose a batch to begin</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
            Select a synced batch with enrolled learners to load attendance data and submit assessment results to SIDH.
          </p>
        </section>
      )}
    </div>
  );
}
