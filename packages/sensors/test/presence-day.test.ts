import { describe, expect, it } from "vitest";

import { createPresenceDays, type PresencePlace } from "../src/presence-day.js";
import type { HomeSensorNow } from "../src/home.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-01T00:00:00.000Z");
const HALL: PresencePlace = { sensor: "ha:binary_sensor.hall", room: "Hall" };

function home() {
  const clock = { at: START };
  const days = createPresenceDays({ wallMs: () => clock.at });
  let said: { there: boolean; heardAt: number } | undefined;
  const now = (): HomeSensorNow | undefined =>
    said === undefined
      ? undefined
      : { fact: { is: "presence", there: said.there }, heardAt: said.heardAt, sinceAt: said.heardAt, lost: false };
  const look = (): void => days.look({ now });
  /** Somebody is there, nobody is, or nobody knows, for so long: looked at each minute, and as it ends. */
  const is = (there: boolean | undefined, ms: number): void => {
    said = there === undefined ? undefined : { there, heardAt: clock.at };
    look();
    for (const until = clock.at + ms; clock.at < until; ) {
      clock.at += Math.min(MINUTE, until - clock.at);
      look();
    }
  };
  /** The last hours of the day, those that nobody noted left out. */
  const drawn = (place = HALL): string | undefined => {
    const day = days.day(place);
    expect(day === undefined || day.length === 96).toBe(true);
    return day?.replace(/^-+/, "");
  };
  days.follow([HALL]);
  return { clock, days, is, look, drawn };
}

describe("a day of who was in a room", () => {
  it("is of the sensors that a screen shows, from when it does, and gone with them", () => {
    const { days, is, drawn } = home();
    is(true, HOUR - 1);
    expect(drawn()).toBe("1111");
    days.follow([HALL]);
    expect(drawn()).toBe("1111");
    days.follow([]);
    expect(drawn()).toBeUndefined();
    days.follow([HALL]);
    expect(drawn()).toBe("");
  });

  it("is the last 24 hours, by the quarter, however often somebody came", () => {
    const { is, drawn } = home();
    // In and out twelve times, for five minutes each: no longer than it was.
    for (let visit = 0; visit < 12; visit += 1) {
      is(true, 5 * MINUTE);
      is(false, 100 * MINUTE);
    }
    is(false, MINUTE);
    expect([...(drawn() ?? "")].filter((quarter) => quarter === "1").length).toBeLessThanOrEqual(24);
    is(false, 24 * HOUR);
    expect(drawn()).toBe("0".repeat(96));
  });

  it("has a visit of a few seconds", () => {
    const { is, drawn } = home();
    is(false, 35 * MINUTE);
    is(true, 20_000);
    is(false, 24 * MINUTE);
    expect(drawn()).toBe("010");
  });

  it("says that nobody was there only of a quarter that is known whole", () => {
    const { is, drawn } = home();
    is(false, 31 * MINUTE);
    is(undefined, 5 * MINUTE);
    is(false, 23 * MINUTE);
    is(undefined, 5 * MINUTE);
    is(true, 5 * MINUTE);
    expect(drawn()).toBe("0--1");
  });

  it("says nothing of a time when this computer slept, nor that who was there before is there after it", () => {
    const { clock, is, look, drawn } = home();
    is(true, HOUR);
    clock.at += 3 * HOUR;
    look();
    clock.at += MINUTE;
    look();
    is(false, HOUR);
    expect(drawn()).toBe(`11111${"-".repeat(12)}0000`);
  });

  it("is of the room that its sensor is in", () => {
    const { days, is, drawn } = home();
    is(true, 5 * HOUR);
    const kitchen = { ...HALL, room: "Kitchen" };
    days.follow([kitchen]);
    is(false, HOUR);
    expect(drawn(kitchen)).toBe("0000");
    expect(drawn()).toBeUndefined();
  });

  it("stays where the clock is put right by seconds, and begins again where it is set back", () => {
    const { clock, is, drawn } = home();
    is(true, HOUR + 5 * MINUTE);
    clock.at -= 1_500;
    is(true, MINUTE);
    expect(drawn()).toBe("11111");
    clock.at -= 5 * HOUR;
    is(false, 20 * MINUTE);
    expect(drawn()).toBe("0");
  });
});
