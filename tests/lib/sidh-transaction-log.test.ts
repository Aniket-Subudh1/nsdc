import { describe, expect, it } from "vitest";

import { truncateTransactionPayload } from "@/lib/server/models/sidh-api-transaction";

describe("truncateTransactionPayload", () => {
  it("keeps the batch ID and learner count when a large request is cut short", () => {
    // 80 assessments are about 38,000 characters; without the ID the batch could never be found in the log again.
    const payload = { batchId: 4049550, candidates: Array.from({ length: 80 }, (_, index) => ({ candidateID: `CAN_${index}`, notes: "x".repeat(400) })) };

    expect(truncateTransactionPayload(payload)).toMatchObject({ _truncated: true, batchId: 4049550, learnerCount: 80 });
  });

  it("leaves small requests as they are", () => {
    const payload = { batchId: 1, candidateIds: ["CAN_1"] };
    expect(truncateTransactionPayload(payload)).toBe(payload);
  });
});
