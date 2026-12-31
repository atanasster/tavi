import {
  HOME_POWER,
  canonicalJson,
  HOME_OTHERS_MAX,
  readDeviceManifest,
  type DeviceRecord,
  type DeviceSettingRecord,
  type HardwareReport,
  type HomePlaces,
  type HomeShow,
  type SettingLevel,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { shownOf } from "../../../src/features/device/registry.js";
import { homePart, refresherOf } from "../../../src/features/device/home-part.js";
import type { SettingEnd } from "../../../src/features/device/settings.js";

const AT = Date.parse("2026-12-28T10:00:00.000Z");
const dip = {
  name: "dip",
  description: "Measures the water now.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
  exec: { class: "read", maxMs: 5_000 },
};
const trim = { id: "trim", level: "behaviour", type: "number", min: -5, max: 5, step: 0.1, default: 0, unit: "Cel" };
const reading = { id: "deep", quantity: "temperatureC", unit: "Cel", correctedBy: "trim" };
const manifestOf = (more: object = {}) => ({
  ...{ manifest: 1, device: { model: "pool-stick" }, settings: [trim], tools: [dip] },
  ...{ readings: [{ ...reading, refreshedBy: "dip" }], ...more },
});

/** As it is sent, once that is one a server takes. */
const textOf = (one: object): string => {
  const text = canonicalJson(one as never);
  expect(readDeviceManifest(new TextEncoder().encode(text))).toMatchObject({ ok: true });
  return text;
};

/** A device whose water is so warm, with what is set of it, and a home, all by hand. */
function pool({
  manifest = manifestOf(),
  waiting,
  boards,
  home: named = { rooms: [], sensors: [] } as HomePlaces,
  level = "behaviour" as SettingLevel,
  screen,
  gives = [],
  makes = (value: number): SettingEnd => ({ how: "said", value, status: "applied" }),
}: {
  readonly manifest?: object;
  readonly waiting?: object;
  readonly boards?: readonly string[];
  readonly home?: HomePlaces;
  readonly level?: SettingLevel;
  /** Another device of theirs, with what it shows. */
  readonly screen?: { readonly shows: readonly HomeShow[]; readonly showsAsked: readonly HomeShow[] };
  /** What the home's lights and meters give a screen to show. */
  readonly gives?: readonly HomeShow[];
  readonly makes?: (value: number) => SettingEnd;
} = {}) {
  const device = { id: "pool", parts: (boards ?? []).map((part) => ({ part })) } as unknown as DeviceRecord;
  let panel = screen === undefined ? undefined : ({ id: "panel", name: "Panel", parts: [], ...screen } as unknown as DeviceRecord);
  const water = 21.3;
  let ms = 0;
  let inForce = 0;
  let count = 0;
  let saidAt = 0;
  let home = named;
  let shown: HardwareReport["readings"] = [];
  const calls: string[] = [];
  const now = (): string => new Date(AT + ms).toISOString();
  const shows = (id = "deep"): void => {
    shown = [...shown.filter((one) => one.id !== id), { id, quantity: "temperatureC", value: water + inForce, at: now(), stale: false }];
  };
  const again = (): void => {
    shown = shown.map((one) => ({ ...one, saidAt: now() }));
  };
  const set = (value: number): void => {
    ms += 10;
    [inForce, count, saidAt] = [value, count + 1, ms];
  };
  let meanwhile = async (): Promise<void> => {};
  let comes = true;
  const its = homePart({
    registry: {
      get: () => panel,
      list: () => [],
      show: async (_id, { always, asked }) => {
        if (panel !== undefined) panel = { ...panel, ...shownOf(panel, { always, asked }) };
        return device;
      },
      manifests: async () =>
        (boards ?? [null]).map((part) => ({
          part,
          approved: textOf(manifest),
          waiting: waiting === undefined ? null : textOf(waiting),
        })) as never,
    },
    settings: {
      standing: async () =>
        (boards ?? [null]).map((board) => ({
          ...{ board, setting: trim as never, leastLevel: "behaviour" as const, level, held: false },
          record: {
            ...{ device: "pool", board, id: "trim", n: count, pinned: false, wanted: inForce },
            said: { value: inForce, status: "applied", n: count, at: new Date(AT + saidAt).toISOString() },
          } as DeviceSettingRecord,
        })) as never,
      want: async (_device, [change]) => {
        const end = makes(change?.value as number);
        if (end.how === "said" && end.status !== "refused") set(end.value as number);
        return [end];
      },
    },
    home: async () => ({ home, reads: true, gives }),
    changeHome: async (edit) => void (home = edit(home)),
    call: async (_device, _board, tool) => {
      calls.push(tool);
      ms += 1_000;
      if (comes) shows();
      await meanwhile();
      return { how: "ended", outcome: "done" } as never;
    },
    reports: async () => (boards ?? [null]).map((board) => ({ board, readings: shown })),
    now,
    time: { setTimeout: (act: () => void, wait: number) => ((ms += wait), setTimeout(act, 0)) } as never,
  });
  return {
    ...{ device, calls, set, shows, again },
    correct: async (to: number | null, board?: string) =>
      await its.correct(device, { reading: "deep", shows: to, ...(board === undefined ? {} : { board }) }),
    asks: async (asked: object) => await its.home(device, asked as never),
    home: () => home,
    screen: () => panel,
    inForce: () => inForce,
    passes: (by: number) => void (ms += by),
    during: (act: () => Promise<void>) => void (meanwhile = act),
    late: (act: () => void) => void (([comes] = [false]), (meanwhile = async () => void setTimeout(act, 0))),
  };
}
const refused = (key: string) => expect.objectContaining({ i18n: expect.objectContaining({ key }) });

describe("a screen of a home with lights and a meter that hangs in no room", () => {
  it("has both to choose, and keeps the one as the other is chosen", async () => {
    const { asks, screen } = pool({ gives: ["lights", HOME_POWER], screen: { shows: [HOME_POWER], showsAsked: [] } });
    const answer = await asks({ action: "screen", screen: "panel", on: true, kinds: ["lights"] });
    expect(answer).toMatchObject({ has: [{ kind: "lights" }, { kind: HOME_POWER }] });
    expect(screen()?.shows).toEqual(["lights", HOME_POWER]);
  });
});

describe("a reading put right", () => {
  it("that cannot be measured now goes by its last report, and never twice by the same", async () => {
    const { correct, shows, passes, inForce } = pool({ manifest: manifestOf({ readings: [reading], tools: undefined }) });
    passes(1_000);
    shows();
    expect(await correct(18.6)).toEqual({ correction: -2.7, measured: 21.3 });
    await expect(correct(18.6)).rejects.toEqual(refused("error.home.notSince"));
    expect(inForce()).toBe(-2.7);
    passes(1_000);
    shows();
    expect((await correct(18.6)).correction).toBe(-2.7);
  });

  it("twice at one moment is corrected once, and one that is taken back stays so", async () => {
    const { correct, inForce } = pool();
    const both = await Promise.all([correct(18.6), correct(18.6)]);
    expect(both.map(({ correction }) => correction)).toEqual([-2.7, -2.7]);
    await Promise.all([correct(18), correct(null)]);
    expect(inForce()).toBe(0);
  });

  it("is measured anew where somebody set its correction meanwhile, and not for ever", async () => {
    const one = pool();
    let times = 0;
    one.during(async () => void ((times += 1) === 1 && one.set(1)));
    expect((await one.correct(18.6)).correction).toBe(-2.7);
    expect(one.calls).toHaveLength(2);
    const other = pool();
    other.during(async () => other.set(other.inForce() + 1));
    await expect(other.correct(18.6)).rejects.toEqual(refused("error.home.notMeasured"));
    expect(other.calls).toHaveLength(2);
  });

  it("is as the device says that it is", async () => {
    await expect(pool({ makes: () => ({ how: "said", value: 0, status: "refused" }) }).correct(18.6)).rejects.toEqual(
      refused("error.home.refused"),
    );
    expect(await pool({ makes: () => ({ how: "said", value: -2, status: "clamped" }) }).correct(18.6)).toMatchObject({ correction: -2 });
    expect(await pool({ makes: (value) => ({ how: "said", value, status: "pending" }) }).correct(18.6)).toMatchObject({ waits: true });
    for (const how of ["later", "unanswered"] as const)
      expect(await pool({ makes: () => ({ how }) }).correct(null)).toEqual({ correction: 0, waits: true });
  });

  it("waits for a report that comes after its tool is done, and takes none from before", async () => {
    const { correct, shows, late, set } = pool();
    shows();
    set(-1);
    late(() => shows());
    expect(await correct(18.6)).toEqual({ correction: -2.7, measured: 20.3 });
    const never = pool();
    never.shows();
    never.passes(1_000);
    never.late(() => {});
    await expect(never.correct(18.6)).rejects.toEqual(refused("error.home.notMeasured"));
  });

  it("takes what a board that rests says again, and nothing of long ago", async () => {
    const rests = pool();
    rests.shows();
    rests.passes(14_000);
    rests.late(() => rests.again());
    expect(await rests.correct(18.6)).toEqual({ correction: -2.7, measured: 21.3 });
    const old = pool();
    old.shows();
    old.passes(60_000);
    old.late(() => old.again());
    await expect(old.correct(18.6)).rejects.toEqual(refused("error.home.notMeasured"));
  });

  it("measures nothing where its correction may not be set, or its new firmware does another thing by that name", async () => {
    const safe = pool({ level: "safety" });
    await expect(safe.correct(18.6)).rejects.toEqual(refused("error.settings.atTheDevice"));
    const next = pool({ waiting: manifestOf({ tools: [{ ...dip, description: "Pumps.", exec: { class: "read", maxMs: 9_000 } }] }) });
    await expect(next.correct(18.6)).rejects.toEqual(refused("error.home.newFirmware"));
    expect([...safe.calls, ...next.calls]).toEqual([]);
    for (const one of [safe, next]) expect((await one.asks({ action: "home" })).readings[0]).not.toHaveProperty("correctedBy");
  });

  it("of two boards is of the one that is named", async () => {
    const { correct } = pool({ boards: ["left", "right"] });
    await expect(correct(18.6)).rejects.toEqual(refused("error.home.whichBoard"));
    expect(await correct(18.6, "right")).toMatchObject({ correction: -2.7 });
  });
});

describe("a device with two readings of one kind", () => {
  const two = manifestOf({ readings: [reading, { ...reading, id: "shallow" }], tools: undefined });
  const [deep, shallow] = ["device:pool/deep", "device:pool/shallow"];

  it("has each in its own room, and one that is moved keeps its name and leaves the other", async () => {
    const at: HomePlaces = {
      rooms: [
        { id: "r1", name: "Attic" },
        { id: "r2", name: "Cellar" },
      ],
      sensors: [
        { sensor: deep, is: "temperature", room: "Attic", name: "Mine" },
        { sensor: shallow, is: "temperature", room: "Cellar" },
      ],
    };
    const { asks, home } = pool({ manifest: two, home: at });
    await asks({ action: "room", room: "Attic" });
    expect(home()).toEqual(at);
    // Two thermometers in one room are both there, and a room that is empty stays one.
    await asks({ action: "room", reading: "deep", room: "cellar" });
    expect(home().sensors.map(({ room }) => room)).toEqual(["Cellar", "Cellar"]);
    await asks({ action: "room", reading: "deep", room: "Shed" });
    const rooms = [...at.rooms, { id: "r3", name: "Shed" }];
    expect(home()).toEqual({
      rooms,
      sensors: [{ ...at.sensors[0], room: "Shed" }, at.sensors[1]],
    });
    await asks({ action: "room", reading: "deep", room: null });
    expect(home().sensors).toEqual([at.sensors[1]]);
    await asks({ action: "room", room: null });
    expect(home()).toEqual({ rooms, sensors: [] });
  });

  it("leaves its doors and alarms where they are as its readings go out of their room", async () => {
    const leak = { sensor: "device:pool/sink", is: "water", room: "Shed" } as const;
    const { asks, home } = pool({
      home: { rooms: [{ id: "r1", name: "Shed" }], sensors: [{ sensor: "device:pool/deep", is: "temperature", room: "Shed" }, leak] },
    });
    await asks({ action: "room", room: null });
    expect(home()).toEqual({ rooms: [{ id: "r1", name: "Shed" }], sensors: [leak] });
  });

  it("has the first of them in the room it is given, by any name of that", async () => {
    const { asks, home } = pool({
      manifest: two,
      home: {
        rooms: [{ id: "r1", name: "Balcony", also: ["Балкон"] }],
        sensors: [{ sensor: "ha:home/a", is: "humidity", room: "Balcony" }],
      },
    });
    await asks({ action: "room", room: "балкон" });
    expect(home().sensors.at(-1)).toEqual({ sensor: deep, is: "temperature", room: "Balcony" });
    expect(home().rooms).toHaveLength(1);
  });
});

describe("a reading that only its device has a word for", () => {
  const own = (many: number) =>
    manifestOf({
      ...{ settings: undefined, tools: undefined },
      readings: Array.from({ length: many }, (_, which) => ({ id: `r${String(which)}`, quantity: `made${String(which)}`, unit: "mV" })),
    });
  const placed = (which: number, unit: string) => ({
    ...{ sensor: `device:other/r${String(which)}`, is: `of:made${String(which)}` as const, room: "Shed" },
    measure: { unit, digits: 1 },
  });

  it("is left out where the home has it in another unit, and says so where it alone is placed", async () => {
    const { asks, home } = pool({ manifest: own(2), home: { rooms: [{ id: "r1", name: "Shed" }], sensors: [placed(0, "V")] } });
    await asks({ action: "room", room: "Attic" });
    expect(home().sensors.map(({ sensor }) => sensor)).toEqual(["device:other/r0", "device:pool/r1"]);
    await expect(asks({ action: "room", reading: "r0", room: "Attic" })).rejects.toEqual(refused("error.home.otherUnit"));
  });

  it("shares a room with another of its kind, and moves with the rest of its device", async () => {
    const { asks, home } = pool({ manifest: own(3), home: { rooms: [{ id: "r1", name: "Shed" }], sensors: [placed(1, "mV")] } });
    const { readings } = (await asks({ action: "room", room: "shed" })) as {
      readonly readings: readonly { readonly id: string; readonly room?: string }[];
    };
    expect(readings.map(({ id, room }) => [id, room])).toEqual([
      ["r0", "Shed"],
      ["r1", "Shed"],
      ["r2", "Shed"],
    ]);
    expect(home().sensors.map(({ sensor }) => sensor)).toEqual(["device:other/r1", "device:pool/r0", "device:pool/r1", "device:pool/r2"]);
    await asks({ action: "room", reading: "r1", room: "Attic" });
    await asks({ action: "room", room: "Attic" });
    await asks({ action: "room", room: "Shed" });
    const roomOf = (id: string) => home().sensors.find(({ sensor }) => sensor === `device:pool/${id}`)?.room;
    expect(["r0", "r1", "r2"].map(roomOf)).toEqual(["Shed", "Shed", "Shed"]);
  });

  it("is one of as many as a home and a screen have room for", async () => {
    const { asks, home } = pool({ manifest: own(HOME_OTHERS_MAX + 1) });
    await asks({ action: "room", room: "Attic" });
    expect(home().sensors).toHaveLength(HOME_OTHERS_MAX);
    await expect(asks({ action: "room", reading: `r${String(HOME_OTHERS_MAX)}`, room: "Attic" })).rejects.toEqual(
      refused("error.home.manyKinds"),
    );
  });

  it("keeps the place it has where there is room for no more, whatever comes before it in the description", async () => {
    const last = HOME_OTHERS_MAX;
    const { asks, home } = pool({
      manifest: own(HOME_OTHERS_MAX + 1),
      home: { rooms: [{ id: "r1", name: "Shed" }], sensors: [{ ...placed(last, "mV"), sensor: `device:pool/r${String(last)}` }] },
    });
    await asks({ action: "room", room: "Attic" });
    expect(home().sensors).toHaveLength(HOME_OTHERS_MAX);
    expect(home().sensors).toContainEqual(expect.objectContaining({ sensor: `device:pool/r${String(last)}`, room: "Attic" }));
  });

  it("is said to be in no room where the home has another quantity or unit of that name, and takes its place", async () => {
    const at: HomePlaces = {
      rooms: [{ id: "r1", name: "Shed" }],
      sensors: [
        { sensor: "device:pool/r0", is: "temperature", room: "Shed" },
        { ...placed(1, "V"), sensor: "device:pool/r1" },
      ],
    };
    const { asks, home } = pool({ manifest: own(2), home: at });
    const { readings } = (await asks({ action: "home" })) as { readonly readings: readonly { readonly room?: string }[] };
    expect(readings.map(({ room }) => room)).toEqual([undefined, undefined]);
    await asks({ action: "room", room: "Shed" });
    expect(
      home()
        .sensors.map(({ is, measure }) => [is, measure?.unit])
        .toSorted(),
    ).toEqual([
      ["of:made0", "mV"],
      ["of:made1", "mV"],
    ]);
  });

  it("is outside only as one room is, and a range that is said of that room ends it", async () => {
    const { asks, home } = pool({
      home: { rooms: [{ id: "r1", name: "Shed" }], sensors: [{ sensor: "device:pool/deep", is: "temperature", room: "Shed" }] },
    });
    await expect(asks({ action: "comfortable", outside: true })).rejects.toEqual(refused("error.home.outsideOfRoom"));
    await asks({ action: "comfortable", room: "Shed", outside: true });
    await asks({ action: "comfortable", room: "Shed", temperature: null });
    expect(home().rooms).toMatchObject([{ name: "Shed", outside: true }]);
    await asks({ action: "comfortable", room: "Shed", temperature: [5, 12] });
    expect(home().rooms).toEqual([{ id: "r1", name: "Shed", comfortable: { temperature: [5, 12] } }]);
  });

  it("is shown where a screen has room for it, in place of what nothing in the home measures any more", async () => {
    const there = Array.from({ length: 5 }, (_, which) => ({ ...placed(which, "mV"), sensor: `device:pool/r${String(which)}` }));
    const at: HomePlaces = { rooms: [{ id: "r1", name: "Shed" }], sensors: there };
    const of = (...which: readonly number[]) => which.map((one): HomeShow => `of:made${String(one)}`);
    const on = { action: "screen", screen: "panel", on: true };
    const some = pool({ manifest: own(5), home: at, screen: { shows: ["co2", "of:gone"], showsAsked: ["of:past", ...of(4)] } });
    await some.asks(on);
    // Four in all, of which one was shown only as it was asked for.
    expect(some.screen()).toMatchObject({ shows: ["co2", ...of(0, 1, 2, 4)], showsAsked: [] });
    const full = pool({
      manifest: own(1),
      home: { ...at, sensors: [...there, ...[5, 6, 7].map((which) => placed(which, "mV"))] },
      screen: { shows: of(4, 5), showsAsked: of(6, 7) },
    });
    await expect(full.asks(on)).rejects.toEqual(refused("error.home.screenFull"));
  });

  it("is shown always, only when it is asked for, or never, as each kind of the home is", async () => {
    const at: HomePlaces = {
      rooms: [{ id: "r1", name: "Shed" }],
      sensors: [
        { sensor: "door", is: "door", room: "Shed" },
        { sensor: "leak", is: "water", room: "Shed" },
        { sensor: "who", is: "presence", room: "Shed" },
        { ...placed(0, "mV"), sensor: "device:pool/r0" },
        { ...placed(1, "mV"), sensor: "device:pool/r1", measure: { unit: "mV", digits: 0, title: "Thirst" } },
      ],
    };
    const { asks, screen } = pool({ manifest: own(2), home: at, screen: { shows: ["co2"], showsAsked: ["noise"] } });
    const says = async (on: boolean, asked?: boolean, kinds?: readonly HomeShow[]) => {
      const answer = await asks({
        ...{ action: "screen", screen: "panel", on },
        ...(asked === undefined ? {} : { asked }),
        ...(kinds === undefined ? {} : { kinds }),
      });
      const { shows, showsAsked } = screen() ?? {};
      return { shows, showsAsked, has: (answer as { readonly has: unknown }).has };
    };
    const mine = ["of:made0", "of:made1"];
    expect(await says(true, true)).toEqual({
      ...{ shows: ["co2"], showsAsked: ["noise", ...mine] },
      has: [
        ...["doors", "alarms", "presence", "presence-day", "of:made0"].map((kind) => ({ kind })),
        { kind: "of:made1", title: "Thirst" },
      ],
    });
    // Not always is as it was: it does not end what is shown when it is asked for.
    expect(await says(false)).toMatchObject({ shows: ["co2"], showsAsked: ["noise", ...mine] });
    expect(await says(true)).toMatchObject({ shows: ["co2", ...mine], showsAsked: ["noise"] });
    expect(await says(false, false)).toMatchObject({ shows: ["co2"], showsAsked: ["noise"] });
    // One kind by itself, whatever this device measures.
    expect(await says(true, undefined, ["doors"])).toMatchObject({ shows: ["co2", "doors"], showsAsked: ["noise"] });
    expect(await says(true, true, ["doors"])).toMatchObject({ shows: ["co2"], showsAsked: ["noise", "doors"] });
    expect(await says(false, false, ["doors", "noise"])).toMatchObject({ shows: ["co2"], showsAsked: [] });
    // When somebody was in says who is in now: it goes with that, and that stays without it.
    expect(await says(true, false, ["presence-day"])).toMatchObject({ shows: ["co2", "presence", "presence-day"] });
    expect(await says(true, true, ["presence"])).toMatchObject({ shows: ["co2"], showsAsked: ["presence"] });
    expect(await says(true, false, ["presence-day"])).toMatchObject({ shows: ["co2", "presence", "presence-day"], showsAsked: [] });
    expect(await says(false, false, ["presence-day"])).toMatchObject({ shows: ["co2", "presence"], showsAsked: [] });
    await says(true, false, ["presence-day"]);
    expect(await says(false, false, ["presence"])).toMatchObject({ shows: ["co2"], showsAsked: [] });
  });
});

describe("what measures a sensor of the home now", () => {
  const SENSOR = "device:pool/deep";
  const of = async (sensor: string, manifest: object, waiting?: object) => {
    const text = (one: object | undefined): string | null => (one === undefined ? null : textOf(one));
    const pick = {
      get: (id: string) => (id === "pool" ? ({ id, parts: [] } as unknown as DeviceRecord) : undefined),
      manifests: async () => [{ part: null, approved: text(manifest), waiting: text(waiting) }] as never,
    };
    return await refresherOf(pick, sensor);
  };

  it("is the tool that its reading names, and nothing for another home system's, a device that is gone or a reading that names none", async () => {
    expect(await of(SENSOR, manifestOf())).toEqual({ deviceId: "pool", board: null, tool: "dip", maxMs: 5_000 });
    expect(await of("ha:home/pool", manifestOf())).toBeUndefined();
    expect(await of("device:pond/deep", manifestOf())).toBeUndefined();
    expect(await of("device:pool/shallow", manifestOf())).toBeUndefined();
    expect(await of(SENSOR, manifestOf({ readings: [reading] }))).toBeUndefined();
  });

  it("is no tool, and of no reading, that new firmware has otherwise and nobody approved yet", async () => {
    const same = { settings: [trim, { ...trim, id: "other" }] };
    expect(await of(SENSOR, manifestOf(), manifestOf(same))).toMatchObject({ tool: "dip" });
    const tool = { ...dip, inputSchema: { type: "object", properties: { deep: { type: "boolean" } } } };
    expect(await of(SENSOR, manifestOf(), manifestOf({ tools: [tool] }))).toBeUndefined();
    const another = { id: "deep", quantity: "level", unit: "cm", refreshedBy: "dip" };
    expect(await of(SENSOR, manifestOf(), manifestOf({ readings: [another] }))).toBeUndefined();
  });
});
