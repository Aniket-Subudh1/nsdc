"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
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

import { SyncProblemNotice, toastSyncProblem } from "@/components/management/sync-problem-notice";
import { TablePager, usePagedRows } from "@/components/management/table-pager";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  applyBatchNumber,
  type AssessmentEntry,
  EMPTY_ASSESSMENT_ENTRY,
  gradeFromPercentage,
  listAssessmentEntryProblems,
  markOwnNumbers,
  readWholePercentage,
  summarizeAssessmentEntries,
  updateAssessmentEntry,
  USUAL_ASSESSMENT_ENTRY,
  type WithOwnNumbers,
} from "@/lib/assessment-entry";
import { applyAssessmentExcelRows, formatSidhLifecycleLabel } from "@/lib/assessment-excel";
import { downloadAssessmentExcelWorkbook, parseAssessmentExcelFile } from "@/lib/assessment-excel-workbook";
import { apiFetch, ClientApiError } from "@/lib/client/api";
import { fetchAllPages } from "@/lib/client/use-api-swr";
import { usePortalOptions } from "@/lib/client/use-portal-options";
import { useRefreshableLoad } from "@/lib/client/use-refreshable-load";
import { formatUserDateTime } from "@/lib/format-datetime";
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
  courseName?: string | null;
  enrollmentCounts?: Partial<Record<string, number>> | null;
  sidhBatchId: string | null;
  status?: string;
  syncState: { batchSync: { remoteStatus?: string | null; status: string } };
};

type SentLearner = {
  attendance: number;
  candidateId: string;
  certificateName: string;
  certified: boolean;
  grade: string;
  result: "Fail" | "Pass";
  score: number;
  sidhCandidateId: string;
  trainingStatus: "completed" | "dropout";
};

type AssessmentPage = {
  assessment: {
    finishedAt: string | null;
    learners: SentLearner[];
    message: string | null;
    requestedAt: string;
    status: "accepted" | "refused" | "sending" | "unconfirmed";
  } | null;
  assessmentEligibilityThreshold: number;
  batchId: string;
  candidates: Array<{
    candidateId: string;
    candidateName: string | null;
    enrolledOnSidh: boolean;
    recordedAttendance: number | null;
    recordedTrainingStatus: string | null;
    sidhCandidateId: string | null;
  }>;
  sidhStage: string | null;
  totalSessions: number;
};

type SharedValues = {
  assessmentAgency: string;
  assessmentDate: string;
  assessorID: string;
  assessorName: string;
  certificationDate: string;
  certifyingAgency: string;
};

type LearnerRow = WithOwnNumbers & {
  candidateId: string;
  candidateName: string | null;
  selected: boolean;
  sidhCandidateId: string | null;
};

const portalContent = {
  admin: {
    description: "Send training, assessment and certification details to SIDH for the enrolled learners of a batch.",
    heading: "Assessment Update",
  },
  training_partner: {
    description: "Record assessment results and certification details for your batch learners and send them to SIDH.",
    heading: "Assessment Update",
  },
} as const;

const MAX_LISTED_PROBLEMS = 200;
const DEFAULT_BATCH_NUMBERS = {
  attendance: USUAL_ASSESSMENT_ENTRY.attendance,
  score: USUAL_ASSESSMENT_ENTRY.score,
};

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

const ASSESSOR_STORAGE_KEY = "assessment-assessor-details";

/** The assessor and agencies of the last assessment sent from this browser. The dates always start as today. */
function readLastAssessor(): Partial<SharedValues> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(ASSESSOR_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(["assessmentAgency", "assessorID", "assessorName", "certifyingAgency"].flatMap((name) => (typeof saved[name] === "string" ? [[name, saved[name]]] : [])));
  } catch {
    return {};
  }
}

function rememberAssessor({ assessmentAgency, assessorID, assessorName, certifyingAgency }: SharedValues) {
  try {
    window.localStorage.setItem(ASSESSOR_STORAGE_KEY, JSON.stringify({ assessmentAgency, assessorID, assessorName, certifyingAgency }));
  } catch {
    // Only a convenience: without storage the details are typed again.
  }
}

const isClosedStage = (stage?: string | null) => ["assessed", "certified", "cancelled"].includes(stage ?? "");
const enrolledCount = (batch: BatchListItem) => batch.enrollmentCounts?.synced ?? 0;
const batchTitle = (batch: BatchListItem) => batch.batchName ?? batch.batchCode;

function toEntry(learner: SentLearner): AssessmentEntry {
  return {
    attendance: String(learner.attendance),
    certificateName: learner.certificateName,
    certified: learner.certified ? "yes" : "no",
    grade: learner.grade,
    result: learner.result,
    score: String(learner.score),
    trainingStatus: learner.trainingStatus,
  };
}

/** Start new rows with editable defaults and keep the values from any earlier attempt. */
function buildRows(page: AssessmentPage, courseName: string): LearnerRow[] {
  const sent = new Map((page.assessment?.learners ?? []).map((learner) => [learner.candidateId, learner]));
  return page.candidates
    .filter((candidate) => candidate.enrolledOnSidh)
    .map((candidate) => {
      const earlier = sent.get(candidate.candidateId);
      return {
        candidateId: candidate.candidateId,
        candidateName: candidate.candidateName,
        entry: earlier
          ? toEntry(earlier)
          : updateAssessmentEntry(
              { ...USUAL_ASSESSMENT_ENTRY, certificateName: courseName },
              candidate.recordedTrainingStatus === "dropout" ? { trainingStatus: "dropout" } : {},
            ),
        own: { attendance: Boolean(earlier), score: Boolean(earlier) },
        selected: false,
        sidhCandidateId: candidate.sidhCandidateId,
      };
    });
}

const changeRow = (row: LearnerRow, change: Partial<AssessmentEntry>): LearnerRow => markOwnNumbers({ ...row, entry: updateAssessmentEntry(row.entry, change) }, change);

const selectClassName =
  "h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-sm text-slate-900 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-2 focus:ring-sky-100 disabled:opacity-60";

function EntryFields({
  entry,
  idPrefix,
  onChange,
}: {
  entry: AssessmentEntry;
  idPrefix: string;
  onChange: (change: Partial<AssessmentEntry>) => void;
}) {
  const score = readWholePercentage(entry.score);
  const field = (label: string, name: string, control: React.ReactNode) => (
    <div className="space-y-1">
      <label htmlFor={`${idPrefix}-${name}`} className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </label>
      {control}
    </div>
  );

  return (
    <>
      {field(
        "Training status",
        "trainingStatus",
        <select
          id={`${idPrefix}-trainingStatus`}
          className={selectClassName}
          value={entry.trainingStatus}
          onChange={(event) => onChange({ trainingStatus: event.target.value as AssessmentEntry["trainingStatus"] })}
        >
          <option value="">Choose</option>
          <option value="completed">Completed</option>
          <option value="dropout">Dropout</option>
        </select>,
      )}
      {field(
        "Attendance %",
        "attendance",
        <Input
          id={`${idPrefix}-attendance`}
          className="h-10"
          inputMode="numeric"
          value={entry.attendance}
          onChange={(event) => onChange({ attendance: event.target.value })}
          placeholder="0–100"
        />,
      )}
      {field(
        "Result",
        "result",
        <select
          id={`${idPrefix}-result`}
          className={selectClassName}
          value={entry.result}
          onChange={(event) => onChange({ result: event.target.value as AssessmentEntry["result"] })}
        >
          <option value="">Choose</option>
          <option value="Pass">Pass</option>
          <option value="Fail">Fail</option>
        </select>,
      )}
      {field(
        "Score %",
        "score",
        <Input
          id={`${idPrefix}-score`}
          className="h-10"
          inputMode="numeric"
          value={entry.score}
          onChange={(event) => onChange({ score: event.target.value })}
          placeholder="0–100"
        />,
      )}
      {field(
        "Grade",
        "grade",
        <Input
          id={`${idPrefix}-grade`}
          className="h-10"
          value={entry.grade}
          onChange={(event) => onChange({ grade: event.target.value })}
          placeholder={score === null ? "From score" : `${gradeFromPercentage(score)} (from score)`}
        />,
      )}
      {field(
        "Certified",
        "certified",
        <select
          id={`${idPrefix}-certified`}
          className={selectClassName}
          value={entry.certified}
          onChange={(event) => onChange({ certified: event.target.value as AssessmentEntry["certified"] })}
        >
          <option value="">Choose</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>,
      )}
      {field(
        "Certificate name",
        "certificateName",
        <Input
          id={`${idPrefix}-certificateName`}
          className="h-10"
          value={entry.certificateName}
          onChange={(event) => onChange({ certificateName: event.target.value })}
          placeholder="Certificate name"
        />,
      )}
    </>
  );
}

export default function AssessmentUpdateManager({ portal }: AssessmentUpdateManagerProps) {
  const content = portalContent[portal];
  const { courses } = usePortalOptions();
  const [batches, setBatches] = useState<BatchListItem[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [batchPage, setBatchPage] = useState<AssessmentPage | null>(null);
  const [rows, setRows] = useState<LearnerRow[]>([]);
  const [shared, setShared] = useState<SharedValues>(() => ({
    assessmentAgency: "Self",
    assessmentDate: todayIsoDate(),
    assessorID: "",
    assessorName: "",
    certificationDate: todayIsoDate(),
    certifyingAgency: "Self",
    ...readLastAssessor(),
  }));
  const [batchNumbers, setBatchNumbers] = useState(DEFAULT_BATCH_NUMBERS);
  const [hasUnsentChanges, setHasUnsentChanges] = useState(false);
  const [fill, setFill] = useState<AssessmentEntry>(EMPTY_ASSESSMENT_ENTRY);
  const [excelProblems, setExcelProblems] = useState<string[]>([]);
  /**
   * The learners shown while "Only learners with something missing" is on. Fixed when it is switched on:
   * otherwise a learner would vanish halfway through typing, with "8" saved for a score of 85.
   */
  const [incompleteIds, setIncompleteIds] = useState<Set<string> | null>(null);
  const [isLoadingBatch, setIsLoadingBatch] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isImportingExcel, setIsImportingExcel] = useState(false);
  const loadState = useRefreshableLoad();
  const latestRequest = useRef(0);

  const courseNames = useMemo(() => new Map(courses.map((course) => [course.courseId, course.courseName])), [courses]);
  const selectedBatch = batches.find((batch) => batch.batchId === selectedBatchId) ?? null;
  const groups = useMemo(
    () => ({
      done: batches.filter((batch) => isClosedStage(batch.syncState.batchSync.remoteStatus)),
      notReady: batches.filter((batch) => !isClosedStage(batch.syncState.batchSync.remoteStatus) && enrolledCount(batch) === 0),
      waiting: batches.filter((batch) => !isClosedStage(batch.syncState.batchSync.remoteStatus) && enrolledCount(batch) > 0),
    }),
    [batches],
  );

  const recordedAttendanceByLearner = useMemo(
    () => new Map(batchPage?.candidates.map(({ candidateId, recordedAttendance }) => [candidateId, recordedAttendance])),
    [batchPage],
  );
  const problemsByLearner = useMemo(() => new Map(rows.map((row) => [row.candidateId, listAssessmentEntryProblems(row.entry)])), [rows]);
  const incompleteCount = rows.filter((row) => problemsByLearner.get(row.candidateId)!.length > 0).length;
  const matchingRows = incompleteIds ? rows.filter((row) => incompleteIds.has(row.candidateId)) : rows;
  const selectedCount = rows.filter((row) => row.selected).length;
  const closed = isClosedStage(batchPage?.sidhStage) || batchPage?.assessment?.status === "accepted";
  const leftOutCount = batchPage ? batchPage.candidates.filter((candidate) => !candidate.enrolledOnSidh).length : 0;
  const listLength = closed ? (batchPage?.assessment?.learners.length ?? 0) : matchingRows.length;
  const paging = usePagedRows(listLength);
  const { setPage: setTablePage } = paging;

  async function loadBatches() {
    loadState.begin();
    try {
      // Every batch, not just the newest 100, so older batches can still be picked.
      setBatches((await fetchAllPages<BatchListItem>("/api/v1/batches")).items);
    } catch (error) {
      toast.error(error instanceof ClientApiError ? error.message : "Unable to load batches");
    } finally {
      loadState.end();
    }
  }

  const loadBatch = useCallback(async (batchId: string, courseName: string, keepEntries = false) => {
    const request = latestRequest.current + 1;
    latestRequest.current = request;
    if (!keepEntries) {
      setBatchPage(null);
      setRows([]);
      setExcelProblems([]);
      setBatchNumbers(DEFAULT_BATCH_NUMBERS);
      setHasUnsentChanges(false);
      setFill({ ...EMPTY_ASSESSMENT_ENTRY, certificateName: courseName });
      setIncompleteIds(null);
      setTablePage(1);
    }
    if (!batchId) {
      return;
    }

    setIsLoadingBatch(!keepEntries);
    try {
      const page = await apiFetch<AssessmentPage>(`/api/v1/batches/${batchId}/attendance-summary`);
      // Another batch was chosen while this one was loading.
      if (latestRequest.current !== request) {
        return;
      }
      setBatchPage(page);
      if (!keepEntries) {
        setRows(buildRows(page, courseName));
      }
    } catch (error) {
      if (latestRequest.current === request) {
        toast.error(error instanceof ClientApiError ? error.message : "Unable to load the learners of this batch");
      }
    } finally {
      if (latestRequest.current === request) {
        setIsLoadingBatch(false);
      }
    }
  }, [setTablePage]);

  useEffect(() => {
    void loadBatches();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);

  function courseNameOf(batch: BatchListItem | null | undefined) {
    return batch ? (batch.courseName ?? courseNames.get(batch.courseId) ?? "") : "";
  }

  function selectBatch(batchId: string) {
    if (hasUnsentChanges && !closed && !window.confirm("The values you entered for this batch are not sent yet and will be lost. Open another batch?")) {
      return;
    }
    setSelectedBatchId(batchId);
    void loadBatch(batchId, courseNameOf(batches.find((batch) => batch.batchId === batchId)));
  }

  function updateRow(candidateId: string, change: Partial<AssessmentEntry>) {
    setHasUnsentChanges(true);
    setRows((current) => current.map((row) => (row.candidateId === candidateId ? changeRow(row, change) : row)));
  }

  function setBatchNumber(name: "attendance" | "score", value: string) {
    setHasUnsentChanges(true);
    setBatchNumbers((current) => ({ ...current, [name]: value }));
    setRows((current) => applyBatchNumber(current, name, value));
  }

  function fillTicked() {
    const change = Object.fromEntries(Object.entries(fill).filter(([, value]) => value.trim() !== "")) as Partial<AssessmentEntry>;
    if (Object.keys(change).length === 0) {
      toast.error("Enter at least one value to fill in");
      return;
    }
    setHasUnsentChanges(true);
    setRows((current) => current.map((row) => (row.selected ? changeRow(row, change) : row)));
    toast.success(`Changed ${selectedCount} learner${selectedCount === 1 ? "" : "s"}`);
  }

  function showOnlyIncomplete(on: boolean) {
    setIncompleteIds(on ? new Set(rows.filter((row) => problemsByLearner.get(row.candidateId)!.length > 0).map((row) => row.candidateId)) : null);
    setTablePage(1);
  }

  function toggleAll(checked: boolean) {
    const ids = new Set(matchingRows.map((row) => row.candidateId));
    setRows((current) => current.map((row) => (ids.has(row.candidateId) ? { ...row, selected: checked } : row)));
  }

  async function handleSubmit() {
    if (!selectedBatch?.sidhBatchId) {
      return;
    }
    if (incompleteCount > 0) {
      showOnlyIncomplete(true);
      toast.error(`${incompleteCount} learner${incompleteCount === 1 ? " still needs" : "s still need"} values. They are listed now, each with what is missing.`);
      return;
    }
    const missingShared = [
      ["assessor ID", shared.assessorID],
      ["assessor name", shared.assessorName],
      ["assessment agency", shared.assessmentAgency],
      ["assessment date", shared.assessmentDate],
      ["certifying agency", shared.certifyingAgency],
      ["certification date", shared.certificationDate],
    ].filter(([, value]) => !value!.trim());
    if (missingShared.length > 0) {
      toast.error(`Fill in the ${missingShared.map(([label]) => label).join(", ")} first`);
      return;
    }

    const totals = summarizeAssessmentEntries(rows.map((row) => row.entry));
    const attendance = totals.lowestAttendance === totals.highestAttendance ? `${totals.lowestAttendance}%` : `${totals.lowestAttendance}% to ${totals.highestAttendance}%`;
    if (
      !window.confirm(
        `Send the assessment of ${batchTitle(selectedBatch)} to NSDC_SIDH?\n\n` +
          `Learners: ${rows.length}\nPass: ${totals.pass}\nFail: ${totals.fail}\nDropout: ${totals.dropout}\nCertified: ${totals.certified}\nAttendance: ${attendance}\n\n` +
          "NSDC_SIDH takes one assessment per batch. After it is accepted, these values cannot be changed.",
      )
    ) {
      return;
    }

    rememberAssessor(shared);
    setIsSubmitting(true);
    try {
      const result = await apiFetch<{ learnerCount: number; message: string }>(`/api/v1/batches/${selectedBatch.batchId}/assessment`, {
        body: JSON.stringify({
          batchId: selectedBatch.sidhBatchId,
          candidates: rows.map(({ entry, sidhCandidateId }) => {
            const score = readWholePercentage(entry.score)!;
            return {
              assessmentDetails: {
                assessmentAgency: shared.assessmentAgency.trim(),
                assessmentDataUploadedOn: shared.assessmentDate,
                assessmentPercentage: score,
                assessmentStatus: entry.result,
                assessorID: shared.assessorID.trim(),
                assessorName: shared.assessorName.trim(),
                grade: entry.grade.trim() || gradeFromPercentage(score),
              },
              candidateID: sidhCandidateId,
              certificationDetails: {
                certificationDate: shared.certificationDate,
                certificationName: entry.certificateName.trim(),
                certifyingAgency: shared.certifyingAgency.trim(),
                isCertified: entry.certified === "yes",
              },
              trainingDetails: { attendance: readWholePercentage(entry.attendance)!, trainingStatus: entry.trainingStatus },
            };
          }),
        }),
        method: "POST",
      });
      toast.success(`NSDC_SIDH accepted the assessment of ${result.learnerCount} learners`, { description: result.message });
    } catch (error) {
      toastSyncProblem(error instanceof ClientApiError ? error.message : "The connection was lost while sending. Check the status of the batch below before sending again.", "assessment");
    } finally {
      setIsSubmitting(false);
      // Whatever happened, show what the server knows now, and keep what was typed.
      await Promise.all([loadBatch(selectedBatch.batchId, courseNameOf(selectedBatch), true), loadBatches()]);
    }
  }

  async function handleDownloadExcel() {
    await downloadAssessmentExcelWorkbook(`${selectedBatch?.batchCode ?? "batch"}_assessment.xlsx`, rows);
  }

  async function handleUploadExcel(file: File | undefined) {
    if (!file) {
      return;
    }
    setIsImportingExcel(true);
    try {
      const excelRows = await parseAssessmentExcelFile(file);
      if (excelRows.length === 0) {
        toast.error("The Excel file has no rows with values");
        return;
      }
      const result = applyAssessmentExcelRows(rows, excelRows);
      setHasUnsentChanges(true);
      // A learner named in the file has the file's numbers; the others are as they were.
      setRows(result.rows.map((row, index) => (row === rows[index] ? row : markOwnNumbers(row, row.entry))));
      setExcelProblems(result.problems);
      const applied = `${result.applied} of ${rows.length} learners filled in from the file`;
      if (result.problems.length > 0) {
        toast.warning(applied, { description: `${result.problems.length} problem${result.problems.length === 1 ? "" : "s"} found, listed above the learners.` });
      } else {
        toast.success(applied);
      }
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

  const batchOption = (batch: BatchListItem) => (
    <option key={batch.batchId} value={batch.batchId}>
      {batchTitle(batch)}
      {courseNameOf(batch) ? ` · ${courseNameOf(batch)}` : ""} · {batch.candidateCount} learners
      {batch.sidhBatchId ? ` · SIDH ${batch.sidhBatchId}` : " · not on SIDH"}
    </option>
  );
  const assessment = batchPage?.assessment ?? null;
  const canSend = !closed && assessment?.status !== "sending" && rows.length > 0;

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
          onClick={() =>
            startTransition(() => {
              void loadBatches();
              if (selectedBatch) {
                void loadBatch(selectedBatch.batchId, courseNameOf(selectedBatch), true);
              }
            })
          }
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-sky-300 disabled:opacity-60 sm:w-auto sm:shrink-0"
        >
          <IconRefresh className={cn("h-4 w-4", loadState.isRefreshing && "animate-spin")} />
          Refresh
        </button>
      </div>

      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="space-y-2">
          <Label htmlFor="batchId">Training batch</Label>
          <select id="batchId" className={selectClassName} value={selectedBatchId} onChange={(event) => selectBatch(event.target.value)}>
            <option value="">Select a batch</option>
            {groups.waiting.length > 0 ? <optgroup label="Waiting for assessment">{groups.waiting.map(batchOption)}</optgroup> : null}
            {groups.done.length > 0 ? <optgroup label="Assessment already sent, or cancelled">{groups.done.map(batchOption)}</optgroup> : null}
            {groups.notReady.length > 0 ? <optgroup label="No learners enrolled on SIDH yet">{groups.notReady.map(batchOption)}</optgroup> : null}
          </select>
        </div>
        {selectedBatch && batchPage ? (
          <p className="mt-3 text-xs text-slate-600">
            {formatSidhLifecycleLabel(batchPage.sidhStage) ?? "Not on SIDH yet"} · {rows.length} learners enrolled on SIDH
            {leftOutCount > 0 ? ` · ${leftOutCount} in this batch are not enrolled there, so they are not part of the assessment` : ""}
            {batchPage.totalSessions > 0
              ? ` · attendance recorded for ${batchPage.totalSessions} uploaded session${batchPage.totalSessions === 1 ? "" : "s"}`
              : " · no attendance uploaded for this batch"}
          </p>
        ) : null}
      </section>

      {isLoadingBatch ? (
        <div className="flex items-center justify-center py-16 text-slate-400">
          <IconLoader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : null}

      {batchPage && !closed && assessment ? (
        assessment.status === "sending" ? (
          <div className="flex items-start gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            <IconLoader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
            <p>The assessment of this batch is being sent to NSDC_SIDH since {formatUserDateTime(assessment.requestedAt)}. Press Refresh to see how it ended.</p>
          </div>
        ) : (
          <div className="space-y-1">
            <p className="text-xs text-slate-500">
              Last try: {formatUserDateTime(assessment.requestedAt)}. The values sent then are filled in below.
            </p>
            <SyncProblemNotice area="assessment" code={assessment.status === "unconfirmed" ? "ASSESSMENT_UNCONFIRMED" : null} message={assessment.message} />
          </div>
        )
      ) : null}

      {batchPage && closed ? (
        <section className="overflow-hidden rounded-3xl border border-emerald-200 bg-white shadow-sm">
          <div className="flex items-start gap-2 bg-emerald-50 px-4 py-4 sm:px-5">
            <IconCircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
            <div className="text-sm text-emerald-900">
              <p className="font-semibold">
                {batchPage.sidhStage === "cancelled" ? "This batch is cancelled, so it takes no assessment" : "NSDC_SIDH has the assessment of this batch"}
              </p>
              {assessment?.status === "accepted" ? (
                <p className="mt-1 text-emerald-800">
                  Sent on {formatUserDateTime(assessment.requestedAt)} for {assessment.learners.length} learners. NSDC_SIDH takes only one, so it cannot be changed here.
                </p>
              ) : batchPage.sidhStage === "cancelled" ? null : (
                <p className="mt-1 text-emerald-800">It was sent before this app kept the values, so they can only be seen on the NSDC_SIDH portal.</p>
              )}
            </div>
          </div>
          {assessment?.status === "accepted" ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      {["Learner", "NSDC_SIDH ID", "Training", "Attendance", "Result", "Score", "Grade", "Certified"].map((heading) => (
                        <th key={heading} className="px-3 py-2">
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {assessment.learners.slice(paging.start, paging.end).map((learner) => (
                      <tr key={learner.candidateId}>
                        <td className="px-3 py-2 font-medium text-slate-900">
                          {batchPage.candidates.find((candidate) => candidate.candidateId === learner.candidateId)?.candidateName ?? learner.candidateId}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{learner.sidhCandidateId}</td>
                        <td className="px-3 py-2 text-slate-600">{learner.trainingStatus === "dropout" ? "Dropout" : "Completed"}</td>
                        <td className="px-3 py-2 text-slate-600">{learner.attendance}%</td>
                        <td className="px-3 py-2 text-slate-600">{learner.result}</td>
                        <td className="px-3 py-2 text-slate-600">{learner.score}%</td>
                        <td className="px-3 py-2 text-slate-600">{learner.grade}</td>
                        <td className="px-3 py-2 text-slate-600">{learner.certified ? "Yes" : "No"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <TablePager paging={paging} />
            </>
          ) : null}
        </section>
      ) : null}

      {batchPage && !closed && rows.length === 0 ? (
        <div className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>No learner of this batch is enrolled on NSDC_SIDH yet, so there is nobody to assess. Push the batch and its learners from the Batches page first.</p>
        </div>
      ) : null}

      {batchPage && !closed && rows.length > 0 ? (
        <>
          <section className="rounded-3xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
              <h2 className="text-sm font-semibold text-slate-900">Batch defaults and shared details</h2>
              <p className="text-xs text-slate-500">
                New entries start with 100% attendance, 100% score and grade A. Change the batch defaults here or edit individual learners below.
              </p>
            </div>
            <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
              {(
                [
                  ["attendance", "Attendance % of the learners"],
                  ["score", "Score % of the learners"],
                ] as const
              ).map(([name, label]) => (
                <div key={name} className="space-y-2">
                  <Label htmlFor={`batch-${name}`}>{label}</Label>
                  <Input id={`batch-${name}`} inputMode="numeric" placeholder="0–100" value={batchNumbers[name]} onChange={(event) => setBatchNumber(name, event.target.value)} />
                </div>
              ))}
              {(
                [
                  ["assessorID", "Assessor ID", "text", "ASSR_001"],
                  ["assessorName", "Assessor name", "text", "Assessor One"],
                  ["assessmentAgency", "Assessment agency", "text", ""],
                  ["assessmentDate", "Assessment uploaded on", "date", ""],
                  ["certifyingAgency", "Certifying agency", "text", ""],
                  ["certificationDate", "Certification date", "date", ""],
                ] as const
              ).map(([name, label, type, placeholder]) => (
                <div key={name} className="space-y-2">
                  <Label htmlFor={name}>{label}</Label>
                  <Input id={name} type={type} placeholder={placeholder} value={shared[name]} onChange={(event) => setShared((current) => ({ ...current, [name]: event.target.value }))} />
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
              <h2 className="text-sm font-semibold text-slate-900">Change several learners at once</h2>
              <p className="text-xs text-slate-500">For a group that differs from the rest: tick them in the list below, enter their values, then change them. Boxes left blank here change nothing.</p>
            </div>
            <div className="grid gap-3 p-4 sm:grid-cols-3 sm:p-5 lg:grid-cols-7">
              <EntryFields entry={fill} idPrefix="fill" onChange={(change) => setFill((current) => ({ ...current, ...change }))} />
            </div>
            <div className="border-t border-slate-100 px-4 py-4 sm:px-5">
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={fillTicked}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:border-sky-300 disabled:opacity-60"
              >
                {selectedCount === 0 ? "Tick learners below first" : `Change ${selectedCount} ticked learner${selectedCount === 1 ? "" : "s"}`}
              </button>
            </div>
          </section>

          {excelProblems.length > 0 ? (
            <section role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p className="font-semibold">
                {excelProblems.length} problem{excelProblems.length === 1 ? "" : "s"} in the Excel file. Correct them in the file and upload it again, or fill the values in below.
              </p>
              <ul className="mt-2 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs">
                {excelProblems.slice(0, MAX_LISTED_PROBLEMS).map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
                {excelProblems.length > MAX_LISTED_PROBLEMS ? <li>and {excelProblems.length - MAX_LISTED_PROBLEMS} more</li> : null}
              </ul>
            </section>
          ) : null}

          <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Learners</h2>
                <p className={cn("text-xs", incompleteCount > 0 ? "text-amber-700" : "text-emerald-700")}>
                  {incompleteCount > 0
                    ? `${incompleteCount} of ${rows.length} learners still need values. NSDC_SIDH takes one assessment per batch, so all are sent together.`
                    : `All ${rows.length} learners are complete.`}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                <button
                  type="button"
                  onClick={() => void handleDownloadExcel()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-sky-300"
                >
                  <IconDownload className="h-4 w-4" />
                  Download Excel
                </button>
                <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-sky-300">
                  {isImportingExcel ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconUpload className="h-4 w-4" />}
                  Upload Excel
                  <input
                    type="file"
                    accept=".xlsx"
                    className="hidden"
                    onChange={(event) => {
                      void handleUploadExcel(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
                <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={incompleteIds !== null}
                    onChange={(event) => showOnlyIncomplete(event.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Only learners with something missing
                </label>
                <button
                  type="button"
                  disabled={isSubmitting || !canSend}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {isSubmitting ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconSend className="h-4 w-4" />}
                  {isSubmitting ? "Sending to SIDH, this can take some minutes" : `Send all ${rows.length} to SIDH`}
                </button>
              </div>
            </div>

            {matchingRows.length === 0 ? (
              <p className="px-4 py-12 text-center text-sm text-slate-500">Nothing is missing: every learner is complete.</p>
            ) : (
              <>
                <label className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-medium text-slate-600 sm:px-5">
                  <input type="checkbox" checked={matchingRows.every((row) => row.selected)} onChange={(event) => toggleAll(event.target.checked)} />
                  Tick all {matchingRows.length} learners{paging.pageCount > 1 ? ", on every page" : ""}
                </label>
                <ul className="divide-y divide-slate-100">
                  {matchingRows.slice(paging.start, paging.end).map((row) => {
                    const problems = problemsByLearner.get(row.candidateId)!;
                    const attendance = readWholePercentage(row.entry.attendance);
                    const recordedAttendance = recordedAttendanceByLearner.get(row.candidateId) ?? null;
                    return (
                      <li key={row.candidateId} className="px-4 py-3 sm:px-5">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            onChange={(event) =>
                              setRows((current) => current.map((item) => (item.candidateId === row.candidateId ? { ...item, selected: event.target.checked } : item)))
                            }
                            aria-label={`Tick ${row.candidateName ?? row.candidateId}`}
                          />
                          <p className="text-sm font-medium text-slate-900">{row.candidateName ?? "Unnamed learner"}</p>
                          <p className="text-xs text-slate-500">{row.sidhCandidateId ?? "No SIDH ID"}</p>
                          {problems.length > 0 ? (
                            <p className="text-xs text-rose-700">{problems.join(", ")}</p>
                          ) : (
                            <p className="text-xs text-emerald-700">Complete</p>
                          )}
                          {recordedAttendance !== null && recordedAttendance !== attendance ? (
                            <p className="text-xs text-slate-500">Recorded attendance: {recordedAttendance}%</p>
                          ) : null}
                          {attendance !== null && attendance < batchPage.assessmentEligibilityThreshold ? (
                            <p className="text-xs text-amber-700">Attendance is below {batchPage.assessmentEligibilityThreshold}%</p>
                          ) : null}
                        </div>
                        <div className="mt-2 grid gap-2 sm:grid-cols-3 lg:grid-cols-7">
                          <EntryFields entry={row.entry} idPrefix={row.candidateId} onChange={(change) => updateRow(row.candidateId, change)} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <TablePager paging={paging} />
              </>
            )}
          </section>
        </>
      ) : null}

      {!selectedBatchId ? (
        <section className="rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center shadow-sm">
          <span className="mx-auto inline-flex rounded-2xl bg-sky-50 p-3 text-sky-600">
            <IconClipboardCheck className="h-6 w-6" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-slate-900">Choose a batch to begin</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">Select a batch whose learners are enrolled on SIDH, fill in their results and send them together.</p>
        </section>
      ) : null}
    </div>
  );
}
