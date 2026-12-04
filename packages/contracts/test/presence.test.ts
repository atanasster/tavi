import { describe, expect, it } from "vitest";

import { presenceHolds } from "../src/presence.js";

describe("presenceHolds", () => {
  it("holds what can wait while the person is away, on a call or busy, and never while unknown", () => {
    expect(presenceHolds(undefined)).toBe(false);
    expect(presenceHolds({ presence: "unknown" })).toBe(false);
    expect(presenceHolds({ presence: "present" })).toBe(false);
    expect(presenceHolds({ presence: "away" })).toBe(true);
    expect(presenceHolds({ presence: "present", micInUse: true })).toBe(true);
    expect(presenceHolds({ presence: "present", busy: true })).toBe(true);
    expect(presenceHolds({ presence: "unknown", busy: true })).toBe(true);
    expect(presenceHolds({ presence: "present", busy: false, micInUse: false })).toBe(false);
  });
});
