"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  IconAlertCircle,
  IconBuildingCommunity,
  IconCalendarEvent,
  IconCircleCheck,
  IconClipboardList,
  IconClock,
  IconFileUpload,
  IconRefresh,
  IconSchool,
  IconUserPlus,
  IconUsers,
} from "@tabler/icons-react";

import { ClientApiError } from "@/lib/client/api";
import { useApiSWR } from "@/lib/client/use-api-swr";
import { cn } from "@/lib/utils";
import { BATCH_ENROLLMENT_STATUS_LABELS, BATCH_STATUS_LABELS } from "@/lib/batch-list-filters";
import { CANDIDATE_TRAINING_STATUS_LABELS } from "@/lib/candidate-sync-groups";
import AdminDashboardPanel, { type DashboardTab } from "@/components/management/admin-dashboard-panel";
import TrainingPartnerDashboardPanel from "@/components/management/training-partner-dashboard-panel";

type DashboardOverviewProps = {
  portal: "admin" | "training_partner";
};

type DashboardCenterOverview = {
  centers: Array<{
    centerId: string;
    centerName: string;
    centerCode: string;
    district: string;
    state: string;
    programCount: number;
    verifiedForSidh: boolean;
  }>;
  totals: {
    sectors: number;
    courses: number;
    batches: number;
  };
  preview: {
    sectors: Array<{
      sectorId: string;
      sectorName: string;
      sectorCode: string;
      courseCount: number;
      batchCount: number;
      enrolledLearners: number;
    }>;
    courses: Array<{
      courseId: string;
      courseName: string;
      sectorId: string;
      sectorName: string;
      batchCount: number;
      activeBatchCount: number;
      enrolledLearners: number;
    }>;
    batches: Array<{
      batchId: string;
      batchCode: string;
      batchName: string | null;
      centerName?: string;
      courseName: string;
      sectorName: string;
      status: string;
      startDate: string;
      endDate: string;
      batchSize: number;
      enrolledCount: number;
      syncedEnrollmentCount: number;
    }>;
  };
};

type DashboardPlatformOverview = {
  totals: {
    trainingCenters: number;
    sectors: number;
    courses: number;
    batches: number;
  };
  preview: {
    centers: Array<{
      centerId: string;
      centerName: string;
      centerCode: string;
      district: string;
      state: string;
      status: string;
      programCount: number;
      verifiedForSidh: boolean;
      learnerCount: number;
      ongoingLearners: number;
      completedLearners: number;
      pendingSyncLearners: number;
      batchCount: number;
      activeBatchCount: number;
      enrolledInBatches: number;
    }>;
    sectors: DashboardCenterOverview["preview"]["sectors"];
    courses: DashboardCenterOverview["preview"]["courses"];
    batches: Array<{
      batchId: string;
      batchCode: string;
      batchName: string | null;
      centerName: string;
      courseName: string;
      sectorName: string;
      status: string;
      startDate: string;
      endDate: string;
      batchSize: number;
      enrolledCount: number;
      syncedEnrollmentCount: number;
    }>;
    activity: Array<{
      id: string;
      action: string;
      entityType: string;
      entityId: string | null;
      createdAt: string;
    }>;
  };
};

type DashboardSummary = {
  userName: string;
  totals: {
    learners: number;
    activeBatches: number;
    trainingCenters: number;
    enrolledInBatches: number;
  };
  highlights: {
    currentlyTraining: number;
    trainingCompleted: number;
    pendingGovernmentSync: number;
    upcomingAssessments: number;
  };
  batchStatus: Record<string, number>;
  learnerProgress: Record<string, number>;
  enrollmentStatus: Record<string, number>;
  problems?: {
    batchesNeedingAttention: number;
    learnersNeedingAttention: number;
    learnersSharingSidhId: number;
  };
  topCenters: Array<{ centerId: string; centerName: string; learnerCount: number }>;
  programs: Array<{
    completedLearners: number;
    learnerCount: number;
    ongoingLearners: number;
    programId: string;
    programName: string;
    syncedLearners: number;
  }>;
  centerOverview: DashboardCenterOverview | null;
  platformOverview: DashboardPlatformOverview | null;
  recentActivity: Array<{
    id: string;
    action: string;
    entityType: string;
    createdAt: string;
  }>;
};

const portalContent = {
  admin: {
    subtitle: "Monitor every training center, batch, catalog item, and platform activity from one place.",
    prefix: "/admin",
  },
  training_partner: {
    subtitle: "Summary counts and quick access to your center's sectors, courses, and batches.",
    prefix: "/training-partner",
  },
} as const;

const BATCH_STATUS_COLORS: Record<string, string> = {
  draft: "bg-neutral-400",
  ready: "bg-blue-400",
  active: "bg-emerald-500",
  completed: "bg-sky-600",
  cancelled: "bg-red-400",
};

const LEARNER_PROGRESS_LABELS: Record<string, string> = {
  ongoing: CANDIDATE_TRAINING_STATUS_LABELS.ongoing,
  completed: CANDIDATE_TRAINING_STATUS_LABELS.completed,
  dropout: CANDIDATE_TRAINING_STATUS_LABELS.dropout,
  notStarted: CANDIDATE_TRAINING_STATUS_LABELS.not_started,
};

/** Learners-list training filter for each progress bar. */
const LEARNER_PROGRESS_FILTERS: Record<string, string> = {
  ongoing: "ongoing",
  completed: "completed",
  dropout: "dropout",
  notStarted: "not_started",
};

const LEARNER_PROGRESS_COLORS: Record<string, string> = {
  ongoing: "bg-emerald-500",
  completed: "bg-sky-600",
  dropout: "bg-amber-400",
  notStarted: "bg-neutral-300",
};

const ENROLLMENT_LABELS: Record<string, string> = BATCH_ENROLLMENT_STATUS_LABELS;

const ENROLLMENT_COLORS: Record<string, string> = {
  synced: "bg-emerald-500",
  queued: "bg-blue-400",
  processing: "bg-sky-400",
  failed: "bg-red-400",
  manual_review: "bg-amber-400",
  not_enrolled: "bg-neutral-300",
};

const ACTIVITY_LABELS: Record<string, string> = {
  "auth.login.success": "Someone signed in",
  "auth.logout": "Someone signed out",
  "batch.created": "A new training batch was created",
  "batch.updated": "Training batch details were updated",
  "batch.candidates.added": "Learners were added to a batch",
  "batch.candidate.removed": "A learner was removed from a batch",
  "batch.sync.queued": "Batch sync to NSDC_SIDH portal was started",
  "batch.sync.succeeded": "Batch synced successfully to NSDC_SIDH portal",
  "batch.enrollment_sync.queued": "Learner enrollment sync was started",
  "attendance.import.staged": "An attendance file was uploaded",
  "attendance.import.committed": "Attendance records were saved",
  "candidate.created": "A new learner was registered",
  "candidate.updated": "Learner details were updated",
  "candidate.sync.queued": "Learner sync to NSDC_SIDH portal was started",
  "candidate.sync.succeeded": "Learner synced successfully",
  "candidate.import.committed": "Bulk learner import was completed",
  "masters.program.created": "A new program was added",
  "masters.scheme.created": "A new scheme was added",
  "masters.scheme.verified": "A scheme was verified",
};

function formatActivityLabel(action: string) {
  if (ACTIVITY_LABELS[action]) {
    return ACTIVITY_LABELS[action];
  }

  return action
    .replace(/\./g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatEntityType(entityType: string) {
  const labels: Record<string, string> = {
    batch: "Training batch",
    candidate: "Learner",
    program: "Program",
    scheme: "Scheme",
    course: "Course",
    user: "User account",
    training_center: "Training center",
  };

  return labels[entityType] ?? entityType.replace(/_/g, " ");
}

export default function DashboardOverview({ portal }: DashboardOverviewProps) {
  const router = useRouter();
  const content = portalContent[portal];
  const base = content.prefix;
  const [adminTab, setAdminTab] = useState<DashboardTab>("overview");
  const showOverviewExtras = !(portal === "admin" && adminTab === "program");

  const {
    data: stats,
    error: swrError,
    isLoading,
    isValidating,
    mutate,
  } = useApiSWR<DashboardSummary>("/api/v1/dashboard/summary");

  const loading = isLoading && !stats;
  const refreshing = isValidating && Boolean(stats);
  const error =
    swrError instanceof ClientApiError
      ? swrError.message
      : swrError
        ? "Unable to load dashboard"
        : null;

  async function loadStats() {
    await mutate();
  }

  // Each number opens the list filtered to exactly what it counted.
  const batchChartItems = Object.entries(BATCH_STATUS_LABELS).map(([key, label]) => ({
    label,
    value: stats?.batchStatus[key] ?? 0,
    colorClass: BATCH_STATUS_COLORS[key] ?? "bg-neutral-400",
    href: `${base}/batches?status=${key}`,
  }));

  const progressChartItems = Object.entries(LEARNER_PROGRESS_LABELS).map(([key, label]) => ({
    label,
    value: stats?.learnerProgress[key] ?? 0,
    colorClass: LEARNER_PROGRESS_COLORS[key] ?? "bg-neutral-400",
    href: `${base}/candidates?training=${LEARNER_PROGRESS_FILTERS[key]}`,
  }));

  const enrollmentChartItems = Object.entries(ENROLLMENT_LABELS)
    .map(([key, label]) => ({
      label,
      value: stats?.enrollmentStatus[key] ?? 0,
      colorClass: ENROLLMENT_COLORS[key] ?? "bg-neutral-400",
      href: `${base}/batches?enrollment=${key}`,
    }))
    .filter((item) => item.value > 0 || loading);

  const centerOverview = stats?.centerOverview ?? null;
  const platformOverview = stats?.platformOverview ?? null;
  const primaryCenter = centerOverview?.centers[0] ?? null;
  const isTrainingPartner = portal === "training_partner";
  const isAdmin = portal === "admin";

  const topCenterChartItems = (stats?.topCenters ?? []).map((center) => ({
    centerId: center.centerId,
    centerName: center.centerName,
    learnerCount: center.learnerCount,
  }));

  return (
    <div className="flex flex-1 flex-col gap-6 bg-slate-100 px-4 py-4 md:px-8 md:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900">
            Welcome back{stats?.userName ? `, ${stats.userName.split(" ")[0]}` : ""}
          </h1>
          <p className="mt-1 text-sm text-neutral-500">{content.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => void loadStats()}
          disabled={loading || refreshing}
          className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50"
        >
          <IconRefresh className={cn("h-4 w-4", (loading || refreshing) && "animate-spin")} />
          Refresh
        </button>
      </div>

      {error ? (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <IconAlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Total learners"
          value={loading ? null : stats?.totals.learners ?? 0}
          icon={<IconUsers className="h-5 w-5" />}
          onClick={() => router.push(`${base}/candidates?course=include`)}
        />
        <StatCard
          label="Active batches"
          value={loading ? null : stats?.totals.activeBatches ?? 0}
          icon={<IconSchool className="h-5 w-5" />}
          onClick={() => router.push(`${base}/batches?status=active`)}
        />
        <StatCard
          label={isTrainingPartner ? "Assigned programs" : "Training centers"}
          value={
            loading
              ? null
              : isTrainingPartner
                ? primaryCenter?.programCount ?? 0
                : stats?.totals.trainingCenters ?? 0
          }
          icon={<IconBuildingCommunity className="h-5 w-5" />}
          onClick={() => router.push(isTrainingPartner ? `${base}/master-data` : `${base}/training-centers?status=active`)}
        />
        <StatCard
          label="Enrolled in batches"
          value={loading ? null : stats?.totals.enrolledInBatches ?? 0}
          icon={<IconClipboardList className="h-5 w-5" />}
          onClick={() => router.push(`${base}/batches`)}
        />
      </div>

      <ProblemsToFix
        problems={stats?.problems}
        onOpen={(href) => router.push(href)}
        items={[
          {
            key: "batchesNeedingAttention",
            label: "Batches needing attention",
            detail: "The batch push or the learner enrollment on NSDC_SIDH failed or needs review. Each batch shows why.",
            href: `${base}/batches?sync=attention`,
          },
          {
            key: "learnersNeedingAttention",
            label: "Learners whose NSDC_SIDH registration failed",
            detail: "Each learner shows what went wrong and what to change before sending again.",
            href: `${base}/candidates?sync=needs_attention&course=include`,
          },
          {
            key: "learnersSharingSidhId",
            label: "Learners sharing an NSDC_SIDH ID with another record",
            detail: "NSDC_SIDH sees each pair as one person, so a batch holding both is rejected.",
            href: `${base}/candidates?duplicate=sidh&course=include`,
          },
        ]}
      />

      {isTrainingPartner ? (
        <TrainingPartnerDashboardPanel basePath={base} centerOverview={centerOverview} loading={loading} />
      ) : null}

      {isAdmin ? (
        <AdminDashboardPanel
          basePath={base}
          loading={loading}
          onTabChange={setAdminTab}
          platformOverview={platformOverview}
          programs={stats?.programs ?? []}
        />
      ) : null}

      {showOverviewExtras ? (
      <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatusCard
          label="Currently training"
          value={loading ? null : stats?.highlights.currentlyTraining ?? 0}
          icon={<IconClock className="h-4 w-4 text-emerald-600" />}
          color="green"
          onClick={() => router.push(`${base}/candidates?training=ongoing`)}
        />
        <StatusCard
          label="Training completed"
          value={loading ? null : stats?.highlights.trainingCompleted ?? 0}
          icon={<IconCircleCheck className="h-4 w-4 text-sky-600" />}
          color="green"
          onClick={() => router.push(`${base}/candidates?training=completed`)}
        />
        <StatusCard
          label="Pending NSDC_SIDH sync"
          value={loading ? null : stats?.highlights.pendingGovernmentSync ?? 0}
          icon={<IconAlertCircle className="h-4 w-4 text-amber-600" />}
          color="amber"
          highlight={!!stats?.highlights.pendingGovernmentSync}
          onClick={() => router.push(`${base}/candidates?sync=pending_sync&course=include`)}
        />
        <StatusCard
          label="Assessments in next 30 days"
          value={loading ? null : stats?.highlights.upcomingAssessments ?? 0}
          icon={<IconCalendarEvent className="h-4 w-4 text-blue-600" />}
          color="blue"
          onClick={() => router.push(`${base}/batches?assessment=upcoming`)}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartPanel title="Where are your batches?">
          <BarChart items={batchChartItems} loading={loading} emptyMessage="No batches in your scope yet." onSelect={(href) => router.push(href)} />
        </ChartPanel>
        <ChartPanel title="How are learners progressing?">
          <BarChart items={progressChartItems} loading={loading} emptyMessage="No learner progress data yet." onSelect={(href) => router.push(href)} />
        </ChartPanel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartPanel title="Batch enrollment on NSDC_SIDH portal">
          <BarChart
            items={enrollmentChartItems.length > 0 ? enrollmentChartItems : [{ label: "No enrollments yet", value: 0, colorClass: "bg-neutral-300" }]}
            loading={loading}
            emptyMessage="No enrollment activity yet."
            onSelect={(href) => router.push(href)}
          />
        </ChartPanel>
        {!isTrainingPartner ? (
          <ChartPanel title={isAdmin ? "Leading centers by learners" : "Top centers by learners"}>
            <CenterLeaderboardChart
              centers={topCenterChartItems}
              loading={loading}
              maxItems={6}
              barColorClass={isAdmin ? "bg-violet-500" : "bg-sky-500"}
            />
          </ChartPanel>
        ) : (
          <ChartPanel title="Top sectors by enrollments">
            {loading ? (
              <BarSkeleton rows={4} />
            ) : (centerOverview?.preview.sectors.length ?? 0) > 0 ? (
              <BarChart
                items={(centerOverview?.preview.sectors ?? []).slice(0, 6).map((sector) => ({
                  label: sector.sectorName,
                  value: sector.enrolledLearners,
                  colorClass: "bg-sky-500",
                }))}
                loading={false}
                emptyMessage=""
                maxItems={6}
              />
            ) : (
              <EmptyState message="Sector breakdown appears once courses and batches are linked to your center." />
            )}
          </ChartPanel>
        )}
      </div>

      <section>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-neutral-500">Quick actions</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <QuickAction
            label="Register learner"
            icon={<IconUserPlus className="h-5 w-5" />}
            onClick={() => router.push(`${base}/candidates`)}
          />
          <QuickAction
            label="Manage batches"
            icon={<IconSchool className="h-5 w-5" />}
            onClick={() => router.push(`${base}/batches`)}
          />
          <QuickAction
            label="Upload attendance"
            icon={<IconFileUpload className="h-5 w-5" />}
            onClick={() => router.push(`${base}/batches`)}
          />
          {!isTrainingPartner ? (
            <QuickAction
              label="Training centers"
              icon={<IconBuildingCommunity className="h-5 w-5" />}
              onClick={() => router.push(`${base}/training-centers`)}
            />
          ) : (
            <QuickAction
              label="Course catalog"
              icon={<IconClipboardList className="h-5 w-5" />}
              onClick={() => router.push(`${base}/master-data`)}
            />
          )}
          <QuickAction
            label={isTrainingPartner ? "View learners" : "Course catalog"}
            icon={isTrainingPartner ? <IconUsers className="h-5 w-5" /> : <IconClipboardList className="h-5 w-5" />}
            onClick={() => router.push(`${base}/${isTrainingPartner ? "candidates" : "master-data"}`)}
          />
        </div>
      </section>
      </>
      ) : null}

      {!isAdmin ? (
        <section>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-neutral-500">Recent activity</h2>
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
            {loading ? (
              <div className="p-4 text-sm text-neutral-500">Loading recent updates...</div>
            ) : (stats?.recentActivity.length ?? 0) === 0 ? (
              <div className="p-4 text-sm text-neutral-500">
                Activity from registrations, batches, and attendance will show up here.
              </div>
            ) : (
              (isTrainingPartner ? stats?.recentActivity.slice(0, 4) : stats?.recentActivity)?.map((activity) => (
                <div
                  key={activity.id}
                  className="flex flex-col gap-1 border-b border-neutral-100 px-4 py-3 text-sm last:border-0 md:flex-row md:items-center md:justify-between"
                >
                  <div>
                    <p className="font-medium text-neutral-900">{formatActivityLabel(activity.action)}</p>
                    <p className="text-xs text-neutral-500">{formatEntityType(activity.entityType)}</p>
                  </div>
                  <span className="text-xs text-neutral-500">
                    {new Date(activity.createdAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}

type ProblemKey = keyof NonNullable<DashboardSummary["problems"]>;

/** Everything someone needs to fix, each line opening the list that holds exactly those records. */
function ProblemsToFix({
  items,
  onOpen,
  problems,
}: {
  items: Array<{ key: ProblemKey; label: string; detail: string; href: string }>;
  onOpen: (href: string) => void;
  problems?: DashboardSummary["problems"];
}) {
  const open = items.filter((item) => (problems?.[item.key] ?? 0) > 0);
  if (!problems || open.length === 0) {
    return null;
  }

  return (
    <section className="rounded-3xl border border-rose-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-3 flex items-center gap-2">
        <IconAlertCircle className="h-4 w-4 text-rose-600" />
        <h2 className="text-sm font-semibold text-neutral-900">Problems to fix</h2>
      </div>
      <div className="divide-y divide-slate-100">
        {open.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => onOpen(item.href)}
            className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-rose-50/60"
          >
            <span className="min-w-[3rem] text-right text-lg font-bold tabular-nums text-rose-700">
              {(problems[item.key] ?? 0).toLocaleString()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-neutral-900">{item.label}</span>
              <span className="block text-xs text-neutral-500">{item.detail}</span>
            </span>
            <span className="shrink-0 text-xs font-medium text-sky-700">Show</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function StatCard({
  label,
  value,
  icon,
  onClick,
  highlight = false,
}: {
  label: string;
  value: number | null;
  icon: React.ReactNode;
  onClick: () => void;
  highlight?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-col gap-3 rounded-3xl border bg-white p-4 text-left shadow-sm transition-shadow hover:shadow-md sm:p-5",
        highlight ? "border-amber-300" : "border-slate-200"
      )}
    >
      <span className="text-neutral-400">{icon}</span>
      <div>
        <p className="text-2xl font-bold text-neutral-900">
          {value === null ? (
            <span className="inline-block h-7 w-10 animate-pulse rounded bg-neutral-200" />
          ) : (
            value.toLocaleString()
          )}
        </p>
        <p className="mt-0.5 text-xs text-neutral-500">{label}</p>
      </div>
    </button>
  );
}

function StatusCard({
  label,
  value,
  icon,
  color,
  highlight = false,
  onClick,
}: {
  label: string;
  value: number | null;
  icon: React.ReactNode;
  color: "amber" | "green" | "red" | "blue" | "neutral";
  highlight?: boolean;
  onClick?: () => void;
}) {
  const styles: Record<string, string> = {
    amber: "bg-amber-50 border-amber-200",
    green: "bg-green-50 border-green-200",
    red: "bg-red-50 border-red-200",
    blue: "bg-blue-50 border-blue-200",
    neutral: "bg-neutral-50 border-neutral-200",
  };

  const Container = onClick ? "button" : "div";

  return (
    <Container
      {...(onClick ? { type: "button" as const, onClick } : {})}
      className={cn(
        "flex items-center gap-3 rounded-lg border p-3 text-left",
        styles[color],
        highlight && "ring-1 ring-amber-300",
        onClick && "transition-shadow hover:shadow-md"
      )}
    >
      <span className="shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-neutral-800">
          {value === null ? (
            <span className="inline-block h-4 w-6 animate-pulse rounded bg-neutral-200" />
          ) : (
            value.toLocaleString()
          )}
        </p>
        <p className="text-xs leading-tight text-neutral-500">{label}</p>
      </div>
    </Container>
  );
}

function QuickAction({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-center text-sm font-medium text-slate-700 transition-colors hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
    >
      <span className="text-neutral-400">{icon}</span>
      {label}
    </button>
  );
}

function ChartPanel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <h3 className="mb-4 text-sm font-semibold text-neutral-800">{title}</h3>
      {children}
    </div>
  );
}

function formatCenterDisplayName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith("candidate_center_") || trimmed === "candidate_registration") {
    return "Direct registration";
  }

  return trimmed;
}

function CenterLeaderboardChart({
  centers,
  loading,
  maxItems = 6,
  barColorClass = "bg-sky-500",
}: {
  centers: Array<{ centerId: string; centerName: string; learnerCount: number }>;
  loading: boolean;
  maxItems?: number;
  barColorClass?: string;
}) {
  if (loading) {
    return <BarSkeleton rows={4} />;
  }

  const visibleCenters = centers.filter((center) => center.learnerCount > 0).slice(0, maxItems);
  if (visibleCenters.length === 0) {
    return <EmptyState message="Learner counts will appear once centers have registrations." />;
  }

  const max = Math.max(...visibleCenters.map((center) => center.learnerCount), 1);

  return (
    <div className="space-y-4">
      {visibleCenters.map((center) => (
        <div key={center.centerId}>
          <div className="mb-1.5 flex items-start justify-between gap-3">
            <p className="min-w-0 flex-1 text-sm font-medium leading-snug text-neutral-900">
              {formatCenterDisplayName(center.centerName)}
            </p>
            <p className="shrink-0 text-sm tabular-nums text-neutral-600">{center.learnerCount.toLocaleString()}</p>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-neutral-100">
            <div
              className={cn("h-full rounded-full transition-all duration-500", barColorClass)}
              style={{
                width: `${Math.max(Math.round((center.learnerCount / max) * 100), 8)}%`,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function BarChart({
  items,
  loading,
  emptyMessage,
  maxItems,
  onSelect,
}: {
  items: Array<{ label: string; value: number; colorClass: string; suffix?: string; href?: string }>;
  loading: boolean;
  emptyMessage: string;
  maxItems?: number;
  /** Opens the list behind a bar; bars with a count and a link become buttons. */
  onSelect?: (href: string) => void;
}) {
  if (loading) {
    return <BarSkeleton rows={4} />;
  }

  const visibleItems = maxItems ? items.filter((item) => item.value > 0).slice(0, maxItems) : items;
  const nonZeroItems = visibleItems.filter((item) => item.value > 0);
  if (nonZeroItems.length === 0) {
    return <EmptyState message={emptyMessage} />;
  }

  const max = Math.max(...visibleItems.map((item) => item.value), 1);

  return (
    <div className="space-y-1">
      {visibleItems.map((item, index) => {
        const row = (
          <>
            <span className="w-28 shrink-0 truncate text-xs text-neutral-600 sm:w-36">{item.label}</span>
            <div className="h-4 flex-1 overflow-hidden rounded-full bg-neutral-100">
              <div
                className={cn("h-full rounded-full transition-all duration-500", item.colorClass)}
                style={{ width: `${Math.max(Math.round((item.value / max) * 100), item.value > 0 ? 8 : 0)}%` }}
              />
            </div>
            <span className="w-12 shrink-0 text-right text-xs font-medium text-neutral-700">
              {item.value.toLocaleString()}
              {item.suffix ?? ""}
            </span>
          </>
        );
        const key = `${item.label}-${index}`;

        if (onSelect && item.href && item.value > 0) {
          const href = item.href;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelect(href)}
              title={`Show ${item.label.toLowerCase()}`}
              className="flex w-full items-center gap-3 rounded-lg px-1 py-1 text-left transition-colors hover:bg-slate-50"
            >
              {row}
            </button>
          );
        }

        return (
          <div key={key} className="flex items-center gap-3 px-1 py-1">
            {row}
          </div>
        );
      })}
    </div>
  );
}

function BarSkeleton({ rows }: { rows: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          <div className="h-3 w-24 animate-pulse rounded bg-neutral-200" />
          <div className="h-4 flex-1 animate-pulse rounded-full bg-neutral-100" />
          <div className="h-3 w-6 animate-pulse rounded bg-neutral-200" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return <p className="py-6 text-center text-sm text-neutral-500">{message}</p>;
}
