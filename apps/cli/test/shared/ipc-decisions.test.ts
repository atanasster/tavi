import { TaviError } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { refusalFrom } from "../../src/shared/ipc-decisions.js";

describe("refusalFrom", () => {
  it("says that the store had no room for the request, which a page then asks again for what it reads", () => {
    const full = new TaviError("BUDGET_EXCEEDED", "Database request queue is full", {
      details: { mutationOutcome: "not-dispatched", queued: 64 },
    });
    expect(refusalFrom(full).error).toEqual({
      code: "BUDGET_EXCEEDED",
      message: "Database request queue is full",
      details: { mutationOutcome: "not-dispatched" },
    });
    expect(refusalFrom(full, { settled: true }).error.details).toEqual({ settled: true, mutationOutcome: "not-dispatched" });
  });

  it("keeps every other detail to itself, unless a command hands it over", () => {
    const failed = new TaviError("UNAVAILABLE", "The store is closing", { details: { mutationOutcome: "unknown", path: "/data" } });
    expect(refusalFrom(failed).error).toEqual({ code: "UNAVAILABLE", message: "The store is closing" });
    expect(refusalFrom(new TaviError("BUDGET_EXCEEDED", "Too many", { details: { limit: 3 } })).error.details).toBeUndefined();
  });
});
