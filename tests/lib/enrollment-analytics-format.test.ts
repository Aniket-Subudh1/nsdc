import { describe, expect, it } from "vitest";

import { formatSyncedSidhSub } from "@/lib/enrollment-analytics-format";

describe("formatSyncedSidhSub", () => {
  it("shows only the sync rate when every enrollment is synced", () => {
    expect(formatSyncedSidhSub(172, 172)).toBe("100% sync rate");
  });

  it("includes the pending SIDH count when enrollments are still waiting", () => {
    expect(formatSyncedSidhSub(92, 172)).toBe("53% sync rate · 80 awaiting SIDH");
  });
});
