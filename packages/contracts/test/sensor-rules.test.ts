import { describe, expect, it } from "vitest";

import {
  lastNightOf,
  DEFAULT_SENSOR_QUIET_HOURS,
  SensorDebounceSchema,
  SensorTurnsPerHourSchema,
  formatSensorKindNumbers,
  formatSensorQuietHours,
  inSensorQuietHours,
  parseSensorKindNumbers,
  parseSensorQuietHours,
  quietHoursApplyTo,
  sensorQuietHoursOf,
} from "../src/index.js";

describe("sensor quiet hours", () => {
  it("cross midnight: quiet from the start and before the end, on the workspace's wall clock", () => {
    const night = { start: "22:00", end: "07:00" };
    expect(inSensorQuietHours(night, new Date("2026-12-03T21:59:00Z"), "UTC")).toBe(false);
    expect(inSensorQuietHours(night, new Date("2026-12-03T22:00:00Z"), "UTC")).toBe(true);
    expect(inSensorQuietHours(night, new Date("2026-12-04T03:00:00Z"), "UTC")).toBe(true);
    expect(inSensorQuietHours(night, new Date("2026-12-04T06:59:00Z"), "UTC")).toBe(true);
    expect(inSensorQuietHours(night, new Date("2026-12-04T07:00:00Z"), "UTC")).toBe(false);
    const lunch = { start: "12:00", end: "13:00" };
    expect(inSensorQuietHours(lunch, new Date("2026-12-03T12:30:00Z"), "UTC")).toBe(true);
    expect(inSensorQuietHours(lunch, new Date("2026-12-03T13:30:00Z"), "UTC")).toBe(false);
    expect(inSensorQuietHours(undefined, new Date("2026-12-03T23:00:00Z"), "UTC")).toBe(false);
  });

  it("are read in the workspace's zone, not the host's", () => {
    // 03:30 UTC is 22:30 the evening before in New York (EST, UTC-5): quiet there, not in UTC.
    const at = new Date("2026-12-04T03:30:00Z");
    const evening = { start: "22:00", end: "23:00" };
    expect(inSensorQuietHours(evening, at, "America/New_York")).toBe(true);
    expect(inSensorQuietHours(evening, at, "UTC")).toBe(false);
  });

  it("hold through a daylight-saving change inside them", () => {
    // Europe/Sofia springs forward at 03:00 local on 2026-03-29 (00:00 UTC → 01:00 UTC is 02:00 → 04:00 local).
    const night = { start: "22:00", end: "07:00" };
    expect(inSensorQuietHours(night, new Date("2026-03-28T23:30:00Z"), "Europe/Sofia")).toBe(true); // 01:30 EET
    expect(inSensorQuietHours(night, new Date("2026-03-29T01:30:00Z"), "Europe/Sofia")).toBe(true); // 04:30 EEST
    expect(inSensorQuietHours(night, new Date("2026-03-29T03:59:00Z"), "Europe/Sofia")).toBe(true); // 06:59 EEST
    expect(inSensorQuietHours(night, new Date("2026-03-29T04:00:00Z"), "Europe/Sofia")).toBe(false); // 07:00 EEST
    // And falls back on 2026-10-25 at 04:00 local: 07:00 local is 05:00 UTC after the change.
    expect(inSensorQuietHours(night, new Date("2026-10-25T04:30:00Z"), "Europe/Sofia")).toBe(true); // 06:30 EET
    expect(inSensorQuietHours(night, new Date("2026-10-25T05:00:00Z"), "Europe/Sofia")).toBe(false); // 07:00 EET
  });

  it("default to the hours the heartbeat is not active, else ten at night to eight", () => {
    expect(sensorQuietHoursOf(undefined, undefined)).toEqual(DEFAULT_SENSOR_QUIET_HOURS);
    expect(sensorQuietHoursOf(undefined, { start: "09:00", end: "18:00" })).toEqual({ start: "18:00", end: "09:00" });
    expect(sensorQuietHoursOf({ start: "23:00", end: "06:00" }, { start: "09:00", end: "18:00" })).toEqual({
      start: "23:00",
      end: "06:00",
    });
    expect(sensorQuietHoursOf("off", { start: "09:00", end: "18:00" })).toBeUndefined();
  });

  it("let only the safety kinds through", () => {
    expect(quietHoursApplyTo("presence.entered")).toBe(true);
    expect(quietHoursApplyTo("safety.smoke")).toBe(false);
  });

  it("are typed as HH:MM-HH:MM or off", () => {
    expect(parseSensorQuietHours("22:00-08:00")).toEqual({ start: "22:00", end: "08:00" });
    expect(parseSensorQuietHours(" OFF ")).toBe("off");
    expect(parseSensorQuietHours("22:00-22:00")).toBeUndefined();
    expect(parseSensorQuietHours("10pm-8am")).toBeUndefined();
    expect(parseSensorQuietHours("25:00-08:00")).toBeUndefined();
    expect(formatSensorQuietHours({ start: "22:00", end: "08:00" })).toBe("22:00-08:00");
  });
});

describe("last night", () => {
  const night = (now: string, hours?: { start: string; end: string }): readonly string[] => {
    const { from, until } = lastNightOf(hours, Date.parse(now), "Europe/Sofia");
    return [new Date(from).toISOString().slice(0, 16), new Date(until).toISOString().slice(0, 16)];
  };

  it("is the one that began yesterday evening, by the usual hours where there are none", () => {
    const last = ["2026-12-07T20:00", "2026-12-08T06:00"];
    // In the morning, late in the evening as the next one has begun, and in the middle of it.
    for (const now of ["2026-12-08T07:00Z", "2026-12-08T21:00Z", "2026-12-08T00:30Z"]) expect(night(now)).toEqual(last);
    expect(night("2026-12-08T07:00Z", { start: "23:30", end: "06:15" })).toEqual(["2026-12-07T21:30", "2026-12-08T04:15"]);
  });

  it("is today's once it began, where the hours are after midnight", () => {
    const hours = { start: "01:00", end: "07:00" };
    expect(night("2026-12-08T10:00Z", hours)).toEqual(["2026-12-07T23:00", "2026-12-08T05:00"]);
    expect(night("2026-12-07T22:30Z", hours)).toEqual(["2026-12-06T23:00", "2026-12-07T05:00"]);
  });

  it("is by the usual hours where the quiet ones are no night", () => {
    const usual = night("2026-12-08T10:00Z");
    // An afternoon, all but a morning, all but an evening, a day, and an evening alone.
    for (const [start, end] of [
      ["13:00", "15:00"],
      ["12:00", "09:00"],
      ["23:00", "20:00"],
      ["06:00", "22:00"],
      ["20:00", "23:30"],
    ] as const)
      expect(night("2026-12-08T10:00Z", { start, end })).toEqual(usual);
    expect(night("2026-12-08T10:00Z", { start: "20:00", end: "08:00" })).toEqual(["2026-12-07T18:00", "2026-12-08T06:00"]);
  });

  it("is by the clock on the wall in a night in which it is changed", () => {
    expect(night("2026-10-25T10:00Z")).toEqual(["2026-10-24T19:00", "2026-10-25T06:00"]);
    expect(night("2026-03-29T10:00Z")).toEqual(["2026-03-28T20:00", "2026-03-29T05:00"]);
  });
});

describe("per-kind sensor limits", () => {
  it("are typed as kind=number lists of known kinds, within range", () => {
    expect(parseSensorKindNumbers("presence.entered=120000, gesture.wave=30000", SensorDebounceSchema)).toEqual({
      "presence.entered": 120_000,
      "gesture.wave": 30_000,
    });
    expect(parseSensorKindNumbers("none", SensorDebounceSchema)).toEqual({});
    expect(parseSensorKindNumbers("radar.blip=5", SensorDebounceSchema)).toBeUndefined();
    // An alarm's limits and the mute switch's are not the person's to set.
    expect(parseSensorKindNumbers("safety.smoke=0", SensorDebounceSchema)).toBeUndefined();
    expect(parseSensorKindNumbers("mute.on=5", SensorTurnsPerHourSchema)).toBeUndefined();
    expect(parseSensorKindNumbers("gesture.wave=61", SensorTurnsPerHourSchema)).toBeUndefined();
    expect(parseSensorKindNumbers("gesture.wave", SensorTurnsPerHourSchema)).toBeUndefined();
    expect(formatSensorKindNumbers({ "gesture.wave": 3 })).toBe("gesture.wave=3");
    expect(formatSensorKindNumbers({})).toBe("none");
  });
});
