"use client";

import { useMemo, useState } from "react";

import { CANDIDATE_PROGRAM_OPTIONS } from "@/lib/candidate-field-options";
import { cn } from "@/lib/utils";
import {
  DualBarRow,
  EmptyMsg,
  FullWidthSection,
  SectionPanel,
  SyncRateBadge,
  TableSkeleton,
  barHeight,
  formatCompact,
  pct,
} from "@/components/management/enrollment-chart-primitives";

export type ProgramDashboardRow = {
  completedLearners: number;
  learnerCount: number;
  ongoingLearners: number;
  programId: string;
  programName: string;
  syncedLearners: number;
};

function isHiddenProgram(program: Pick<ProgramDashboardRow, "programId" | "programName">) {
  return (
    !program.programId ||
    program.programId === "candidate_registration" ||
    program.programName === "Unassigned" ||
    program.programName === "candidate_registration"
  );
}

function officialProgramRows(programs: ProgramDashboardRow[]) {
  const byId = new Map(
    programs.filter((program) => !isHiddenProgram(program)).map((program) => [program.programId, program]),
  );

  return CANDIDATE_PROGRAM_OPTIONS.map(
    (programId) =>
      byId.get(programId) ?? {
        completedLearners: 0,
        learnerCount: 0,
        ongoingLearners: 0,
        programId,
        programName: programId,
        syncedLearners: 0,
      },
  );
}

const PLOT_HEIGHT = 240;
const VALUE_ROW_HEIGHT = 28;

export default function ProgramDashboardPanel({
  loading,
  programs,
}: {
  loading: boolean;
  programs: ProgramDashboardRow[];
}) {
  const chartPrograms = useMemo(() => officialProgramRows(programs), [programs]);
  const [selectedProgramId, setSelectedProgramId] = useState<string>(CANDIDATE_PROGRAM_OPTIONS[0]);
  const selected =
    chartPrograms.find((program) => program.programId === selectedProgramId) ?? chartPrograms[0] ?? null;
  const maxEnrolled = useMemo(
    () => Math.max(...chartPrograms.map((program) => program.learnerCount), 1),
    [chartPrograms],
  );
  const totals = useMemo(
    () =>
      chartPrograms.reduce(
        (sum, program) => ({
          enrolled: sum.enrolled + program.learnerCount,
          synced: sum.synced + (program.syncedLearners ?? 0),
        }),
        { enrolled: 0, synced: 0 },
      ),
    [chartPrograms],
  );

  return (
    <div className="space-y-4">
      <section className="rounded-3xl border border-rose-200 bg-linear-to-br from-rose-50 to-white p-5 shadow-sm sm:p-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-rose-600">Program</p>
        <h2 className="mt-1 text-xl font-bold text-neutral-900">Learners by reference program</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Farmer, Farmer - Upskilling, NSQF School, SFS, Fee-Based, CSR, ITI, and Diploma. Pink bars are enrolled
          learners; green bars are synced to SIDH.
        </p>
        {!loading ? (
          <div className="mt-4 flex flex-wrap gap-2">
            <SummaryPill label="Enrolled" value={totals.enrolled} tone="rose" />
            <SummaryPill label="Synced to SIDH" value={totals.synced} tone="emerald" />
            <SummaryPill label="Sync rate" value={pct(totals.synced, totals.enrolled)} tone="slate" />
          </div>
        ) : null}
      </section>

      <div className="min-w-0">
      <SectionPanel title="Program-wise Enrollment — Bar Chart" badge={chartPrograms.length}>
        {loading ? (
          <div className="h-80 animate-pulse p-4 sm:p-5">
            <div className="h-full rounded-2xl bg-slate-100" />
          </div>
        ) : (
          <div className="p-3 sm:p-5">
            <DetailedProgramBarChart
              programs={chartPrograms}
              selectedProgramId={selected?.programId ?? null}
              onSelect={setSelectedProgramId}
            />
          </div>
        )}
      </SectionPanel>
      </div>

      <SectionPanel title="Program Enrollment Detail">
        {loading ? (
          <div className="h-64 animate-pulse p-5">
            <div className="h-full rounded-2xl bg-slate-100" />
          </div>
        ) : !selected ? (
          <EmptyMsg message="No program data available." />
        ) : (
          <div className="grid gap-1 p-2 md:grid-cols-2">
            {chartPrograms.map((program) => (
              <button
                key={program.programId}
                type="button"
                onClick={() => setSelectedProgramId(program.programId)}
                className={cn(
                  "w-full rounded-xl text-left",
                  selected.programId === program.programId ? "bg-rose-50" : "hover:bg-slate-50",
                )}
              >
                <DualBarRow
                  batchSize={0}
                  enrolled={program.learnerCount}
                  label={program.programName}
                  maxEnrolled={maxEnrolled}
                  synced={program.syncedLearners ?? 0}
                />
              </button>
            ))}
          </div>
        )}
      </SectionPanel>

      <FullWidthSection>
        <SectionPanel title="All Programs — Full Table" badge={chartPrograms.length}>
          {loading ? (
            <TableSkeleton cols={6} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-slate-50/70">
                  <tr className="border-b border-slate-100">
                    {["Program", "Enrolled", "Synced to SIDH", "Training", "Completed", "Sync Rate"].map((heading) => (
                      <th
                        key={heading}
                        className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {chartPrograms.map((program) => (
                    <tr
                      key={program.programId}
                      className={cn(
                        "border-b border-neutral-50 last:border-0 hover:bg-slate-50/50",
                        selected?.programId === program.programId && "bg-rose-50/70",
                      )}
                    >
                      <td className="px-4 py-3 font-medium text-neutral-900">{program.programName}</td>
                      <td className="px-4 py-3 font-semibold text-rose-700">
                        {program.learnerCount.toLocaleString("en-IN")}
                      </td>
                      <td className="px-4 py-3 font-semibold text-emerald-700">
                        {(program.syncedLearners ?? 0).toLocaleString("en-IN")}
                      </td>
                      <td className="px-4 py-3 text-neutral-600">{program.ongoingLearners.toLocaleString("en-IN")}</td>
                      <td className="px-4 py-3 text-neutral-600">{program.completedLearners.toLocaleString("en-IN")}</td>
                      <td className="px-4 py-3">
                        <SyncRateBadge enrolled={program.learnerCount} synced={program.syncedLearners ?? 0} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionPanel>
      </FullWidthSection>
    </div>
  );
}

function DetailedProgramBarChart({
  onSelect,
  programs,
  selectedProgramId,
}: {
  onSelect: (programId: string) => void;
  programs: ProgramDashboardRow[];
  selectedProgramId: string | null;
}) {
  const maxVal = Math.max(...programs.map((program) => Math.max(program.learnerCount, program.syncedLearners ?? 0)), 1);
  const ticks = [1, 0.75, 0.5, 0.25, 0].map((fraction) => Math.round(maxVal * fraction));

  return (
    <div className="w-full min-w-0">
      <div className="flex min-w-0 gap-2 sm:gap-3">
        <div
          className="flex w-8 shrink-0 flex-col justify-between pt-7 text-right text-[10px] tabular-nums text-neutral-400 sm:w-10"
          style={{ height: `${VALUE_ROW_HEIGHT + PLOT_HEIGHT}px` }}
        >
          {ticks.map((tick) => (
            <span key={tick}>{formatCompact(tick)}</span>
          ))}
        </div>

        <div className="relative min-w-0 flex-1">
          <div
            className="pointer-events-none absolute inset-x-0"
            style={{ top: `${VALUE_ROW_HEIGHT}px`, height: `${PLOT_HEIGHT}px` }}
          >
            {ticks.map((tick, index) => (
              <div
                key={`${tick}-${index}`}
                className="absolute inset-x-0 border-t border-slate-100"
                style={{ top: `${(index / (ticks.length - 1)) * 100}%` }}
              />
            ))}
          </div>

          <div
            className="relative grid min-w-0"
            style={{ gridTemplateColumns: `repeat(${programs.length}, minmax(0, 1fr))` }}
          >
            {programs.map((program) => {
              const enrolled = program.learnerCount;
              const synced = program.syncedLearners ?? 0;
              const selected = selectedProgramId === program.programId;

              return (
                <button
                  key={program.programId}
                  type="button"
                  onClick={() => onSelect(program.programId)}
                  className={cn(
                    "flex min-w-0 flex-col items-center rounded-xl px-0.5 pb-1 pt-1 transition sm:px-1",
                    selected ? "bg-rose-50 ring-1 ring-rose-200" : "hover:bg-slate-50",
                  )}
                >
                  <div
                    className="flex w-full flex-col items-center justify-end gap-0.5 sm:flex-row sm:gap-1"
                    style={{ height: `${VALUE_ROW_HEIGHT}px` }}
                  >
                    <span className="text-[9px] font-semibold leading-none text-rose-700 sm:text-[10px]">
                      {enrolled > 0 ? formatCompact(enrolled) : ""}
                    </span>
                    <span className="text-[9px] font-semibold leading-none text-emerald-700 sm:text-[10px]">
                      {synced > 0 ? formatCompact(synced) : ""}
                    </span>
                  </div>
                  <div
                    className="flex w-full items-end justify-center gap-1 border-b border-slate-200 px-1 sm:gap-1.5 sm:px-2"
                    style={{ height: `${PLOT_HEIGHT}px` }}
                  >
                    <div
                      className="w-[42%] rounded-t-md bg-rose-500"
                      style={{ height: `${barHeight(enrolled, maxVal, PLOT_HEIGHT)}px` }}
                      title={`${program.programName} — Enrolled: ${enrolled.toLocaleString("en-IN")}`}
                    />
                    <div
                      className="w-[42%] rounded-t-md bg-emerald-400"
                      style={{ height: `${barHeight(synced, maxVal, PLOT_HEIGHT)}px` }}
                      title={`${program.programName} — Synced: ${synced.toLocaleString("en-IN")}`}
                    />
                  </div>
                  <p className="mt-2 w-full break-words text-center text-[10px] font-medium leading-snug text-neutral-700 sm:mt-3 sm:text-xs">
                    {program.programName}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs text-neutral-500">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-500" />
            Enrolled
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
            Synced to SIDH
          </span>
        </div>
        <span>Max scale: {formatCompact(maxVal)}</span>
      </div>
    </div>
  );
}

function SummaryPill({
  label,
  tone,
  value,
}: {
  label: string;
  tone: "rose" | "emerald" | "slate";
  value: number | string;
}) {
  const toneClass =
    tone === "rose"
      ? "bg-white text-rose-700 ring-rose-200"
      : tone === "emerald"
        ? "bg-white text-emerald-700 ring-emerald-200"
        : "bg-white text-slate-700 ring-slate-200";

  return (
    <span className={cn("rounded-full px-3 py-1 text-xs font-semibold ring-1", toneClass)}>
      {typeof value === "number" ? value.toLocaleString("en-IN") : value} {label}
    </span>
  );
}
