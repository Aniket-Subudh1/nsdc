/** Plain words for the status codes the app stores, so no screen or Excel file shows a code. */
const STATUS_LABELS: Record<string, string> = {
  active: "Running",
  cancelled: "Cancelled",
  completed: "Finished",
  dead_letter: "Could not be sent",
  draft: "Being prepared",
  failed: "Sending failed",
  linked: "On SIDH",
  manual_review: "Please check",
  not_enrolled: "Not on SIDH yet",
  not_queued: "Not sent yet",
  not_synced: "Not sent yet",
  processing: "Sending now",
  queued: "Waiting to be sent",
  ready: "Ready to start",
  succeeded: "Sent",
  synced: "On SIDH",
};

export const plainStatus = (status: string) => STATUS_LABELS[status] ?? status.replace(/_/g, " ");
