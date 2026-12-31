import {
  HOME_POWER,
  type DeviceHome,
  type DeviceRecord,
  type HomeHistoryOf,
  type HomeHistoryStretch,
  type HomeLight,
  type HomePage,
  type HomePowerNow,
  type HomeSensors,
  type HomeShow,
  isThingPage,
} from "@tavi/contracts";
import * as draws from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import { homeMeant } from "../../../src/features/device/home-ask.js";
import { createHomeScreens } from "../../../src/features/device/home-screens.js";

const HOME: HomeSensors = {
  rooms: [{ name: "Kitchen" }],
  sensors: [
    { sensor: "ha:home/kitchen", is: "temperature", room: "Kitchen" },
    { sensor: "ha:home/kitchen_who", is: "presence", room: "Kitchen" },
    { sensor: "ha:home/sink", is: "water", name: "Sink" },
  ],
};
const NOTHING: DeviceHome = { rooms: [], doors: [], alarms: [] };

function setUp(shows: Record<string, HomeShow[]>, asked: Record<string, HomeShow[]> = {}) {
  const clock = { ms: 1_000_000, wall: Date.parse("2026-12-06T08:00:00.000Z") };
  const ledger = draws.createHomeLedger({ monotonicMs: () => clock.ms, wallMs: () => clock.wall });
  const waits = new Set<{ readonly at: number; readonly act: () => void }>();
  const warned: string[] = [];
  const boards = { home: true, things: true };
  const changed: ((event: { readonly kind: "changed" | "removed"; readonly device: DeviceRecord }) => void)[] = [];
  const record = (id: string) =>
    shows[id] === undefined
      ? undefined
      : ({ id, name: `The ${id}`, shows: shows[id], showsAsked: asked[id] ?? [] } as unknown as DeviceRecord);
  const reads = { count: 0, fails: false };
  const history = {
    of: new Map<string, readonly HomeHistoryStretch[]>(),
    read: [] as HomeHistoryOf[],
    fails: false,
    held: Promise.resolve(),
  };
  const closed = new Map<string, ReadonlySet<string>>();
  const things = {
    watts: 100,
    used: { today: 1 } as Pick<HomePowerNow, "today" | "usual">,
    reads: 0,
    fails: false,
    lights: [{ id: 7, name: "Ceiling", on: false }] as HomeLight[],
    changes: () => {},
  };
  const screens = createHomeScreens({
    closedTo: (deviceId) => closed.get(deviceId) ?? new Set(),
    things: {
      lights: () => ({ lightsIn: "Kitchen", lights: things.lights }),
      power: (_deviceId, used) => ({ power: { watts: things.watts, ...used } }),
      used: async () => {
        things.reads++;
        if (things.fails) throw new Error("the disk is full");
        return things.used;
      },
      onChange: (listener) => void (things.changes = listener),
    },
    history: {
      stretches: async (_workspace, of, from) => {
        history.read.push(of);
        await history.held;
        if (history.fails) return undefined;
        return (history.of.get(of.sensor) ?? []).filter(({ at }) => at * 1_000 >= from);
      },
    },
    zoneOf: async () => "Europe/Sofia",
    quietHoursOf: async () => ({ start: "23:00", end: "07:00" }),
    now: () => clock.wall,
    devices: {
      get: record,
      list: () => Object.keys(shows).flatMap((id) => record(id) ?? []),
      onChange: (listener) => {
        changed.push(listener as never);
        return () => {};
      },
    },
    sensors: async () => {
      reads.count++;
      if (reads.fails) throw new Error("not installed");
      return { ledger, draws };
    },
    warn: (message) => void warned.push(message),
    after: (ms, act) => {
      const wait = { at: clock.ms + ms, act };
      waits.add(wait);
      return () => void waits.delete(wait);
    },
  });
  const pass = (ms: number): void => {
    const until = clock.ms + ms;
    for (;;) {
      const next = [...waits].filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      waits.delete(next);
      clock.wall += next.at - clock.ms;
      clock.ms = next.at;
      next.act();
    }
    clock.wall += until - clock.ms;
    clock.ms = until;
  };
  const watch = (id: string, workspaceId = "default") => {
    const got: DeviceHome[] = [];
    const pages: HomePage[] = [];
    const glass = {
      has: (page: HomePage) => (isThingPage(page) ? boards.things : boards.home),
      open: (page: HomePage) => void pages.push(page),
    };
    return { got, pages, stop: screens.watch(id, workspaceId, (home) => got.push(home), glass) };
  };
  const remove = (id: string): void => {
    const device = record(id);
    delete shows[id];
    if (device !== undefined) for (const listener of changed) listener({ kind: "removed", device });
  };
  const show = (id: string, next: HomeShow[]): void => {
    shows[id] = next;
    const device = record(id);
    if (device !== undefined) for (const listener of changed) listener({ kind: "changed", device });
  };
  const loaded = async (): Promise<void> => await new Promise((resolve) => void setImmediate(resolve));
  return { ledger, closed, things, screens, pass, watch, show, remove, boards, loaded, waits, warned, reads, history, clock };
}

const wet = (on: boolean) => ({ sensor: "ha:home/sink", fact: { is: "water", on }, ageMs: 0 }) as const;

describe("last night, for a question", () => {
  it("is by the home's own quiet hours, and is told to whoever may be told of the reading", async () => {
    const { screens, history, clock, loaded } = setUp({ hall: ["temperature"], desk: [] });
    clock.wall = Date.parse("2026-12-08T08:00:00Z");
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    await screens.view("default", undefined);
    await loaded();
    const ten = (iso: string, mean: number): HomeHistoryStretch => ({
      ...{ at: Date.parse(iso) / 1_000, low: mean, mean, high: mean, covered: 600 },
    });
    // 22:30 and 07:30 are outside of 23:00 to 07:00.
    history.of.set("ha:home/kitchen", [
      ten("2026-12-07T20:30:00Z", 300),
      ten("2026-12-07T21:00:00Z", 60),
      ten("2026-12-08T03:00:00Z", 20),
      ten("2026-12-08T05:30:00Z", 10),
    ]);
    const ask = { room: "Kitchen", reading: "temperature" } as const;
    const night = await screens.night("default", "hall", ask);
    expect(night).toEqual({
      ...{ from: Date.parse("2026-12-07T21:00:00Z"), until: Date.parse("2026-12-08T05:00:00Z"), goesOn: false },
      was: {
        low: 20,
        lowAt: Date.parse("2026-12-08T03:00:00Z"),
        high: 60,
        highAt: Date.parse("2026-12-07T21:00:00Z"),
        mean: 40,
        covered: 1_200,
      },
    });
    clock.wall = Date.parse("2026-12-08T04:00:00Z");
    expect(await screens.night("default", undefined, ask)).toMatchObject({ until: clock.wall, goesOn: true });
    expect(await screens.night("default", "desk", ask)).toBeUndefined();
    expect(await screens.night("other", undefined, ask)).toBeUndefined();
  });
});

describe("what a device's screen shows of the home", () => {
  it("is what a person turned on for it, and a wet sensor is there within a second", async () => {
    const { ledger, screens, pass, watch, loaded } = setUp({ hall: ["alarms"], desk: [] });
    ledger.heard(wet(false));
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    screens.named("default", HOME);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    expect(hall.got).toMatchObject([{ rooms: [], doors: [], alarms: [{ name: "Sink", state: "fine" }] }]);
    expect(desk.got).toEqual([NOTHING]);
    ledger.heard(wet(true));
    // Several sensors that speak at once are one message.
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 22 }, ageMs: 0 });
    pass(999);
    expect(hall.got).toHaveLength(2);
    expect(hall.got.at(-1)).toMatchObject({ alarms: [{ state: "alarm" }] });
    expect(JSON.stringify(hall.got)).not.toContain("Kitchen");
    expect(desk.got).toEqual([NOTHING]);
  });

  it("has nothing of what a room draws that is somebody else's, asked, shown or remembered, and still that it leaks", async () => {
    const { ledger, closed, screens, watch, loaded } = setUp({ hall: [HOME_POWER, "temperature"], desk: [HOME_POWER] });
    const measure = { title: "Power", unit: "W", digits: 0 } as const;
    const drawn = { sensor: "room:kitchen", is: HOME_POWER, room: "Kitchen", measure, keep: "month" } as const;
    const home = { ...HOME, sensors: [...HOME.sensors, drawn] };
    ledger.heard({ sensor: "room:kitchen", fact: { is: HOME_POWER, value: 230 }, ageMs: 0 });
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    closed.set("hall", new Set(["Kitchen"]));
    screens.named("default", home);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    expect(hall.got.at(-1)?.rooms).toMatchObject([{ name: "Kitchen", temperature: 21 }]);
    expect(desk.got.at(-1)?.rooms).toMatchObject([{ name: "Kitchen", others: [{ now: 230 }] }]);
    const ask = { room: "Kitchen", reading: HOME_POWER, ago: 0 } as const;
    expect(JSON.stringify(await screens.view("default", "hall"))).not.toContain("230");
    expect(JSON.stringify(hall.got)).not.toContain("230");
    expect(await screens.remembered("default", "hall", ask)).toBeUndefined();
    expect(await screens.remembered("default", "desk", ask)).toBeDefined();
    expect(await screens.chart("hall", "default", ask)).toEqual({});
    const drawnIn = { room: "Kitchen", kinds: [HOME_POWER] };
    expect([screens.behind("default", "hall", drawnIn), screens.behind("default", "desk", drawnIn)]).toEqual([[], [expect.anything()]]);
  });

  it("goes at once with the kind that is turned off", async () => {
    const { ledger, screens, watch, show, loaded } = setUp({ hall: ["alarms", "presence"] });
    ledger.heard({ sensor: "ha:home/kitchen_who", fact: { is: "presence", there: true }, ageMs: 0 });
    screens.named("default", HOME);
    const { got } = watch("hall");
    await loaded();
    expect(got.at(-1)?.rooms).toEqual([{ name: "Kitchen", picture: "room", who: "somebody" }]);
    show("hall", ["alarms"]);
    expect(got.at(-1)?.rooms).toEqual([]);
    show("hall", []);
    expect(got.at(-1)).toEqual(NOTHING);
  });

  it("tells whoever asks also of its devices' doors and alarms that have no room yet, and whose presence is not known", async () => {
    const { screens, ledger } = setUp({ hall: ["alarms", "presence"] });
    screens.named("default", HOME);
    ledger.expect([
      { sensor: "device:hall/floor", is: "water" },
      { sensor: "device:hall/hatch", is: "contact" },
    ]);
    ledger.heard({ sensor: "device:hall/hatch", fact: { is: "contact", open: true }, ageMs: 0 });
    const view = await screens.view("default", "hall");
    expect(view?.unplaced).toMatchObject([
      { device: "The hall", is: "contact", on: true, lost: false },
      { device: "The hall", is: "water", on: false, lost: true },
    ]);
    expect(view?.unseen).toEqual([{ room: "Kitchen" }]);
    ledger.heard({ sensor: "ha:home/kitchen_who", fact: { is: "presence", there: false }, ageMs: 0 });
    expect((await screens.view("default", "hall"))?.unseen).toEqual([]);
  });

  it("is said to be unheard as time goes by, with nothing said by anyone", async () => {
    const { ledger, screens, pass, watch, loaded } = setUp({ hall: ["alarms"] });
    ledger.heard(wet(false));
    screens.named("default", HOME);
    const { got, stop } = watch("hall");
    await loaded();
    pass(5 * 60 * 60_000);
    expect(got).toHaveLength(1);
    pass(61 * 60_000);
    expect(got).toHaveLength(2);
    expect(got.at(-1)).toMatchObject({ alarms: [{ state: "lost" }] });
    stop();
    pass(60 * 60_000);
    expect(got).toHaveLength(2);
  });

  it("is of the workspace whose home systems are read, and no other's", async () => {
    const { ledger, screens, watch, loaded } = setUp({ hall: ["alarms"] });
    ledger.heard(wet(true));
    screens.named("default", HOME);
    const other = watch("hall", "other");
    await loaded();
    expect(other.got).toEqual([NOTHING]);
  });

  it("reads no sensors while no screen shows any, and tries again where they could not be", async () => {
    const { screens, watch, show, loaded, reads, waits, warned } = setUp({ hall: [] });
    screens.named("default", HOME);
    const { got } = watch("hall");
    await loaded();
    expect(reads.count).toBe(0);
    expect(waits.size).toBe(0);
    reads.fails = true;
    show("hall", ["alarms"]);
    await loaded();
    expect(warned).toEqual(["the home's sensors could not be read for a screen"]);
    reads.fails = false;
    show("hall", ["alarms"]);
    await loaded();
    // Nobody heard it yet: that is not dry.
    expect(got.at(-1)).toEqual({ ...NOTHING, alarms: [{ name: "Sink", is: "water", state: "lost", heard: 0 }] });
  });

  it("has the last day of what is remembered, made again each ten minutes, and a chart of nothing else", async () => {
    const { ledger, screens, pass, watch, show, loaded, history, clock } = setUp({ hall: ["temperature", "presence"], desk: ["alarms"] });
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    const at = clock.wall / 1_000;
    const ten = (from: number, mean: number): HomeHistoryStretch => ({ at: from, low: mean, mean, high: mean, covered: 600 });
    history.of.set("ha:home/kitchen", [ten(at - 1_800, 200), ten(at, 210)]);
    const ask = { room: "Kitchen", reading: "temperature", ago: 0 } as const;
    const chart = async (id: string, more: object = {}, workspace = "default") => await screens.chart(id, workspace, { ...ask, ...more });
    screens.named("default", HOME);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    await loaded();
    // It is shown, and not remembered.
    expect(hall.got.at(-1)).not.toHaveProperty("kept");
    expect([await chart("hall"), history.read]).toEqual([{}, []]);

    const kept: HomeSensors = { ...HOME, history: { kinds: ["temperature", "humidity"], keep: "month" } };
    screens.named("default", kept);
    await loaded();
    const last = hall.got.at(-1);
    expect(last).toMatchObject({ kept: ["temperature"], days: [{ room: "Kitchen", reading: "temperature" }] });
    expect(last?.days?.[0]?.day.slice(-2)).toEqual([200, 210]);
    expect(history.read).toHaveLength(1);
    pass(5 * 60_000);
    await loaded();
    expect(history.read).toHaveLength(1);
    history.of.set("ha:home/kitchen", [ten(at, 210), ten(at + 600, 230)]);
    pass(6 * 60_000);
    await loaded();
    expect(history.read).toHaveLength(2);
    expect(hall.got.at(-1)?.days?.[0]?.day.at(-1)).toBe(220);

    expect((await chart("hall")).day?.slice(-2)).toEqual([210, 230]);
    for (const none of [
      await chart("desk"),
      await chart("nobody"),
      await chart("hall", { room: "Bedroom" }),
      await chart("hall", { reading: "humidity" }),
      await chart("hall", {}, "another"),
    ])
      expect(none).toEqual({});
    expect(JSON.stringify(desk.got)).not.toContain("kept");
    // Turned off for that screen: gone from it at once, its days too.
    show("hall", ["presence"]);
    expect(hall.got.at(-1)).toEqual({ rooms: [{ name: "Kitchen", picture: "room" }], doors: [], alarms: [] });
    expect(await chart("hall")).toEqual({});
  });

  it("is not said to be unknown where it could not be read, and is read again a minute later", async () => {
    const { ledger, screens, pass, watch, loaded, history, clock } = setUp({ hall: ["temperature"] });
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    history.of.set("ha:home/kitchen", [{ at: clock.wall / 1_000, low: 210, mean: 210, high: 210, covered: 600 }]);
    history.fails = true;
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    const { got } = watch("hall");
    await loaded();
    await loaded();
    expect(got.at(-1)).toMatchObject({ kept: ["temperature"], days: [] });
    const chart = async () => await screens.chart("hall", "default", { room: "Kitchen", reading: "temperature", ago: 0 });
    const failure: unknown = await chart().catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "UNAVAILABLE" });
    expect(String(failure)).not.toContain("Kitchen");
    const reads = history.read.length;
    history.fails = false;
    pass(61_000);
    await loaded();
    expect(history.read).toHaveLength(reads + 1);
    expect(got.at(-1)?.days?.[0]?.day.at(-1)).toBe(210);
    expect((await chart()).day?.at(-1)).toBe(210);
  });

  it("is not drawn once it was turned off while it was read", async () => {
    const { screens, show, watch, loaded, history, clock } = setUp({ hall: ["temperature"] });
    history.of.set("ha:home/kitchen", [{ at: clock.wall / 1_000, low: 210, mean: 210, high: 210, covered: 600 }]);
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    watch("hall");
    await loaded();
    await loaded();
    let read = (): void => {};
    history.held = new Promise((resolve) => void (read = resolve));
    const chart = screens.chart("hall", "default", { room: "Kitchen", reading: "temperature", ago: 0 });
    await loaded();
    show("hall", []);
    read();
    expect(await chart).toEqual({});
  });

  it("has the last day of who was in only where that was turned on too, noted while the device is away, and gone with it", async () => {
    const { ledger, screens, pass, watch, show, loaded, clock, waits } = setUp({ hall: ["presence"], desk: ["presence"] });
    const is = (there: boolean): void => ledger.heard({ sensor: "ha:home/kitchen_who", fact: { is: "presence", there }, ageMs: 0 });
    const last = (got: readonly DeviceHome[]) => got.at(-1)?.rooms[0];
    is(true);
    screens.named("default", HOME);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    expect(last(hall.got)).toEqual({ name: "Kitchen", picture: "room", who: "somebody" });
    // From the beginning of a quarter of an hour.
    pass(900_000 - (clock.wall % 900_000));
    show("hall", ["presence", "presence-day"]);
    const day = (was: string): string => was.padStart(96, "-");
    expect(last(hall.got)).toMatchObject({ who: "somebody", was: day("1") });
    const sent = hall.got.length;
    is(true);
    pass(10 * 60_000);
    // Nobody came or went: until the next quarter there is nothing to send.
    expect(hall.got).toHaveLength(sent);
    pass(21 * 60_000);
    expect(last(hall.got)).toMatchObject({ was: day("111") });
    hall.stop();
    desk.stop();
    is(false);
    pass(60 * 60_000);
    const again = watch("hall");
    await loaded();
    expect(last(again.got)).toMatchObject({ who: "nobody", was: day("1110000") });
    expect(JSON.stringify(desk.got)).not.toContain("was");
    show("hall", ["presence"]);
    expect(last(again.got)).toEqual({ name: "Kitchen", picture: "room", who: "nobody" });
    show("hall", ["presence", "presence-day"]);
    expect(last(again.got)).toMatchObject({ was: day("-") });
    // One that is of another workspace is shown none of it, and nothing is noted for it.
    again.stop();
    const elsewhere = watch("hall", "other");
    pass(60 * 60_000);
    elsewhere.stop();
    expect(last(watch("hall").got)).toBeUndefined();
    show("hall", []);
    again.stop();
    expect(waits.size).toBe(0);
  });

  it("has a kind that it shows only when it is asked for five minutes, and what is on a page before the page is opened", async () => {
    const { ledger, screens, pass, watch, show, remove, boards, loaded, waits } = setUp(
      { hall: ["alarms"], desk: [] },
      { hall: ["temperature"] },
    );
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    screens.named("default", HOME);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    expect(hall.got.at(-1)?.rooms).toEqual([]);
    const page = { page: "rank" } as const;
    const kitchen = { room: "Kitchen", reading: "temperature", when: "now" } as const;
    boards.home = false;
    expect(screens.open("hall", "default", page, ["temperature"], kitchen)).toBe(false);
    boards.home = true;
    expect(screens.open("hall", "other", page, ["temperature"], kitchen)).toBe(false);
    expect(screens.open("nobody", "default", page, ["temperature"], kitchen)).toBe(false);
    expect([hall.pages, hall.got.at(-1)?.rooms, screens.subject("hall")]).toEqual([[], [], undefined]);

    expect(screens.open("hall", "default", page, ["temperature", "presence"], kitchen)).toBe(true);
    expect(hall.pages).toEqual([page]);
    // Who is in was asked for as well, and no person lets this one show it.
    expect(hall.got.at(-1)?.rooms).toEqual([{ name: "Kitchen", picture: "room", temperature: 21 }]);
    expect(screens.subject("hall")).toEqual(kitchen);
    // Asked for again it is there for as long again; and another question leaves it there no longer.
    pass(4 * 60_000);
    screens.open("hall", "default", page, ["temperature"], kitchen);
    pass(4 * 60_000);
    expect(hall.got.at(-1)?.rooms).toHaveLength(1);
    expect(screens.open("hall", "default", { page: "alarms" }, ["alarms"], undefined)).toBe(true);
    pass(59_000);
    expect(hall.got.at(-1)?.rooms).toHaveLength(1);
    pass(1_000);
    expect(hall.got.at(-1)?.rooms).toEqual([]);
    expect(hall.got.at(-1)?.alarms).toHaveLength(1);
    expect(desk.got).toEqual([NOTHING]);
    expect(desk.pages).toEqual([]);

    // A device that comes under this id later was asked nothing.
    screens.open("hall", "default", page, ["temperature"], kitchen);
    remove("hall");
    show("hall", []);
    expect(hall.got.at(-1)).toEqual(NOTHING);
    expect(screens.subject("hall")).toBeUndefined();
    hall.stop();
    desk.stop();
    expect(waits.size).toBe(0);
  });

  it("goes on from the chart that a finger opened, and keeps the days that were asked for as it is asked for again", async () => {
    const { ledger, screens, pass, watch, loaded } = setUp({ hall: ["temperature"] });
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    watch("hall");
    await loaded();
    const of = { room: "Kitchen", reading: "temperature" } as const;
    expect(screens.subject("hall")).toBeUndefined();
    await screens.chart("hall", "default", { ...of, ago: 1 });
    expect(screens.subject("hall")).toEqual({ ...of, when: "yesterday" });
    screens.open("hall", "default", { page: "span", ...of, days: 7 }, ["temperature"], { ...of, when: "week" });
    await screens.chart("hall", "default", { ...of, ago: 0 });
    expect(screens.subject("hall")).toEqual({ ...of, when: "week" });
    pass(5 * 60_000);
    expect(screens.subject("hall")).toBeUndefined();
  });

  it("is told of every room, also of one that a screen has no room for, and opens no page of that one", async () => {
    const { screens, watch, loaded } = setUp({ hall: ["temperature"] });
    const rooms = Array.from({ length: 13 }, (_, at) => ({ name: `Room ${String(at + 1)}`, also: [`Place ${String(at + 1)}`] }));
    screens.named("default", {
      rooms,
      sensors: rooms.map(({ name }, at) => ({ sensor: `ha:home/t${String(at)}`, is: "temperature", room: name })),
      history: { kinds: ["temperature"], keep: "month" },
    });
    const { pages } = watch("hall");
    await loaded();
    const view = await screens.view("default", "hall");
    expect(view?.home.rooms).toHaveLength(13);
    expect(view?.remembered).toHaveLength(13);
    expect(view?.also).toContainEqual({ name: "Place 13", room: "Room 13" });
    if (view === undefined) throw new Error("nothing is told");
    expect(homeMeant(view, { room: "place 13" }, undefined).room?.name).toBe("Room 13");
    expect(await screens.months("default", "hall", { room: "Room 13", reading: "temperature" })).toBe("month");
    const opens = (room: string) =>
      screens.open("hall", "default", { page: "room", room }, ["temperature"], { room, reading: "temperature", when: "now" });
    expect([opens("Room 12"), opens("Room 13")]).toEqual([true, false]);
    expect(pages).toEqual([{ page: "room", room: "Room 12" }]);
  });

  it("is told in a device's own chat as far as a person lets it show, asked for or not, and in any other whole", async () => {
    const { ledger, screens, loaded } = setUp({ hall: ["alarms"], desk: [] }, { hall: ["temperature"] });
    ledger.heard({ sensor: "ha:home/kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    ledger.heard({ sensor: "ha:home/kitchen_who", fact: { is: "presence", there: true }, ageMs: 0 });
    ledger.heard(wet(false));
    expect(await screens.view("default", undefined)).toBeUndefined();
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    // No screen shows any yet: they are read for the question.
    const hall = await screens.view("default", "hall");
    expect(hall).toMatchObject({ may: ["temperature", "alarms"], remembered: [{ room: "Kitchen", reading: "temperature" }] });
    expect(hall?.home.rooms).toEqual([{ name: "Kitchen", picture: "room", temperature: 21 }]);
    expect(hall?.home.alarms).toHaveLength(1);
    expect((await screens.view("default", "desk"))?.home).toEqual(NOTHING);
    expect((await screens.view("default", undefined))?.home.rooms[0]).toMatchObject({ temperature: 21, who: "somebody" });
    expect(await screens.view("other", undefined)).toBeUndefined();
    await loaded();
    expect([screens.tells("default", "hall"), screens.tells("default", "desk"), screens.tells("default", undefined)]).toEqual([
      true,
      false,
      true,
    ]);
    expect(screens.tells("other", undefined)).toBe(false);
    const ask = { room: "Kitchen", reading: "temperature", ago: 0 } as const;
    expect(await screens.remembered("default", "hall", ask)).toBeDefined();
    expect(await screens.remembered("default", "desk", ask)).toBeUndefined();
    expect(await screens.remembered("other", undefined, ask)).toBeUndefined();
    // Of a year only what is kept for one, and to nobody who may not be told of the reading at all.
    expect(await screens.months("default", "hall", ask)).toBe("month");
    expect(await screens.months("default", "hall", { ...ask, reading: "humidity" })).toBeUndefined();
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "year" } });
    expect(await screens.months("default", "hall", ask)).toEqual({ months: [], outOf: 13 });
    // Turned back to a month while it is read, and deleted by that.
    const read = screens.months("default", "hall", ask);
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    expect(await read).toBeUndefined();
    screens.named("default", { ...HOME, history: { kinds: ["temperature"], keep: "year" } });
    expect(await screens.months("default", "desk", ask)).toBeUndefined();
    expect(await screens.months("other", undefined, ask)).toBeUndefined();
  });

  it("tells what a room draws only where a device's screen may show it, and has its past for as long as that is kept", async () => {
    const { screens } = setUp({ hall: [HOME_POWER], desk: ["temperature"] });
    const watts = { sensor: "power:Kitchen", is: HOME_POWER, measure: { unit: "W", digits: 0 }, room: "Kitchen" } as const;
    const homeOf = (keep?: "month" | "year"): HomeSensors => ({
      ...HOME,
      sensors: [...HOME.sensors, keep === undefined ? watts : { ...watts, keep }],
      history: { kinds: ["temperature"], keep: "month" },
    });
    screens.named("default", homeOf("year"));
    expect(await screens.view("default", "hall")).toMatchObject({
      may: [HOME_POWER],
      remembered: [{ room: "Kitchen", reading: HOME_POWER, keep: "year" }],
    });
    // A chat of no device is told by a tool of its own, and only an admin's.
    for (const deviceId of [undefined, "desk"]) expect((await screens.view("default", deviceId))?.may).not.toContain(HOME_POWER);
    const ask = { room: "Kitchen", reading: HOME_POWER, ago: 0 } as const;
    expect(await screens.months("default", "hall", ask)).toMatchObject({ months: [], outOf: 13 });
    screens.named("default", homeOf("month"));
    expect(await screens.months("default", "hall", ask)).toBe("month");
    screens.named("default", homeOf());
    expect([(await screens.view("default", "hall"))?.remembered, await screens.months("default", "hall", ask)]).toEqual([[], undefined]);
  });
});

describe("the lights and meters of a home on a screen", () => {
  it("are each there where a person turned them on, a light at once and the watts every five seconds", async () => {
    const { things, screens, pass, watch, loaded, show, waits } = setUp({ hall: [HOME_POWER, "lights"], desk: ["temperature"] });
    screens.named("default", HOME);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    await loaded();
    expect(hall.got.at(-1)).toMatchObject({ power: { watts: 100, today: 1 }, lightsIn: "Kitchen", lights: [{ id: 7, on: false }] });
    expect(desk.got.at(-1)).not.toHaveProperty("power");
    expect(desk.got.at(-1)).not.toHaveProperty("lights");
    things.lights = [{ id: 7, name: "Ceiling", on: true }];
    things.watts = 160;
    things.changes();
    pass(200);
    expect(hall.got.at(-1)).toMatchObject({ power: { watts: 100 }, lights: [{ on: true }] });
    pass(5_000);
    expect(hall.got.at(-1)).toMatchObject({ power: { watts: 160 } });
    expect(things.reads).toBe(1);
    show("hall", ["temperature"]);
    expect(hall.got.at(-1)).not.toHaveProperty("power");
    expect(hall.got.at(-1)).not.toHaveProperty("lights");
    hall.stop();
    desk.stop();
    expect(waits.size).toBe(0);
  });

  it("have what was used read again each minute, and nothing in its place while it cannot be", async () => {
    const { things, screens, pass, watch, loaded, warned } = setUp({ hall: [HOME_POWER] });
    screens.named("default", HOME);
    const hall = watch("hall");
    await loaded();
    await loaded();
    things.fails = true;
    pass(61_000);
    await loaded();
    expect(hall.got.at(-1)?.power).toEqual({ watts: 100 });
    expect([things.reads, warned]).toEqual([2, ["what the home used could not be read for a screen"]]);
    things.fails = false;
    things.used = { today: 2, usual: 1.5 };
    pass(61_000);
    await loaded();
    expect(hall.got.at(-1)?.power).toEqual({ watts: 100, today: 2, usual: 1.5 });
  });

  it("have their own pages, opened only on a board that has them, and are no part of what the sensors' tool may tell", async () => {
    const { screens, watch, loaded, boards } = setUp({ hall: ["lights"] }, { hall: [HOME_POWER] });
    screens.named("default", HOME);
    const hall = watch("hall");
    await loaded();
    boards.things = false;
    expect(screens.open("hall", "default", { page: "power" }, [HOME_POWER], undefined)).toBe(false);
    boards.things = true;
    expect(hall.got.at(-1)).not.toHaveProperty("power");
    expect(screens.open("hall", "default", { page: "power" }, [HOME_POWER], undefined)).toBe(true);
    expect([hall.pages, hall.got.at(-1)?.power?.watts]).toEqual([[{ page: "power" }], 100]);
    expect((await screens.view("default", "hall"))?.may).toEqual([HOME_POWER]);
    expect([screens.lets("hall", "default", "lights"), screens.lets("hall", "other", "lights")]).toEqual([true, false]);
    // Asked for, it is there and is switched there, and no longer than that.
    const some = setUp({ hall: [] }, { hall: ["lights"] });
    some.screens.named("default", HOME);
    some.watch("hall");
    await some.loaded();
    const shows = (): boolean => some.screens.shows("hall", "default", "lights");
    expect([some.screens.lets("hall", "default", "lights"), shows()]).toEqual([true, false]);
    some.screens.open("hall", "default", { page: "lights" }, ["lights"], undefined);
    expect([shows(), some.screens.shows("hall", "other", "lights")]).toEqual([true, false]);
    some.pass(301_000);
    expect(shows()).toBe(false);
    const only = setUp({ hall: ["lights"] });
    only.screens.named("default", HOME);
    expect([only.screens.tells("default", "hall"), only.screens.tells("default", undefined)]).toEqual([false, true]);
  });
});

describe("a screen without the pages of the lights and the meters", () => {
  it("is sent neither, and has what the home used not read for it, until one of its boards has them", async () => {
    const { things, screens, watch, loaded, boards } = setUp({ hall: [HOME_POWER, "lights", "temperature"] });
    boards.things = false;
    screens.named("default", HOME);
    const hall = watch("hall");
    await loaded();
    await loaded();
    expect(hall.got.at(-1)).not.toHaveProperty("power");
    expect(hall.got.at(-1)).not.toHaveProperty("lights");
    expect(things.reads).toBe(0);
    boards.things = true;
    screens.pagesChanged();
    await loaded();
    expect(hall.got.at(-1)).toMatchObject({ power: { watts: 100, today: 1 }, lightsIn: "Kitchen" });
    boards.things = false;
    screens.pagesChanged();
    expect(hall.got.at(-1)).not.toHaveProperty("lights");
  });

  it("has what was used read once for all that the same rooms are closed to", async () => {
    const { closed, things, screens, pass, watch, loaded } = setUp({ hall: [HOME_POWER], desk: [HOME_POWER], bed: [HOME_POWER] });
    closed.set("bed", new Set(["Study"]));
    screens.named("default", HOME);
    for (const id of ["hall", "desk", "bed"]) watch(id);
    for (let times = 0; times < 5; times++) await loaded();
    const before = things.reads;
    pass(61_000);
    await loaded();
    expect(things.reads - before).toBe(2);
  });
});

describe("the sensors behind what is looked at", () => {
  const warm = [{ sensor: "ha:home/kitchen", is: "temperature", heardAt: undefined }];

  it("are those of the kinds that the screen shows, and of no other workspace", async () => {
    const { screens, loaded, show } = setUp({ hall: ["temperature"], desk: ["doors"] });
    screens.named("default", HOME);
    await loaded();
    const kitchen = [{ room: "Kitchen" }];
    expect(screens.lookedAt("hall", "default", kitchen)).toEqual(warm);
    expect(screens.lookedAt("hall", "default", [{ room: "Kitchen", reading: "humidity" }])).toEqual([]);
    expect(screens.lookedAt("hall", "default", [{ room: "Attic" }])).toEqual([]);
    expect(screens.lookedAt("hall", "other", kitchen)).toEqual([]);
    expect(screens.lookedAt("desk", "default", kitchen)).toEqual([]);
    show("hall", []);
    expect(screens.lookedAt("hall", "default", kitchen)).toEqual([]);
  });

  it("are there for five minutes of a kind that is shown once it is asked for", async () => {
    const { screens, loaded, watch, pass } = setUp({ hall: [] }, { hall: ["temperature"] });
    screens.named("default", HOME);
    watch("hall");
    await loaded();
    const looked = () => screens.lookedAt("hall", "default", [{ room: "Kitchen" }]);
    expect(looked()).toEqual([]);
    // Its own chat may tell of it all the same.
    expect(screens.behind("default", "hall", { room: "Kitchen", kinds: ["temperature"] })).toEqual(warm);
    expect(screens.open("hall", "default", { page: "room", room: "Kitchen" }, ["temperature"], undefined)).toBe(true);
    expect(looked()).toEqual(warm);
    pass(301_000);
    expect(looked()).toEqual([]);
  });

  it("are for a chat those that its device may tell of", async () => {
    const { screens, loaded } = setUp({ hall: ["humidity"] });
    screens.named("default", HOME);
    await loaded();
    const of = { room: undefined, kinds: ["temperature"] } as const;
    expect(screens.behind("default", "hall", of)).toEqual([]);
    expect(screens.behind("default", undefined, of)).toEqual(warm);
    expect(screens.behind("other", undefined, of)).toEqual([]);
  });
});
