export function formatSyncedSidhSub(synced: number, enrolled: number): string {
  const syncRate = !enrolled ? "0%" : `${Math.round((synced / enrolled) * 100)}%`;
  const pending = Math.max(0, enrolled - synced);
  if (pending <= 0) {
    return `${syncRate} on SIDH`;
  }

  return `${syncRate} on SIDH · ${pending.toLocaleString("en-IN")} not yet`;
}
