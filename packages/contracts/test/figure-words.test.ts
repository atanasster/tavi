import { describe, expect, it } from "vitest";

import {
  figureTyped,
  figureWords,
  HOME_POWER,
  kindsToShow,
  lengthsToChoose,
  saidFigure,
  saidMeasured,
  unitWords,
  whenShown,
} from "../src/index.js";

const said = (value: number, unit?: string, locale: "bg" | "en" = "en"): string =>
  figureWords(locale, value, unit).replaceAll("\u00a0", " ");

describe("a figure in a person's words", () => {
  it("has the unit as people write it, and no unit where there is none", () => {
    expect([said(-2.7, "Cel"), said(-2.7, "Cel", "bg"), said(45, "%"), said(1_013.2, "hPa"), said(87.41, "kOhm")]).toEqual([
      "-2.7 °C",
      "-2,7 °C",
      "45%",
      "1,013 hPa",
      "87.41 kΩ",
    ]);
    expect([said(3, "1"), said(3), said(-0, "Cel"), said(12, "{pumps}/h")]).toEqual(["3", "3", "0 °C", "12 {pumps}/h"]);
    expect([unitWords("Cel"), unitWords("1"), unitWords("toString")]).toEqual(["°C", undefined, "toString"]);
  });

  it("is to four digits that count, whole from a thousand, and the same figure wherever it is said", () => {
    expect([saidFigure(2_000.4), saidFigure(1_234.56), saidFigure(21.437), saidFigure(3), saidFigure(12.34)]).toEqual([
      2_000, 1_235, 21.44, 3, 12.34,
    ]);
    // A mains meter's reading is cut by what it measures: a watt to a tenth, a kilowatt-hour to a hundredth, a volt whole.
    expect([
      saidMeasured("power", 12.34),
      saidMeasured("energy", 0.236),
      saidMeasured("voltage", 229.6),
      saidMeasured("current", 0.537),
    ]).toEqual([12.3, 0.24, 230, 0.54]);
    expect([saidMeasured("level", 40.25), Object.is(saidMeasured("power", -0.04), 0)]).toEqual([40.25, true]);
    // The unit does not say how fine it is read: a battery's volts and a sensor's milliamperes keep their digits.
    expect([saidFigure(3.72), saidFigure(12.6), saidFigure(0.004)]).toEqual([3.72, 12.6, 0.004]);
    expect([said(3.72, "V"), said(0.004, "A")]).toEqual(["3.72 V", "0.004 A"]);
    expect(Object.is(saidFigure(-0), 0)).toBe(true);
    expect([said(2_000.4, "W"), said(12.34, "W"), said(2_000.4, "W", "bg")]).toEqual(["2,000 W", "12.34 W", "2000 W"]);
  });

  it("has a time in the longest it is a whole number of", () => {
    expect([said(600, "s"), said(60, "s"), said(90, "s"), said(3_600, "s"), said(0, "s"), said(1_440, "min")]).toEqual([
      "10 minutes",
      "1 minute",
      "90 seconds",
      "1 hour",
      "0 seconds",
      "1 day",
    ]);
    expect([said(600, "s", "bg"), said(60, "s", "bg")]).toEqual(["10 минути", "1 минута"]);
  });
});

describe("a figure that was typed", () => {
  it("has a comma or a point, and is none where it is no figure", () => {
    expect(["18,6", " -2.7 ", "0"].map(figureTyped)).toEqual([18.6, -2.7, 0]);
    expect(["", " ", "warm", "1,2,3", "Infinity"].map(figureTyped)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("a time to choose", () => {
  it("is one that the setting takes, with what is chosen now", () => {
    const every = { min: 60, max: 3_600, step: 60, unit: "s" };
    expect(lengthsToChoose(every, 600)).toEqual([60, 120, 300, 600, 900, 1_200, 1_800, 3_600]);
    expect(lengthsToChoose(every, 420)).toContain(420);
    expect(lengthsToChoose({ min: 1, max: 24, step: 1, unit: "h" }, undefined)).toEqual([1, 2, 3, 6, 12, 24]);
    // From 15 seconds, by the 20: a minute is none of them.
    expect(lengthsToChoose({ min: 15, max: 75, step: 20, unit: "s" }, undefined)).toBeUndefined();
    // Its ends can be chosen, never among them, and a whole number has no halves of an hour.
    expect(lengthsToChoose({ min: 0, max: 7_000, unit: "s" }, undefined)).toEqual(expect.arrayContaining([0, 60, 3_600, 7_000]));
    expect(lengthsToChoose({ type: "integer", min: 0, max: 24, unit: "h" }, undefined)?.every(Number.isInteger)).toBe(true);
    // What sums of tenths leave is no step missed.
    expect(lengthsToChoose({ min: 0, max: 3, step: 0.1, unit: "min" }, undefined)).toEqual(expect.arrayContaining([1, 2, 3]));
  });

  it("is none of what is no time, or has no range", () => {
    expect(lengthsToChoose({ min: -10, max: 10, step: 0.1, unit: "Cel" }, 0)).toBeUndefined();
    expect(lengthsToChoose({ unit: "s" }, 5)).toBeUndefined();
  });
});

describe("what a screen may show", () => {
  it("is each kind once and in order, by its name, and what it shows already though the home has it no more", () => {
    const has = [{ kind: "of:turbidity", title: "Cloudiness" }, { kind: "doors" }, { kind: "humidity" }] as const;
    expect(kindsToShow("en", has, ["humidity", "of:soilMoisture", "co2"])).toEqual([
      { kind: "humidity", name: "Humidity" },
      { kind: "co2", name: "CO₂" },
      { kind: "doors" },
      { kind: "of:turbidity", name: "Cloudiness" },
      { kind: "of:soilMoisture", name: "Soil moisture" },
    ]);
    // What the rooms draw is Tavi's own to name.
    expect(kindsToShow("bg", [{ kind: HOME_POWER }], [])).toEqual([{ kind: HOME_POWER, name: "Ток" }]);
    // Two that their makers call the same are told apart.
    const same = (["of:a", "of:b"] as const).map((kind) => ({ kind, title: "Level" }));
    expect(kindsToShow("en", same, []).map(({ name }) => name)).toEqual(["Level (a)", "Level (b)"]);
  });

  it("is shown always, once somebody asks, or never, and is none of these where that is not so of all of it", () => {
    const screen = { shows: ["doors", "alarms"], asked: ["co2"] } as const;
    expect(whenShown(screen, ["alarms", "doors"])).toBe("always");
    expect(whenShown(screen, ["co2"])).toBe("asked");
    expect(whenShown(screen, ["noise"])).toBe("never");
    expect(whenShown(screen, ["co2", "doors"])).toBeUndefined();
    expect(whenShown(screen, ["doors", "noise"])).toBeUndefined();
  });
});
