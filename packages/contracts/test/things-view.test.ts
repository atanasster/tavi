import { describe, expect, it } from "vitest";

import { homeNameOf } from "../src/home-sensors.js";
import { canvasCoreEnglish } from "../src/locales/core-canvas.js";
import { ThingsPayloadSchema, type PowerSum, type ThingNow } from "../src/things-ipc.js";
import {
  bringing,
  isListToCheck,
  kindWords,
  leftToSay,
  makersNameOf,
  rememberedOf,
  staysElsewhere,
  sumsTogether,
  roomOffered,
  roomWrong,
  tickedFirst,
  toCheck,
  usedSaid,
} from "../src/things-view.js";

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

describe("the list of what another system has", () => {
  const thing = (id: string, more: Partial<ThingNow> = {}): ThingNow => ({
    id,
    kind: "light",
    state: "there",
    has: [],
    isNew: true,
    ...more,
  });
  const LAMP = thing("ha:home/lamp", { area: "Living Room", name: "Floor lamp" });
  const HEATER = thing("ha:home/heater", {
    ...{ area: "Living Room", kind: "plug", name: "Heater" },
    has: [{ part: "1", trait: "power", value: 3 }],
  });
  const BULB = thing("ha:home/bulb");
  const ROOMS = [{ id: "living", name: "Living room" }];

  it("is one where several wait, or where one has a room there", () => {
    expect([[], [BULB], [LAMP], [BULB, BULB]].map(isListToCheck)).toEqual([false, false, true, true]);
  });

  it("goes by the rooms there, each with the one here that is called so, and what has none comes last by itself", () => {
    expect(toCheck([BULB, LAMP, HEATER], { rooms: ROOMS, near: "Hall" })).toEqual([
      { area: "Living Room", key: "area Living Room", room: "Living room", things: [LAMP, HEATER] },
      { area: undefined, key: BULB.id, room: "", things: [BULB] },
    ]);
    expect(toCheck([LAMP], { rooms: [] })[0]?.room).toBe("Living Room");
    expect([...tickedFirst([BULB, LAMP])]).toEqual([LAMP.id]);
    expect([...tickedFirst([BULB])]).toEqual([BULB.id]);
    // What measures its room waits for somebody to say which that is.
    expect([...tickedFirst([BULB, thing("ha:home/warm", { kind: "sensor", needsRoom: true })])]).toEqual([BULB.id]);
    // A room there may be called more than one here can be.
    const long = `Upstairs ${"bedroom ".repeat(5)}`;
    expect(toCheck([thing("ha:home/far", { area: long })], { rooms: [] })[0]?.room).toBe("Upstairs bedroom bedroom bedroom");
    expect(homeNameOf("Горната спалня на децата до банята")).toBe("Горната спалня на децата до баня");
    expect(homeNameOf(" \n ")).toBeUndefined();
  });

  it("offers the room of the home's Tavi devices for what Tavi let in itself, and its maker's name cut to what a name may be", () => {
    const [one, two] = [thing("matter:home/1"), thing("matter:home/2", { room: "Attic", isNew: undefined })];
    expect(toCheck([one, BULB], { rooms: ROOMS, near: "Hall" }).map(({ room }) => room)).toEqual(["Hall", ""]);
    expect([roomOffered(one, undefined), roomOffered(two, "Hall")]).toEqual(["", "Attic"]);
    const words = kindWords(canvasCoreEnglish);
    expect(bringing({ things: [one], rooms: ROOMS, near: "Hall" }, new Set([one.id]), {}, words)[0]).toMatchObject({ room: "Hall" });
    expect(makersNameOf({ foreign: true, name: "Living room ceiling light, left panel" })).toBe("Living room ceiling light, left");
    expect(makersNameOf({ name: "Lamp" })).toBeUndefined();
  });

  it("says what is wrong with a room before it is sent, of what is ticked alone", () => {
    const warm = thing("ha:home/warm", { kind: "sensor", needsRoom: true });
    const wrong = (typed: string, ...ids: string[]) => roomWrong({ things: [warm, BULB] }, new Set(ids), typed);
    expect(wrong("", warm.id)).toBe("things.tick.roomNeeded");
    expect([wrong(""), wrong("", BULB.id), wrong("Attic", warm.id)]).toEqual([undefined, undefined, undefined]);
    expect(wrong("x".repeat(33), BULB.id)).toBe("things.tick.roomBad");
  });

  it("brings the ticked ones alone, each into the room that was said, and names only what has no name", () => {
    const words = kindWords(canvasCoreEnglish);
    const { isNew: _isNew, ...placed } = thing("matter:home/1", { name: words.light });
    const list = { things: [placed, LAMP, HEATER, BULB], rooms: ROOMS };
    expect(bringing(list, new Set([LAMP.id, BULB.id]), {}, words)).toEqual([
      { id: LAMP.id, room: "Living room" },
      { id: BULB.id, room: null, name: `${words.light} 2` },
    ]);
    expect(bringing(list, new Set([HEATER.id]), { "area Living Room": " Studio " }, words)).toEqual([{ id: HEATER.id, room: "Studio" }]);
  });

  it("leaves to say what a plug holds and whether a meter is remembered, once each", () => {
    expect(leftToSay([LAMP, HEATER], [LAMP.id, HEATER.id])).toEqual({ plugs: [HEATER], meters: [HEATER] });
    expect(leftToSay([{ ...HEATER, holds: "heater", remember: "month" }], [HEATER.id])).toEqual({ plugs: [], meters: [] });
    expect(leftToSay([HEATER], [LAMP.id])).toEqual({ plugs: [], meters: [] });
  });

  it("stays where it came from, but for what Tavi let in itself", () => {
    expect([LAMP.id, "mqtt:home/0x17", "matter:home/1"].map(staysElsewhere)).toEqual([true, true, false]);
  });
});

describe("a light that a phone hands over", () => {
  const takes = (code: object): boolean => ThingsPayloadSchema.safeParse({ action: "add", code }).success;

  it("is named by its number and an address, and by no name that somebody else could answer to", () => {
    const code = { passcode: 20_202_021, address: "192.168.1.40" };
    expect([takes(code), takes({ ...code, address: "fd00::4" })]).toEqual([true, true]);
    for (const wrong of [{ address: "study.local" }, { address: "fe80::1%en0" }, { passcode: 0 }, { passcode: 99_999_999 }])
      expect(takes({ ...code, ...wrong }), JSON.stringify(wrong)).toBe(false);
  });
});
