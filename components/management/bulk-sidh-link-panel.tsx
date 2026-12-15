"use client";

import { useState } from "react";
import { IconCircleCheck, IconDownload, IconFileSpreadsheet, IconLink, IconLoader2 } from "@tabler/icons-react";

import { downloadCandidateLinkTemplateWorkbook, MAX_CANDIDATE_LINK_ROWS } from "@/lib/candidate-link-template-excel";
import type { CandidateImportTemplateOptions } from "@/lib/candidate-import-template-workbook";
import type { CandidateLinkOutcome, CandidateLinkResult } from "@/lib/candidate-link-types";
import { apiFetch, ClientApiError, type ApiEnvelope } from "@/lib/client/api";
import { cn } from "@/lib/utils";

const OUTCOMES: Array<{ id: CandidateLinkOutcome; label: string; className: string }> = [
  { id: "error", label: "Errors", className: "bg-red-100 text-red-700" },
  { id: "create", label: "New", className: "bg-emerald-100 text-emerald-700" },
  { id: "attach", label: "SIDH ID added", className: "bg-sky-100 text-sky-700" },
  { id: "move", label: "Moved", className: "bg-amber-100 text-amber-700" },
  { id: "unchanged", label: "No change", className: "bg-slate-100 text-slate-600" },
];

async function sendLinkFile(file: File, mode: CandidateLinkResult["mode"]) {
  const body = new FormData();
  body.set("file", file);
  body.set("mode", mode);

  const response = await fetch("/api/v1/candidates/link-existing-sidh/bulk", {
    body,
    credentials: "include",
    method: "POST",
  });
  const payload = (await response.json().catch(() => null)) as ApiEnvelope<CandidateLinkResult> | null;

  if (!response.ok || !payload?.success) {
    throw new ClientApiError(payload?.message ?? `Request failed (${response.status})`, response.status);
  }

  return payload.data;
}

export default function BulkSidhLinkPanel({ onLinked }: { onLinked: () => Promise<unknown> | void }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<CandidateLinkResult | null>(null);
  const [filter, setFilter] = useState<CandidateLinkOutcome | null>(null);
  const [busy, setBusy] = useState<"template" | CandidateLinkResult["mode"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(action);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : "Something went wrong. Try again");
    } finally {
      setBusy(null);
    }
  }

  function submit(mode: CandidateLinkResult["mode"]) {
    if (!file) {
      return;
    }
    void run(mode, async () => {
      const next = await sendLinkFile(file, mode);
      setResult(next);
      setFilter(next.counts.error > 0 ? "error" : null);
      if (mode === "commit") {
        await onLinked();
      }
    });
  }

  const isDone = result?.mode === "commit";
  const changeCount = result ? result.counts.create + result.counts.attach + result.counts.move : 0;
  const visibleRows = result?.rows.filter((row) => !filter || row.outcome === filter) ?? [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
        <p>
          Fill one row per learner with their SIDH Candidate ID, then check the file before linking. Up to{" "}
          {MAX_CANDIDATE_LINK_ROWS.toLocaleString("en-IN")} learners per file.
        </p>
        <p className="mt-1">
          Learners already linked here move to the program and center in the file. Their earlier batches stay under the
          old program.
        </p>
        <p className="mt-1">
          State, District, Sector and Course are only for your reference while filling the file. They are not saved or
          sent to SIDH.
        </p>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() =>
            void run("template", async () => {
              const options = await apiFetch<CandidateImportTemplateOptions>("/api/v1/candidates/imports/template/options");
              await downloadCandidateLinkTemplateWorkbook("link_sidh_learners.xlsx", options);
            })
          }
          className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700 disabled:opacity-60"
        >
          {busy === "template" ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconDownload className="h-4 w-4" />}
          Download template
        </button>
      </div>

      <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-slate-300 px-4 py-4 text-sm text-slate-600 transition focus-within:border-sky-400 hover:border-sky-300">
        <IconFileSpreadsheet className="h-5 w-5 shrink-0 text-slate-400" />
        <span className="min-w-0 truncate">{file ? file.name : "Choose the filled Excel file (.xlsx)"}</span>
        <input
          type="file"
          accept=".xlsx"
          className="sr-only"
          disabled={busy !== null}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setResult(null);
            setError(null);
            // Lets the same file be chosen again after it is corrected.
            event.target.value = "";
          }}
        />
      </label>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {result ? (
        <div className="space-y-3">
          <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-slate-800">
            {isDone ? <IconCircleCheck className="h-4 w-4 text-emerald-600" /> : null}
            {isDone
              ? `${changeCount.toLocaleString("en-IN")} of ${result.totalRows.toLocaleString("en-IN")} learners linked or updated`
              : `${result.totalRows.toLocaleString("en-IN")} rows checked. Nothing is saved yet.`}
          </p>
          <div className="flex flex-wrap gap-2">
            {OUTCOMES.filter((outcome) => result.counts[outcome.id] > 0).map((outcome) => (
              <button
                key={outcome.id}
                type="button"
                aria-pressed={filter === outcome.id}
                onClick={() => setFilter((current) => (current === outcome.id ? null : outcome.id))}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-semibold transition",
                  outcome.className,
                  filter === outcome.id && "ring-2 ring-slate-400",
                )}
              >
                {outcome.label}: {result.counts[outcome.id].toLocaleString("en-IN")}
              </button>
            ))}
          </div>
          <div className="max-h-64 overflow-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500">
                <tr>
                  {["Row", "Learner", "Result"].map((heading) => (
                    <th key={heading} className="px-3 py-2 font-semibold">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((row) => (
                  <tr key={row.rowNumber} className="align-top">
                    <td className="px-3 py-2 text-slate-500">{row.rowNumber}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-slate-800">{row.fullName || "No name"}</div>
                      <div className="text-slate-500">{row.sidhCandidateId || "No SIDH ID"}</div>
                    </td>
                    <td className={cn("px-3 py-2", row.outcome === "error" ? "text-red-700" : "text-slate-600")}>
                      {row.message}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <button
          type="button"
          disabled={!file || busy !== null || isDone}
          onClick={() => submit("preview")}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          {busy === "preview" ? <IconLoader2 className="h-4 w-4 animate-spin" /> : null}
          Check file
        </button>
        <button
          type="button"
          disabled={!result || isDone || changeCount === 0 || busy !== null}
          onClick={() => submit("commit")}
          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          {busy === "commit" ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconLink className="h-4 w-4" />}
          {result && !isDone && changeCount > 0 ? `Link ${changeCount.toLocaleString("en-IN")} learners` : "Link learners"}
        </button>
      </div>
    </div>
  );
}
