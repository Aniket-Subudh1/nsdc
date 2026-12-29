import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { ACTIVITY_LABELS } from "@/lib/activity-labels";

describe("the activity list", () => {
  it("has a plain sentence for everything the app writes into the log", () => {
    const found = execFileSync("grep", ["-rhoE", String.raw`"(admin|attendance|auth|batch|candidate|masters)\.[a-z_]+(\.[a-z_]+)*"`, "lib/server/services"], { encoding: "utf8" });
    // The same kind of name is used for requests to SIDH; those are not activities.
    const requests = ["auth.csrf.fetch", "auth.login", "batch.create", "batch.enroll_candidate", "batch.training_assessment_submit", "candidate.register"];
    const actions = [...new Set(found.split("\n").filter(Boolean).map((name) => name.slice(1, -1)))].filter((name) => !requests.includes(name));
    expect(actions.length).toBeGreaterThan(50);
    expect(actions.filter((action) => !ACTIVITY_LABELS[action])).toEqual([]);
  });
});
