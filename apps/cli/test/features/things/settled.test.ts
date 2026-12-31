import { coreIn, loadCoreLocales } from "@tavi/contracts/locales/core-server";
import { describe, expect, it } from "vitest";

import { settledWords } from "../../../src/features/things/settled.js";

const words = (...of: [Parameters<typeof settledWords>[2], unknown]) => settledWords(coreIn("en"), "en", ...of);
const told = (...things: readonly Record<string, unknown>[]) => ({ note: "", rooms: [{ room: "Hall", things }] });
const light = (name: string, on?: unknown, more = {}) => ({ name, kind: "light", ...(on === undefined ? {} : { on }), ...more });

describe("the line a home's sentence is answered with", () => {
  it("says what was done, what did not answer and what stays on", () => {
    expect(words("done", { done: ["a", "b"] })).toBe("Done: a, b.");
    expect(words("done", { done: ["a", "b", "c", "d"], didNotAnswer: ["e"] })).toBe("Done: 4 lights and plugs. No answer from e.");
    expect(words("done", { done: ["a"], leftOnAsTheyMustStayOn: ["Fridge"] })).toBe("Done: a. Left on: Fridge.");
  });
  it("leaves to the model what takes more words", () => {
    for (const output of [{}, { done: ["a"], cannotDoThat: ["b"] }, { notTold: [{ thing: "a", why: "" }] }, "no", undefined])
      expect(words("done", output), JSON.stringify(output)).toBeUndefined();
    expect(words("on", told())).toBeUndefined();
    expect(words("on", told(light("a")))).toBeUndefined();
    expect(words("on", { ...told(light("a", true)), more: "9 more" })).toBeUndefined();
    expect(words("power", told(light("a", true)))).toBeUndefined();
    // A meter counts what the plug behind it counts too.
    expect(words("power", told({ name: "Mains", kind: "meter", watts: 300 }, { name: "TV", kind: "plug", watts: 90 }))).toBeUndefined();
  });
  it("says which are on, and which nobody knows of", () => {
    expect(words("on", told(light("a", true)))).toBe("a is on.");
    expect(words("on", told(light("a", false), light("b", [false, true]), light("c", true)))).toBe("On: b, c.");
    expect(words("on", told(light("a", false), light("b", false)))).toBe("Nothing is on.");
    expect(words("on", told(light("a", true, { note: "does not answer now" })))).toBe("No answer from a.");
    expect(words("on", told(...Array.from({ length: 10 }, (_, at) => light(`l${String(at)}`, true))))).toBe(
      "On: l0, l1, l2, l3, l4, l5, l6, l7, and 2 more.",
    );
  });
  it("says what they draw, as its language writes a number", async () => {
    const tv = { name: "TV", kind: "plug", watts: 1.46 };
    expect(words("power", told(tv))).toBe("TV: 1.5 watts now.");
    expect(words("power", told(tv, { name: "Heater", kind: "plug", watts: 1200.4 }))).toBe("1,202 watts now.");
    await loadCoreLocales(["bg"]);
    expect(settledWords(coreIn("bg"), "bg", "power", told(tv))).toBe("TV: 1,5 вата в момента.");
  });
});
