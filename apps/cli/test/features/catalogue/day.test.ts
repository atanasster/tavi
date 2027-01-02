import {
  HOME_CHART_STEPS,
  HOME_HISTORY_STEP_S,
  lastDayFrom,
  type CapabilityRef,
  type CatalogueEntry,
  type ControlNow,
  type HomeHistoryOf,
  type HomeHistoryStretch,
  type HomeThing,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { daysOf } from "../../../src/features/catalogue/day.js";

/** The last 24 hours of what a home remembers: what it keeps is made up here, and only how a day is made of it is tried. */

const NOW = Date.parse("2026-06-01T12:34:00.000Z");
const FROM = lastDayFrom(NOW);
const STEP_MS = HOME_HISTORY_STEP_S * 1_000;
/** A stretch that began so many ten minutes into the day. */
const stretch = (place: number, low: number, mean: number, high: number): HomeHistoryStretch => ({
  at: FROM / 1_000 + place * HOME_HISTORY_STEP_S,
  low,
  mean,
  high,
  covered: HOME_HISTORY_STEP_S,
});

const HALL: CatalogueEntry = {
  id: "device:hall",
  is: "device",
  name: "Hall",
  types: [],
  capabilities: [
    { name: "temperature", sort: "read", type: "number", of: "temperatureC", unit: "Cel", remembered: true },
    { name: "humidity", sort: "read", type: "number", of: "humidityPct", unit: "%" },
  ],
};
const PLUG: CatalogueEntry = {
  id: "fake:3",
  is: "thing",
  types: ["plug"],
  capabilities: [
    { name: "power", sort: "read", type: "number", unit: "W", part: "1", remembered: true },
    { name: "energy", sort: "read", type: "number", unit: "kWh", part: "1", remembered: true },
  ],
};
const THINGS: readonly HomeThing[] = [{ id: "device:hall/temperature", kind: "sensor", has: [{ is: "temperature" }] }];
const reads = (entry: string, name: string, part?: string): CapabilityRef => ({
  entry,
  sort: "read",
  name,
  ...(part === undefined ? {} : { part }),
});

function home(kept: Record<string, readonly HomeHistoryStretch[] | undefined>) {
  const asked: (HomeHistoryOf & { readonly from: number })[] = [];
  const days = async (refs: readonly CapabilityRef[], now: readonly ControlNow[] = refs.map(() => ({}))) =>
    await daysOf(
      {
        nowMs: () => NOW,
        kept: async (of, from) => {
          asked.push({ ...of, from });
          return kept[`${of.sensor} ${of.is}`];
        },
      },
      { entries: [HALL, PLUG], things: THINGS },
      refs,
      now,
    );
  return { asked, days };
}

describe("the last 24 hours of what a home remembers", () => {
  it("is every ten minutes that was kept, where it was kept, in the unit it is read in, and nothing between them", async () => {
    const { asked, days } = home({
      "device:hall/temperature temperature": [
        stretch(0, 198, 201, 204),
        stretch(2, 210, 214, 219),
        stretch(HOME_CHART_STEPS - 1, 220, 221, 222),
      ],
      "fake:3/1 power": [stretch(5, 0, 1_500, 2_000_000)],
    });
    const answer = await days([reads("device:hall", "temperature"), reads("fake:3", "power", "1")]);
    expect(answer).toMatchObject({ from: FROM, stepMs: STEP_MS });
    const [temperature, power] = answer?.days ?? [];
    expect(temperature?.steps).toHaveLength(HOME_CHART_STEPS);
    expect(temperature?.steps?.slice(0, 4)).toEqual([[19.8, 20.1, 20.4], null, [21, 21.4, 21.9], null]);
    expect(temperature?.steps?.at(-1)).toEqual([22, 22.1, 22.2]);
    expect(temperature?.steps?.filter((step) => step !== null)).toHaveLength(3);
    // What a thing draws is kept in milliwatts, and read in watts.
    expect(power?.steps?.[5]).toEqual([0, 1.5, 2_000]);
    // Each is asked of the series that keeps it, from the day's beginning.
    expect(asked).toEqual([
      { sensor: "device:hall/temperature", is: "temperature", from: FROM },
      { sensor: "fake:3/1", is: "power", from: FROM },
    ]);
  });

  it("has no day of what is not remembered, of a counter and of what nobody has, and a day of nothing where nothing was kept", async () => {
    const { asked, days } = home({
      // What was kept before the day began, and what a clock that ran ahead wrote after it, are no part of it.
      "device:hall/temperature temperature": [stretch(-1, 1, 2, 3), stretch(HOME_CHART_STEPS, 1, 2, 3)],
    });
    const answer = await days([
      reads("device:hall", "humidity"),
      reads("fake:3", "energy", "1"),
      reads("fake:9", "power"),
      reads("device:hall", "temperature"),
    ]);
    // Remembered, and nothing of it kept in the day: every ten minutes are there and empty, for a page to say so.
    expect(answer?.days).toEqual([{}, {}, {}, { steps: Array.from({ length: HOME_CHART_STEPS }, () => null) }]);
    expect(asked).toHaveLength(1);
  });

  it("tells nobody of a day more than a read of the same tells them, and asks nothing of what it does not tell", async () => {
    const { asked, days } = home({ "device:hall/temperature temperature": [stretch(0, 1, 2, 3)] });
    const answer = await days(
      [reads("device:hall", "temperature"), reads("fake:3", "power", "1")],
      [{ untold: "admin" }, { untold: "gone" }],
    );
    expect(answer?.days).toEqual([{ untold: "admin" }, { untold: "gone" }]);
    expect(asked).toEqual([]);
  });

  it("says that it could not be read, where what the home keeps could not: a day left out would say that nothing is remembered", async () => {
    const { days } = home({ "fake:3/1 power": [stretch(0, 1, 2, 3)] });
    expect(await days([reads("fake:3", "power", "1"), reads("device:hall", "temperature")])).toBeUndefined();
  });
});
