"use client";

import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import { toast } from "sonner";

import { ClientApiError } from "@/lib/client/api";
import { cleanProblemMessage, explainSyncProblem, type ProblemArea } from "@/lib/sync-problem-guide";
import { cn } from "@/lib/utils";

type SyncProblemNoticeProps = {
  area?: ProblemArea;
  className?: string;
  code?: string | null;
  message?: string | null;
  /** "banner" for a page or panel, "inline" for a table row or list item. */
  variant?: "banner" | "inline";
};

/**
 * Shows a sync problem as: what went wrong, what to do, and the original message.
 * Renders nothing when there is no problem.
 */
export function SyncProblemNotice({ area, className, code, message, variant = "banner" }: SyncProblemNoticeProps) {
  const explanation = explainSyncProblem({ area, code, message });
  if (!explanation) {
    return null;
  }

  const details = cleanProblemMessage(message);
  const showDetails = Boolean(details) && details !== explanation.title && !explanation.quotesMessage;
  const waiting = Boolean(explanation.retriesAutomatically);

  if (variant === "inline") {
    return (
      <div className={cn("max-w-[320px] space-y-0.5 text-xs", className)}>
        <p className={cn("font-semibold", waiting ? "text-amber-800" : "text-rose-700")}>{explanation.title}</p>
        <p className="text-slate-600">{explanation.fix}</p>
        {showDetails ? (
          <p className="line-clamp-3 text-[11px] text-slate-400" title={details}>
            Details: {details}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={cn(
        "flex gap-3 rounded-xl border px-3 py-2.5 text-sm",
        waiting ? "border-amber-200 bg-amber-50 text-amber-900" : "border-rose-200 bg-rose-50 text-rose-900",
        className,
      )}
    >
      {waiting ? <IconRefresh className="mt-0.5 h-4 w-4 shrink-0" /> : <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0 space-y-1">
        <p className="font-semibold">{explanation.title}</p>
        <p className="text-slate-700">
          <span className="font-medium">What to do: </span>
          {explanation.fix}
        </p>
        {showDetails ? <p className="break-words text-xs text-slate-500">Details: {details}</p> : null}
      </div>
    </div>
  );
}

/**
 * Shows an error as a toast. Errors NSDC_SIDH sent that the guide recognises get the plain
 * explanation and what to do, with the original text underneath; anything else is shown as it is.
 */
export function toastSyncProblem(message: string, area?: ProblemArea, code?: string | null) {
  const explanation = explainSyncProblem({ area, code, message }, { fallback: false });
  if (!explanation) {
    toast.error(message);
    return;
  }

  toast.error(explanation.title, {
    description: explanation.quotesMessage ? explanation.fix : `${explanation.fix} Details: ${cleanProblemMessage(message)}`,
    duration: 15000,
  });
}

/** The same for a failed request: the server also names the problem, which explains it better than its text. */
export function toastApiProblem(error: unknown, fallback: string, area?: ProblemArea) {
  toastSyncProblem(error instanceof ClientApiError ? error.message : fallback, area, error instanceof ClientApiError ? error.code : null);
}
