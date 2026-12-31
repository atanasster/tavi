import { describe, expect, it } from "vitest";

import { canvasCoreEnglish } from "../src/locales/core-canvas.js";
import type { PowerSum, ThingNow } from "../src/things-ipc.js";
import { rememberedOf, sumsTogether, usedSaid } from "../src/things-view.js";

const DAYS = [null, 1, 2].map((kWh, at) => ({ day: `2026-12-1${String(at)}`, kWh }));
const SUM: PowerSum = { watts: 100, today: 2, usual: 1.5, days: DAYS };

describe("what several that are one draw", () => {
  const thing = (remember?: "month" | "year"): ThingNow => ({
    ...{ id: String(Math.random()), kind: "plug", state: "there", has: [] },
    ...(remember === undefined ? {} : { remember }),
  });
  const line = (...all: ThingNow[]) => ({ first: all[0] as ThingNow, all });

  it("is remembered where it is of all of them, for as long as it is of each", () => {
    expect(rememberedOf(line(thing("year"), thing("year")))).toBe("year");
    expect(rememberedOf(line(thing("year"), thing("month")))).toBe("month");
    expect(rememberedOf(line(thing("year"), thing()))).toBeUndefined();
  });

  it("is their sum, with what is usual only where it is known of each", () => {
    expect(sumsTogether([])).toBeUndefined();
    expect(sumsTogether([SUM])).toBe(SUM);
    expect(sumsTogether([SUM, { ...SUM, isWorkedOut: true }])).toEqual({
      ...{ watts: 200, today: 4, usual: 3, isWorkedOut: true },
      days: [null, 2, 4].map((kWh, at) => ({ day: `2026-12-1${String(at)}`, kWh })),
    });
    const { usual: _usual, ...young } = SUM;
    expect(sumsTogether([SUM, young, { watts: 5, days: [], unremembered: 1 }])).toEqual({
      ...{ watts: 205, today: 4, unremembered: 1 },
      days: [null, 2, 4].map((kWh, at) => ({ day: `2026-12-1${String(at)}`, kWh })),
    });
  });
});

it("what was used is said with what is worked out, what is left out and what nobody knows", () => {
  const said = (sum: PowerSum): string | undefined => usedSaid(sum, canvasCoreEnglish, "en")?.replaceAll("\u00a0", " ");
  expect(said(SUM)).toBe("2 kWh today, by now it is usually 1.5 kWh. 3 kWh in seven days");
  expect(said({ today: 2, days: DAYS, isWorkedOut: true, unremembered: 1 })).toBe(
    "about 2 kWh today, about 3 kWh in seven days · without 1 that is not remembered",
  );
  expect(said({ days: DAYS, unremembered: 2 })).toBe("3 kWh in seven days · without 2 that are not remembered");
  expect(said({ days: DAYS, isLearning: true })).toBe("Still learning what it uses");
  expect(said({ today: 0.4, days: DAYS, isLearning: true })).toBe("Still learning: 0.4 kWh so far");
  expect(said({ watts: 5, days: [], unremembered: 1 })).toBeUndefined();
});
