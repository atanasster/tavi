import { describe, expect, it } from "vitest";

import { FAULT_LIMITS, FaultsMessageSchema, hearsOfFaults, LINK_MAX_LINE, permitsWhole, type Permit } from "../src/index.js";

describe("the faults a device says it has", () => {
  const longest = {
    ...{ type: "faults", list: "f".repeat(32), from: "9".repeat(16), ageS: 4_294_967_295, n: FAULT_LIMITS.codes - 1, last: false },
    codes: Array.from({ length: FAULT_LIMITS.piece }, () => "W".repeat(16)),
    more: false,
  };

  it("come in pieces that fit the shortest line a client reads", () => {
    expect(FaultsMessageSchema.safeParse(longest).success).toBe(true);
    // A line's frame around it: its version, its sequence, its type and its checksum.
    expect(JSON.stringify(longest).length + 32).toBeLessThan(LINK_MAX_LINE);
  });

  it("have no room for a chassis number, a place or a date", () => {
    for (const code of ["WVWZZZ1JZXW000001", "42.69,23.32", "2026-12-30T18:40Z"])
      expect(FaultsMessageSchema.safeParse({ ...longest, codes: [code] }).success).toBe(false);
  });
});

describe("a permit to hear of faults", () => {
  it("brings no other with it, and comes with reading", () => {
    expect(permitsWhole(["faults"])).toEqual(["faults"]);
    expect(permitsWhole(["faults", "read"])).toEqual(["see", "read", "faults"]);
    expect(permitsWhole(["see"])).toEqual(["see"]);
    expect(permitsWhole([])).toEqual([]);
    const hears = (...can: Permit[]): boolean => hearsOfFaults(can);
    expect([hears("faults"), hears("see", "read"), hears("see", "operate", "look", "presence", "configure")]).toEqual([true, true, false]);
  });
});
