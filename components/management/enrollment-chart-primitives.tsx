"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function pct(numerator: number, denominator: number): string {
  if (!denominator) return "0%";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

export function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 100) / 10}k`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toLocaleString("en-IN");
}

export function truncateLabel(label: string, max = 14): string {
  const trimmed = label.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

export function barHeight(value: number, max: number, plotHeight: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.max(Math.round((value / max) * plotHeight), 2);
}

export const CHART = {
  plotHeight: 176,
  valueRowHeight: 18,
  columnSlotWidth: 76,
  groupedBarWidth: 14,
  groupedBarGap: 4,
  trendBarWidth: 12,
  trendBarGap: 3,
  trendColumnMinWidth: 64,
} as const;

export function DualBarRow({
  batchSize,
  enrolled,
  label,
  maxEnrolled,
  synced,
}: {
  batchSize: number;
  enrolled: number;
  label: string;
  maxEnrolled: number;
  synced: number;
}) {
  const enrolledWidth = maxEnrolled > 0 ? Math.round((enrolled / maxEnrolled) * 100) : 0;
  const syncedWidth = maxEnrolled > 0 ? Math.round((synced / maxEnrolled) * 100) : 0;
  const capacityDenominator = batchSize > 0 ? batchSize : enrolled;

  return (
    <div className="rounded-xl border border-transparent p-3 transition hover:border-slate-100 hover:bg-slate-50/80">
      <div className="mb-2.5 flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <p className="min-w-0 flex-1 text-sm font-medium leading-snug text-neutral-800" title={label}>
          {label}
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums">
          <span>
            <span className="font-semibold text-sky-600">{enrolled.toLocaleString("en-IN")}</span>
            <span className="ml-0.5 text-neutral-400">in batches</span>
          </span>
          <span>
            <span className="font-semibold text-emerald-600">{synced.toLocaleString("en-IN")}</span>
            <span className="ml-0.5 text-neutral-400">on SIDH</span>
          </span>
        </div>
      </div>
      <div className="space-y-1.5">
        <HorizontalMetricBar
          fillClass="bg-sky-500"
          legend="In batches"
          suffix={pct(enrolled, capacityDenominator)}
          value={enrolled}
          widthPct={enrolledWidth}
        />
        <HorizontalMetricBar
          fillClass="bg-emerald-500"
          legend="On SIDH"
          suffix={pct(synced, enrolled)}
          value={synced}
          widthPct={syncedWidth}
        />
      </div>
    </div>
  );
}

export function HorizontalMetricBar({
  fillClass,
  legend,
  suffix,
  value,
  widthPct,
}: {
  fillClass: string;
  legend: string;
  suffix: string;
  value: number;
  widthPct: number;
}) {
  const displayWidth = value > 0 ? Math.max(widthPct, 2) : 0;

  return (
    <div className="grid grid-cols-[52px_1fr_40px] items-center gap-2">
      <span className="text-right text-[10px] font-medium text-neutral-500">{legend}</span>
      <div className="h-3.5 overflow-hidden rounded-full bg-neutral-100">
        <div className={cn("h-full rounded-full transition-all duration-500", fillClass)} style={{ width: `${displayWidth}%` }} />
      </div>
      <span className="text-right text-[10px] font-medium tabular-nums text-neutral-500">{suffix}</span>
    </div>
  );
}

export function ColumnBarChart({
  bars,
  colorClass = "bg-sky-500",
  secondaryColorClass = "bg-emerald-400",
  showSecondary = true,
}: {
  bars: Array<{ label: string; primary: number; secondary?: number }>;
  colorClass?: string;
  secondaryColorClass?: string;
  showSecondary?: boolean;
}) {
  const visibleBars = bars.slice(0, 12);
  const maxVal = Math.max(...visibleBars.map((bar) => Math.max(bar.primary, bar.secondary ?? 0)), 1);
  const chartWidth = visibleBars.length * CHART.columnSlotWidth;

  return (
    <div className="w-full">
      <div className="overflow-x-auto pb-1">
        <div className="inline-block min-w-full" style={{ minWidth: `${chartWidth}px` }}>
          <div className="flex items-end">
            {visibleBars.map((bar, idx) => {
              const primaryH = barHeight(bar.primary, maxVal, CHART.plotHeight);
              const secondaryH =
                showSecondary && bar.secondary !== undefined ? barHeight(bar.secondary, maxVal, CHART.plotHeight) : 0;

              return (
                <div
                  key={`${bar.label}-${idx}`}
                  className="flex shrink-0 flex-col items-center"
                  style={{ width: `${CHART.columnSlotWidth}px` }}
                >
                  <div
                    className="flex w-full items-end justify-center gap-1 px-0.5"
                    style={{ height: `${CHART.valueRowHeight}px` }}
                  >
                    {bar.primary > 0 ? (
                      <span className="text-[9px] font-semibold leading-none text-sky-700">{formatCompact(bar.primary)}</span>
                    ) : (
                      <span className="text-[9px] leading-none text-transparent">0</span>
                    )}
                    {showSecondary && bar.secondary !== undefined && bar.secondary > 0 ? (
                      <span className="text-[9px] font-semibold leading-none text-emerald-700">
                        {formatCompact(bar.secondary)}
                      </span>
                    ) : null}
                  </div>

                  <div
                    className="flex w-full items-end justify-center border-b border-slate-200 bg-slate-50/40"
                    style={{ height: `${CHART.plotHeight}px`, gap: `${CHART.groupedBarGap}px` }}
                  >
                    <div
                      className={cn("shrink-0 rounded-t-sm", colorClass)}
                      style={{ width: `${CHART.groupedBarWidth}px`, height: `${primaryH}px` }}
                      title={`${bar.label} — In batches: ${bar.primary.toLocaleString("en-IN")}`}
                    />
                    {showSecondary && bar.secondary !== undefined ? (
                      <div
                        className={cn("shrink-0 rounded-t-sm", secondaryColorClass)}
                        style={{ width: `${CHART.groupedBarWidth}px`, height: `${secondaryH}px` }}
                        title={`${bar.label} — On SIDH: ${bar.secondary.toLocaleString("en-IN")}`}
                      />
                    ) : null}
                  </div>

                  <div className="mt-2 w-full px-1">
                    <p className="mx-auto max-w-[68px] text-center text-[10px] leading-tight text-neutral-500" title={bar.label}>
                      {truncateLabel(bar.label, 16)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-slate-100 pt-3">
        <div className="flex items-center gap-1.5">
          <div className={cn("h-2.5 w-2.5 shrink-0 rounded-sm", colorClass)} />
          <span className="text-[10px] text-neutral-600">In batches</span>
        </div>
        {showSecondary ? (
          <div className="flex items-center gap-1.5">
            <div className={cn("h-2.5 w-2.5 shrink-0 rounded-sm", secondaryColorClass)} />
            <span className="text-[10px] text-neutral-600">On SIDH</span>
          </div>
        ) : null}
        <span className="text-[10px] text-neutral-400">Highest: {formatCompact(maxVal)}</span>
      </div>
    </div>
  );
}

export function ChartSkeleton() {
  return (
    <div className="space-y-3 p-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="h-3 w-28 animate-pulse rounded bg-neutral-100" />
          <div className="h-5 flex-1 animate-pulse rounded-full bg-neutral-100" style={{ maxWidth: `${60 + i * 8}%` }} />
          <div className="h-3 w-8 animate-pulse rounded bg-neutral-100" />
        </div>
      ))}
    </div>
  );
}

export function ColumnChartSkeleton({ columns = 8 }: { columns?: number }) {
  const heights = [48, 72, 96, 64, 120, 56, 88, 40, 104, 68, 80, 52];

  return (
    <div className="overflow-x-auto p-5">
      <div className="inline-flex items-end">
        {Array.from({ length: columns }).map((_, i) => (
          <div key={i} className="flex shrink-0 flex-col items-center" style={{ width: `${CHART.columnSlotWidth}px` }}>
            <div className="mb-1 h-4 w-8 animate-pulse rounded bg-neutral-100" />
            <div
              className="flex items-end justify-center border-b border-slate-100 bg-slate-50/50"
              style={{ height: `${CHART.plotHeight}px`, gap: `${CHART.groupedBarGap}px` }}
            >
              <div
                className="animate-pulse rounded-t-sm bg-neutral-200"
                style={{ width: `${CHART.groupedBarWidth}px`, height: `${heights[i % heights.length]}px` }}
              />
              <div
                className="animate-pulse rounded-t-sm bg-neutral-100"
                style={{
                  width: `${CHART.groupedBarWidth}px`,
                  height: `${Math.max(24, heights[i % heights.length] - 20)}px`,
                }}
              />
            </div>
            <div className="mt-2 h-3 w-12 animate-pulse rounded bg-neutral-100" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function TableSkeleton({ cols }: { cols: number }) {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex gap-3">
          {Array.from({ length: cols }).map((__, j) => (
            <div key={j} className={cn("h-4 animate-pulse rounded bg-neutral-100", j === 0 ? "w-32" : "flex-1")} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function EmptyMsg({ message }: { message: string }) {
  return <p className="py-10 text-center text-sm text-neutral-400">{message}</p>;
}

export function SectionPanel({
  badge,
  children,
  title,
}: {
  badge?: number;
  children: ReactNode;
  title: string;
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
        <h3 className="font-semibold text-neutral-900">{title}</h3>
        {badge !== undefined ? (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
            {badge.toLocaleString("en-IN")}
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function FullWidthSection({ children }: { children: ReactNode }) {
  return <div className="xl:col-span-2">{children}</div>;
}

export function SyncRateBadge({ enrolled, synced }: { enrolled: number; synced: number }) {
  const rate = enrolled > 0 ? Math.round((synced / enrolled) * 100) : 0;
  const color =
    rate >= 80
      ? "bg-emerald-100 text-emerald-700"
      : rate >= 50
        ? "bg-amber-100 text-amber-700"
        : "bg-red-100 text-red-700";

  return <span className={cn("inline-flex rounded-full px-2 py-0.5 text-xs font-medium", color)}>{rate}%</span>;
}
