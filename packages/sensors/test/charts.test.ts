import { HomeChartSchema, instantForLocalTime, localDateTime, type HomeHistoryStretch } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { homeChartOf, homeDayOf } from "../src/index.js";

const ZONE = "Europe/Sofia";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (month: number, day: number, hour = 0, minute = 0, year = 2026): number =>
  instantForLocalTime({ year, month, day, hour, minute }, ZONE).getTime();
const ten = (ms: number, mean: number, more: Partial<HomeHistoryStretch> = {}): HomeHistoryStretch => ({
  at: Math.floor(ms / 600_000) * 600,
  low: mean - 5,
  mean,
  high: mean + 5,
  covered: 600,
  ...more,
});
/** Every ten minutes from `from` to `until`, as `mean` has them. */
const every = (from: number, until: number, mean: (ms: number) => number | undefined): readonly HomeHistoryStretch[] => {
  const all: HomeHistoryStretch[] = [];
  for (let ms = from; ms < until; ms += 10 * MINUTE) {
    const value = mean(ms);
    if (value !== undefined) all.push(ten(ms, value));
  }
  return all;
};
const chart = (stretches: readonly HomeHistoryStretch[], now: number, ago = 0, zone = ZONE) =>
  HomeChartSchema.parse(homeChartOf(stretches, { reading: "temperature", ago, now, zone }));

describe("a chart of what was remembered", () => {
  it("ends its last 24 hours with the ten minutes of now, and leaves a gap where it was", () => {
    const now = at(12, 3, 14, 27);
    const { day } = chart(
      [ten(now - 24 * HOUR, 1), ten(now - 24 * HOUR + 10 * MINUTE, 190), ten(now - 20 * MINUTE, 200), ten(now, 210)],
      now,
    );
    expect(day?.[0]).toBe(190);
    expect(day?.slice(-3)).toEqual([200, null, 210]);
    expect(day?.filter((read) => read !== null)).toHaveLength(3);
  });

  it("has nothing of what nobody knows, and says so by leaving it out", () => {
    expect(chart([], at(12, 3))).toEqual({});
    const old = chart([ten(at(11, 20, 9), 200)], at(12, 3, 12), 1);
    expect(old.day).toBeUndefined();
    expect(old.past?.filter((day) => day !== null)).toEqual([[195, 205, 200]]);
  });

  it("goes from midnight to midnight on a day before today, by the clock on the wall", () => {
    const now = at(12, 3, 9);
    const wall = (ms: number): number => {
      const { day, hour, minute } = localDateTime(new Date(ms), ZONE);
      return day * 200 + hour * 6 + Math.floor(minute / 10);
    };
    const stretches = every(now - 26 * 24 * HOUR, now, wall);
    const { day, past, hours } = chart(stretches, now, 2);
    expect(day).toEqual(Array.from({ length: 144 }, (_, step) => 200 + step));
    expect(past?.at(-3)).toEqual([200 - 5, 343 + 5, 272]);
    // Today has only begun.
    expect(past?.at(-1)?.[1]).toBe(600 + 9 * 6 - 1 + 5);
    expect(past?.slice(0, 3)).toEqual([null, null, null]);
    expect(hours).toHaveLength(168);
  });

  it("is as long as the day was when the clock is changed", () => {
    // Forward on 29 March at three o'clock, and back on 25 October at four.
    for (const [month, changed, skipped, twice] of [
      [3, 29, 3, undefined],
      [10, 25, undefined, 3],
    ] as const) {
      const begin = at(month, changed);
      const end = at(month, changed + 1);
      const stretches = every(begin, end, (ms) => localDateTime(new Date(ms), ZONE).hour * 10 + (ms - begin >= 4 * HOUR ? 2 : 0));
      expect(stretches).toHaveLength(skipped === undefined ? 150 : 138);
      const { day } = chart(stretches, at(month, changed + 1, 10), 1);
      const hourly = Array.from({ length: 24 }, (_, hour) => day?.[hour * 6 + 2]);
      expect(hourly).toEqual(
        Array.from({ length: 24 }, (_, hour) => {
          if (hour === skipped) return null;
          // The two of them are one, each for as long as it was.
          if (hour === twice) return 31;
          // Four hours after midnight it is five by a clock that was put forward.
          return hour * 10 + (hour > (skipped ?? 3) + (skipped === undefined ? 0 : 1) ? 2 : 0);
        }),
      );
    }
  });

  it("weighs a usual week by how long each was known, from Monday, over the last four", () => {
    // A Thursday.
    const now = at(12, 3, 12);
    const monday = [at(11, 30, 8), at(11, 23, 8), at(11, 9, 8)] as const;
    const { hours } = chart(
      [
        ten(at(11, 2, 8), 900),
        ten(monday[2], 200),
        ten(monday[1], 220, { covered: 300 }),
        ten(monday[0], 260),
        ten(at(11, 29, 23, 50), 150),
        ten(now, 210),
      ].sort((one, other) => one.at - other.at),
      now,
    );
    expect(hours?.[8]).toBe(Math.round((200 * 600 + 220 * 300 + 260 * 600) / 1_500));
    expect(hours?.[6 * 24 + 23]).toBe(150);
    expect(hours?.[3 * 24 + 12]).toBe(210);
    expect(hours?.filter((read) => read !== null)).toHaveLength(3);
  });

  it("draws a temperature in tenths and the others in whole ones, never minus nothing", () => {
    const now = at(12, 3, 12);
    const stretches = [ten(now, 474, { low: -4, high: 6_401 })];
    expect(homeChartOf(stretches, { reading: "co2", ago: 0, now, zone: ZONE }).past?.at(-1)).toEqual([0, 640, 47]);
    expect(homeChartOf(stretches, { reading: "temperature", ago: 0, now, zone: ZONE }).past?.at(-1)).toEqual([-4, 6_401, 474]);
  });

  it("begins its days where a zone does, a quarter of an hour off the others", () => {
    const zone = "Asia/Kathmandu";
    const midnight = instantForLocalTime({ year: 2026, month: 12, day: 2, hour: 0, minute: 0 }, zone).getTime();
    const { day } = chart([ten(midnight + 10 * MINUTE, 200)], midnight + 30 * HOUR, 1, zone);
    expect(day?.findIndex((read) => read !== null)).toBe(0);
  });

  it("has the last day in short, by the half-hour", () => {
    const now = at(12, 3, 14, 27);
    const day = homeDayOf([ten(now - 23 * HOUR - 50 * MINUTE, 190), ten(now - 10 * MINUTE, 200), ten(now, 210)], "temperature", now);
    expect(day).toHaveLength(48);
    expect([day[0], day[1], day.at(-1)]).toEqual([190, null, 205]);
    expect(homeDayOf([], "co2", now)).toEqual(Array.from({ length: 48 }, () => null));
  });
});
