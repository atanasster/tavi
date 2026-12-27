import { describe, expect, it } from "vitest";

import { figureChoices, figuresOf } from "../../../src/features/device/answer-figures.js";
import { checkedFigures } from "../../../src/features/device/brief.js";

/** The numbers of an answer that was a table, for a screen that draws them. */

const TODAY = { year: 2026, month: 12, day: 8, weekday: 2 };
const choicesOf = (...outputs: unknown[]) => figureChoices(outputs, TODAY, "Europe/Sofia");
const drawn = (...outputs: unknown[]) =>
  choicesOf(...outputs).map(({ column, unit, draws }) => ({ column, ...(unit === undefined ? {} : { unit }), ...draws }));

describe("a tool's table as something to draw", () => {
  it("is bars where its rows are days, each in its place and an unknown one left out", () => {
    const rows = [
      { date: "2026-12-08", used: 11.24, note: "so far" },
      { date: "2026-12-06", used: 9, note: "" },
      { date: "2026-12-05T00:00:00Z", used: null, note: "" },
      { date: "2026-12-03", used: 14, note: "" },
    ];
    expect(drawn({ days: rows })).toEqual([{ column: "used", kind: "bars", days: [null, 140, null, null, 90, null, 112] }]);
    const month = Array.from({ length: 30 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, kwh: i }));
    const [bars] = drawn(month);
    expect(bars).toMatchObject({ kind: "bars", days: { length: 30 } });
    // The days before those are in no place on the glass, and those after the last row are not known.
    expect((bars as { days: unknown }).days).toEqual([
      ...Array.from({ length: 22 }, (_, i) => (i + 8) * 10),
      ...Array.from({ length: 8 }, () => null),
    ]);
  });

  it("puts a day that is given as a moment of another zone where it is at home", () => {
    const days = (...dates: readonly string[]) =>
      (drawn(dates.map((date, i) => ({ date, v: i + 1 })))[0] as { days?: unknown } | undefined)?.days;
    const last = [null, null, null, null, 10, 20, 30];
    // Midnight in Sofia, by the clock of UTC and by its own.
    expect(days("2026-12-05T22:00:00Z", "2026-12-06T22:00:00.000Z", "2026-12-07 22:00:00Z")).toEqual(last);
    expect(days("2026-12-06T00:00:00+02:00", "2026-12-07T00:00:00+02:00", "2026-12-08T00:00:00+02:00")).toEqual(last);
    // A day alone, as many write it; and a time with no zone, which is the home's.
    expect(days("2026-12-06T00:00:00Z", "2026-12-07T00:00:00Z", "2026-12-08T00:00:00Z")).toEqual(last);
    expect(days("2026-12-06T23:30:00", "2026-12-07T23:30:00", "2026-12-08T23:30:00")).toEqual(last);
  });

  it("is none where a day is still to come or there twice, or a figure is below nothing", () => {
    const three = (dates: readonly string[], values: readonly number[]) => dates.map((date, i) => ({ date, v: values[i] }));
    expect(drawn(three(["2026-12-07", "2026-12-08", "2026-12-09"], [1, 2, 3]))).toEqual([]);
    expect(drawn(three(["2026-12-06", "2026-12-07", "2026-12-07"], [1, 2, 3]))).toEqual([]);
    expect(drawn(three(["2026-12-06", "2026-12-07", "2026-12-08"], [1, -2, 3]))).toEqual([]);
    expect(drawn(three(["2026-12-07", "2026-12-08"], [1, 2]))).toEqual([]);
  });

  it("is parts where its rows are named, without the row of the whole", () => {
    const parts = {
      kind: "parts",
      parts: [
        { name: "Heating", value: 124 },
        { name: "Water", value: 40 },
      ],
    };
    expect(drawn("| Use | Energy (kWh) |\n|---|---:|\n| Heating | 12.4 |\n| Water | 4 |\n| Total | 16.4 |")).toEqual([
      { column: "Energy (kWh)", unit: "kWh", ...parts },
    ]);
    expect(drawn("use,cost\nHeating,€12.40\nWater,€4.00")).toEqual([{ column: "cost", unit: "€", ...parts }]);
    expect(drawn(JSON.stringify({ energy: { Heating: 12.4, Water: 4 } }))).toEqual([{ column: "energy", ...parts }]);
  });

  it("knows the row of the whole by what it is as much as by its name", () => {
    const uses = (total: string, value: number) =>
      drawn(`| Use | kWh |\n|---|---|\n| Heating | 12 |\n| Water | 4 |\n| ${total} | ${String(value)} |`).flatMap((one) =>
        "parts" in one ? one.parts.map(({ name }) => name) : [],
      );
    for (const total of ["Total", "Grand total", "**Total**", "totalKwh", "Общо", "Обща сума", "Sum"])
      expect(uses(total, 16), total).toEqual(["Heating", "Water"]);
    expect(uses("All-purpose cleaner", 3)).toEqual(["Heating", "Water", "All-purpose cleaner"]);
    // As much as the others with no word for it, and a total that they do not make: what the parts are cannot be told.
    expect(uses("House", 16)).toEqual([]);
    expect(uses("Total", 40)).toEqual([]);
    expect(drawn("use;n\nHeating;5\nWater;5")).toHaveLength(1);
  });

  it("is none of what may be read as two numbers, nor of a part that is not known", () => {
    expect(drawn("use;n\nHeating;1,234\nWater;4")).toEqual([]);
    expect(drawn("use;n\nHeating;1.234\nWater;980")).toEqual([]);
    expect(drawn("who;n\nAna;$1.2M\nIvo;$900K")).toEqual([]);
    expect(drawn("use;n\nHeating;-\nWater;4")).toEqual([]);
    expect(drawn("use;n\nHeating;many\nWater;4")).toEqual([]);
    expect(drawn("use;n\nHeating;4 kWh\nWater;4 m³")).toEqual([]);
    expect(drawn("A sentence, and another.\nNo table; at all")).toEqual([]);
    expect(drawn([{ use: "Heating", n: 4 }], 7, null, "{", [])).toEqual([]);
    expect(drawn(Array.from({ length: 9 }, (_, i) => ({ use: `Use ${String.fromCodePoint(65 + i)}`, n: i })))).toEqual([]);
  });

  it("is none of a table that was cut, whose first rows are not the whole", () => {
    expect(drawn("use;n\nHeating;4\nWater;5\nOth…[900 characters left out]…\nLight;3")).toEqual([]);
    expect(drawn([{ use: "Heating", n: 4 }, { use: "Water", n: 5 }, "…[9 more items left out]"])).toEqual([]);
    expect(drawn([{ a: 1, b: 2 }, "… [9 items left out of this earlier result] …"])).toEqual([]);
    expect(drawn("use,n\nHeating,4\nWater,5\n… [900 characters left out of this earlier result] …\nLights,3\nOven,7")).toEqual([]);
    expect(drawn({ body: "use,n\nHeating,4\nWater,5\nLights,3", truncated: true })).toEqual([]);
    expect(drawn({ body: "use,n\nHeating,4\nWater,5", truncated: false })).toHaveLength(1);
  });

  it("is none of a table with a row of other cells than its head, and is one under words with a comma", () => {
    expect(drawn('use,n\nHeating,4\nWater,5\n"Fridge, freezer",3\nLights,2\nOven,1')).toEqual([]);
    expect(drawn("Here it is, by use:\n| use | n |\n| Heating | 4 |\n| Water | 5 |\nThat is all, for now.")).toHaveLength(1);
  });

  it("goes by a row's name, and not by the id beside it", () => {
    const rows = [
      { id: "a7f", name: "Heating", n: 4 },
      { id: "b2c", name: "Water", n: 5 },
    ];
    expect(drawn(rows)).toMatchObject([{ parts: [{ name: "Heating" }, { name: "Water" }] }]);
  });

  it("names each column that can be picked apart from the others", () => {
    const rows = [
      { use: "Heating", a: 1, b: 2 },
      { use: "Water", a: 3, b: 4 },
    ];
    expect(choicesOf(rows, rows).map(({ column }) => column)).toEqual(["a", "b", "a 2", "b 2"]);
  });
});

describe("the column that a model picked", () => {
  const table = [
    { use: "Heating", kwh_used: 12.4 },
    { use: "Water", kwh_used: 4 },
  ];
  const choices = choicesOf(table);
  const source = { question: "What uses the most energy?", reply: "Heating, twelve kWh of sixteen.", tools: JSON.stringify(table) };
  const picked = (answer: object) => checkedFigures(JSON.stringify(answer), choices, source);

  it("is drawn with the tool's own figures, whatever else the model wrote", () => {
    const parts = [
      { name: "Heating", value: 124 },
      { name: "Water", value: 40 },
    ];
    expect(picked({ kind: "parts", column: "kwh_used", title: "Energy", unit: "kWh", parts: [{ name: "Cats", value: 9 }] })).toEqual({
      kind: "parts",
      title: "Energy",
      unit: "kWh",
      parts,
    });
    // A title with a figure that nobody gave, and a unit that nobody said, are left out.
    expect(picked({ kind: "parts", column: "kwh_used", title: "77% heating", unit: "leva" })).toEqual({
      kind: "parts",
      title: "kwh used",
      parts,
    });
  });

  it("is none where it picked none that there is", () => {
    expect(picked({ kind: "bars", column: "kwh_used", title: "Energy" })).toBeUndefined();
    expect(picked({ kind: "parts", column: "cost", title: "Energy" })).toBeUndefined();
    expect(checkedFigures("no JSON", choices, source)).toBeUndefined();
    expect(checkedFigures("null", choices, source)).toBeUndefined();
  });

  it("is cut to what the screen's message takes", () => {
    const [choice] = choices;
    if (choice === undefined) throw new Error("no choice");
    expect(figuresOf(choice, "w".repeat(60), "a long unit")).toMatchObject({ title: `${"w".repeat(23)}…` });
    expect(figuresOf(choice, "w", "a long unit")).not.toHaveProperty("unit");
  });
});
