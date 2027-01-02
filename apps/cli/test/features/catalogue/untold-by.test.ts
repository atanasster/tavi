import { describe, expect, it } from "vitest";

import { untoldBy } from "../../../src/features/catalogue/command.js";

const refused = (code: string) => ({ ok: false as const, error: { code, message: "no" } });

describe("why a device's facts were not told", () => {
  it("is an admin's to ask, or the device is gone, by what the owner refused", () => {
    expect(untoldBy(refused("NOT_AUTHORIZED"))).toBe("admin");
    expect(untoldBy(refused("NOT_FOUND"))).toBe("gone");
  });

  it("gives no reason where the read failed for another: the device is not said to have left the home", () => {
    for (const code of ["UNAVAILABLE", "INTERNAL", "INVALID_INPUT"]) expect(untoldBy(refused(code)), code).toBeUndefined();
  });
});
