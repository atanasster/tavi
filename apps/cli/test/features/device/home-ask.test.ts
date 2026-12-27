import { HOME_SHOWS, type DeviceHome, type HomeShow } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  homeMeant,
  homeNow,
  homePast,
  pageSaid,
  roomSaid,
  type HomeSubject,
  type HomeView,
} from "../../../src/features/device/home-ask.js";

const NOW = Date.parse("2026-12-08T10:03:00.000Z");
const minutesAgo = (minutes: number): number => NOW / 1_000 - minutes * 60;

const HOME: DeviceHome = {
  rooms: [
    { name: "Bedroom", picture: "bed", temperature: 19.44, humidity: 48.6, co2: 640, who: "nobody" },
    { name: "Kitchen", picture: "pot", temperature: 23.1, co2: 1_240, who: "somebody" },
    { name: "Кухненски бокс", picture: "room", temperature: null, lost: { temperature: minutesAgo(90) } },
  ],
  doors: [
    { name: "Front door", open: false },
    { name: "Bathroom window", window: true, open: true, since: minutesAgo(12) },
    { name: "Garage", open: true, lost: 0 },
  ],
  alarms: [
    { name: "Under the sink", is: "water", state: "alarm", heard: minutesAgo(1), since: minutesAgo(3), battery: 60 },
    { name: "Hall", is: "smoke", state: "lost", heard: minutesAgo(400) },
  ],
  comfortable: { temperature: [19, 24], humidity: [30, 60] },
};
const viewOf = (may: readonly HomeShow[] = HOME_SHOWS): HomeView => ({
  home: HOME,
  may,
  remembered: [
    { room: "Bedroom", reading: "temperature" },
    { room: "Kitchen", reading: "co2" },
    { room: "Kitchen", reading: "temperature" },
  ],
});
const meant = (asked: Parameters<typeof homeMeant>[1], up?: HomeSubject, may?: readonly HomeShow[]) => homeMeant(viewOf(may), asked, up);
const pageOf = (asked: Parameters<typeof homeMeant>[1], up?: HomeSubject) => meant(asked, up).page;

describe("the room that is meant", () => {
  const rooms = [
    { name: "Living room", picture: "sofa" },
    { name: "Спалня", picture: "bed" },
    { name: "Кухня", picture: "pot" },
    { name: "Ana's room", picture: "room" },
    { name: "Ivan's room", picture: "room" },
    { name: "Детска стая", picture: "room" },
    { name: "Голяма спалня", picture: "room" },
    { name: "Малка баня", picture: "room" },
    { name: "?!", picture: "room" },
  ] as const;
  it.each([
    ["living room", "Living room"],
    ["LIVING", "Living room"],
    ["the living room", "Living room"],
    ["кухнята", "Кухня"],
    // The article is on the first word of two, or on the only one that is said.
    ["детската стая", "Детска стая"],
    ["детската", "Детска стая"],
    ["голямата спалня", "Голяма спалня"],
    ["голямата баня", undefined],
    ["стаята", undefined],
    ["bedroom", "Спалня"],
    ["kitchen", "Кухня"],
    ["ana's", "Ana's room"],
    ["room", undefined],
    ["garage", undefined],
    ["?", undefined],
  ])("of %j is %j", (said, name) => {
    expect(roomSaid(rooms, said)?.name).toBe(name);
  });
});

describe("the page that answers", () => {
  it.each([
    [{}, { page: "house" }],
    [{ room: "bedroom" }, { page: "room", room: "Bedroom" }],
    [{ what: "temperature" }, { page: "rank" }],
    [{ what: "co2" }, { page: "air" }],
    [{ what: "humidity" }, { page: "rooms" }],
    [{ what: "doors" }, { page: "doors" }],
    [{ what: "alarms", when: "week" }, { page: "alarms" }],
    [{ what: "presence" }, { page: "who" }],
    [{ what: "presence", room: "kitchen" }, { page: "who" }],
    [
      { room: "bedroom", what: "temperature" },
      { page: "line", room: "Bedroom", reading: "temperature" },
    ],
    [
      { room: "bedroom", what: "temperature", when: "yesterday" },
      { page: "line", room: "Bedroom", reading: "temperature", ago: 1 },
    ],
    [
      { room: "bedroom", when: "week" },
      { page: "span", room: "Bedroom", reading: "temperature", days: 7 },
    ],
    [
      { room: "bedroom", when: "month" },
      { page: "span", room: "Bedroom", reading: "temperature", days: 30 },
    ],
    [
      { room: "bedroom", when: "usual" },
      { page: "week", room: "Bedroom", reading: "temperature" },
    ],
    // Of the air it is the room where it is worst.
    [
      { what: "co2", when: "today" },
      { page: "line", room: "Kitchen", reading: "co2" },
    ],
    // It is measured there and not remembered, so there is no chart.
    [
      { room: "bedroom", what: "co2", when: "week" },
      { page: "room", room: "Bedroom" },
    ],
    // Of several rooms at once there is none either.
    [{ what: "temperature", when: "week" }, { page: "rank" }],
  ] as const)("to %j is %j", (asked, page) => {
    expect(pageOf(asked)).toEqual(page);
  });

  it("goes on from what is on the screen where a part of the question is left out", () => {
    const up = { room: "Bedroom", reading: "temperature", when: "week" } as const;
    expect(pageOf({ room: "kitchen" }, up)).toEqual({ page: "span", room: "Kitchen", reading: "temperature", days: 7 });
    expect(pageOf({ when: "yesterday" }, up)).toEqual({ page: "line", room: "Bedroom", reading: "temperature", ago: 1 });
    expect(meant({ what: "humidity" }, up)).toMatchObject({ room: { name: "Bedroom" }, what: "humidity", when: "week", charted: false });
    // Nothing measures it there: it is about the whole home.
    expect(pageOf({ what: "noise" }, up)).toEqual({ page: "rooms" });
    // Nor does it where the whole home is asked for, by name or with nothing said at all.
    expect(pageOf({ room: "all", what: "temperature" }, up)).toEqual({ page: "rank" });
    expect(pageOf({}, up)).toEqual({ page: "house" });
    // A room that is no longer there leaves nothing to go on from.
    expect(pageOf({ when: "week" }, { ...up, room: "Attic" })).toEqual({ page: "house" });
  });

  it("is of nothing that this device may not tell, and names no room where the question's is unknown but those there are", () => {
    expect(() => meant({ what: "presence" }, undefined, ["temperature"])).toThrow(/It may say: temperature$/u);
    expect(() => meant({ what: "doors" }, undefined, [])).toThrow(/nobody has let this device/u);
    expect(() => meant({ room: "attic" })).toThrow(/"attic"; there are: "Bedroom", "Kitchen"/u);
    expect(() => meant({ room: "kitchen", what: "humidity" })).toThrow('nothing measures humidity in "Kitchen"');
    expect(meant({}, undefined, ["temperature", "doors"]).kinds).toEqual(["temperature", "doors"]);
    expect(meant({ room: "bedroom" }, undefined, ["temperature", "doors", "presence"]).kinds).toEqual(["temperature", "presence"]);
  });

  it("is said in words", () => {
    expect(pageSaid(meant({ room: "bedroom", when: "week" }))).toBe("a chart of temperature in Bedroom: the last 7 days");
    expect(pageSaid(meant({ room: "bedroom" }))).toBe("the page of Bedroom");
    expect(pageSaid(meant({ what: "presence" }))).toBe("the page of who is in");
  });
});

describe("the answer", () => {
  it("is each room as it is now, and what is not heard is never said as if it were", () => {
    expect(homeNow(viewOf(), meant({ what: "temperature" }), NOW)).toEqual({
      rooms: [
        { room: "Bedroom", temperatureC: 19.4 },
        { room: "Kitchen", temperatureC: 23.1 },
        { room: "Кухненски бокс", notHeardNow: [{ what: "temperature", lastHeardMinutesAgo: 90 }] },
      ],
      comfortable: { temperature: [19, 24] },
    });
    expect(homeNow(viewOf(), meant({ room: "kitchen" }), NOW)).toMatchObject({
      rooms: [{ room: "Kitchen", temperatureC: 23.1, co2Ppm: 1_240, somebodyIsThere: true }],
    });
  });

  it("says a leak, a window that is open for a while, and a sensor that went quiet", () => {
    expect(homeNow(viewOf(), meant({ what: "doors" }), NOW)).toEqual({
      doors: [
        { name: "Front door", is: "door", state: "closed" },
        { name: "Bathroom window", is: "window", state: "open", openForMinutes: 12 },
        { name: "Garage", is: "door", state: "not heard", lastHeardMinutesAgo: null },
      ],
    });
    expect(homeNow(viewOf(), meant({ what: "alarms" }), NOW)).toEqual({
      alarms: [
        { name: "Under the sink", is: "leak sensor", state: "ALARM", soundsForMinutes: 3, batteryPct: 60 },
        { name: "Hall", is: "smoke alarm", state: "not heard", lastHeardMinutesAgo: 400 },
      ],
    });
  });

  it("has nothing of a kind that may not be told, though the room is", () => {
    const view = viewOf(["temperature"]);
    expect(homeNow(view, homeMeant(view, { room: "kitchen" }, undefined), NOW)).toEqual({
      rooms: [{ room: "Kitchen", temperatureC: 23.1 }],
      comfortable: { temperature: [19, 24] },
    });
  });

  it("is of a time gone by the highest and the lowest, with when they were", () => {
    const day = Array.from({ length: 144 }, (_, i) => (i < 6 ? null : i === 30 ? 172 : i === 100 ? 234 : 200));
    // The step of now, 12:00 in Sofia, is the last of the 24 hours.
    expect(homePast({ day }, "temperature", "today", NOW, "Europe/Sofia")).toEqual({
      of: "the last 24 hours",
      lowest: { temperatureC: 17.2, at: "17:10" },
      highest: { temperatureC: 23.4, at: "04:50" },
      average: { temperatureC: 20 },
    });
    expect(homePast({ day }, "temperature", "yesterday", NOW, "Europe/Sofia")).toMatchObject({
      of: "yesterday",
      lowest: { at: "05:00" },
      highest: { at: "16:40" },
    });
    const past = Array.from({ length: 30 }, (_, i) => (i === 25 ? null : ([600 + i, 900 + i, 700 + i] as [number, number, number])));
    expect(homePast({ past }, "co2", "week", NOW, "Europe/Sofia")).toMatchObject({
      lowest: { co2Ppm: 623, at: "Wednesday 2026-12-02" },
      highest: { co2Ppm: 929, at: "Tuesday 2026-12-08" },
      daysNotKnown: 1,
    });
    const hours = Array.from({ length: 168 }, (_, i) => (i === 25 ? 210 : 190));
    expect(homePast({ hours }, "temperature", "usual", NOW, "Europe/Sofia")).toMatchObject({
      highest: { temperatureC: 21, at: "Tuesday 01:00" },
    });
    expect(homePast({ day: day.map(() => null) }, "temperature", "today", NOW, "Europe/Sofia")).toBeUndefined();
    expect(homePast({}, "temperature", "month", NOW, "Europe/Sofia")).toBeUndefined();
  });
});
