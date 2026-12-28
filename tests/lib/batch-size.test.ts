import { describe, expect, it } from "vitest";

import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE, resolveBatchSize } from "@/lib/batch-size";

describe("resolveBatchSize", () => {
  it("defaults to the Farmer batch size when no value is given", () => {
    expect(resolveBatchSize()).toBe(DEFAULT_BATCH_SIZE);
    expect(resolveBatchSize(null)).toBe(DEFAULT_BATCH_SIZE);
  });

  it("keeps any valid size from 1 to 1000", () => {
    expect(resolveBatchSize(1)).toBe(1);
    expect(resolveBatchSize(80)).toBe(80);
    expect(resolveBatchSize(120)).toBe(120);
    expect(resolveBatchSize(MAX_BATCH_SIZE)).toBe(1000);
  });

  it("clamps values outside the SIDH-safe range", () => {
    expect(resolveBatchSize(0)).toBe(1);
    expect(resolveBatchSize(1001)).toBe(MAX_BATCH_SIZE);
  });
});
