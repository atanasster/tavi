import { describe, expect, it } from "vitest";

import { readThingCode, THING_APPS } from "../src/index.js";
import { CORE_CANVAS_EN } from "../src/locales/core-canvas-en.js";

describe("the code of a new thing", () => {
  it("is read as it is printed, typed, pasted or scanned", () => {
    for (const said of ["34970112332", "3497-011-2332", " 3497 011 2332 ", "3497\u2013011\u20132332"])
      expect(readThingCode(said), said).toBe("34970112332");
    expect(readThingCode("MT:Y.K9042C00KA0648G00")).toBe("MT:Y.K9042C00KA0648G00");
    expect(readThingCode("mt:y.k9042c00ka0648g00")).toBe("MT:Y.K9042C00KA0648G00");
  });

  it("with one digit wrong, or two in the other's place, is none", () => {
    for (let at = 0; at < 11; at += 1) {
      const digits = [..."34970112332"];
      digits[at] = String((Number(digits[at]) + 1) % 10);
      expect(readThingCode(digits.join("")), digits.join("")).toBeUndefined();
    }
    expect(readThingCode("43970112332")).toBeUndefined();
  });

  it("is nothing else that a box has on it", () => {
    for (const said of ["", "12345", "https://example.com", "MT:short", "WIFI:S:Home;T:WPA;P:x;;", "4006381333931"])
      expect(readThingCode(said), said).toBeUndefined();
  });
});

it("each app that may have it says what to do there, a step a line", () => {
  for (const { id } of THING_APPS) expect(CORE_CANVAS_EN[`things.app.${id}.steps`].split("\n").length, id).toBeGreaterThan(2);
});
