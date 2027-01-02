import {
  canonicalJson,
  CatalogueDaysSchema,
  CatalogueDoneSchema,
  CatalogueReadSchema,
  CatalogueSchema,
  HOME_CHART_STEPS,
  HOME_HISTORY_STEP_S,
  refOf,
  type CatalogueDays,
  type CatalogueDone,
  type CapabilityRef,
  type ClientEvent,
  type ControlNow,
  type LookedEntry,
  type ThingDescription,
  type ThingsList,
} from "@tavi/contracts";
import { capture, fakeLamp, fakePlug, fakeThings, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { main } from "../../src/main.js";
import { addShed, homeDirectory, ID, running, shedManifest } from "../support/catalogue-home.js";
import { programOf } from "../support/device-calls.js";
import { householdOf, withSam } from "../support/household.js";

/**
 * The controls of a home, asked of a real owner: each capability as a view, how it is now from wherever that is kept, and a
 * value set at a control, which ends as the request that sets it today ends.
 */

/** Two outlets that switch, each by itself. */
const strip = (id: string): ThingDescription => ({
  ...{ id, kind: "plug", title: "Strip", there: true },
  has: [
    { part: "1", trait: "onOff" },
    { part: "2", trait: "onOff" },
  ],
});
/** The shed, with something that its maker holds to the device itself. */
const SHED = shedManifest([{ id: "Locked", title: "Locked", type: "boolean", default: false, level: "safety" }]);

type Asked = {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly i18n?: { readonly key: string } };
};
/** How a request ended, without the words of a refusal: what two requests are compared by. */
const endOf = ({ ok, error }: Asked) => (ok ? { ok } : { ok, code: error?.code, key: error?.i18n?.key });

describe("the controls of a home", () => {
  const home = async () => {
    const fake = fakeThings("fake:home", [
      fakeLamp(ID(1)),
      fakeLamp(ID(2)),
      fakePlug(ID(3)),
      fakeLamp(ID(4)),
      strip(ID(5)),
      fakePlug(ID(6)),
      fakeLamp(ID(7)),
      // What another system calls it may be what something else is called there too: it stays out of the home until a test places it.
      { ...fakePlug(ID(8)), title: "ceiling" },
    ]);
    const directory = homeDirectory();
    const mine = await householdOf(directory, running, { prepare: withSam, runtime: { thingProviders: [fake.provider] } });
    const [admin, sam] = [await mine.signIn("Laptop"), await mine.join("Sam")];
    type Who = typeof admin;
    const asks = async (as: Who, command: string, payload: object): Promise<Asked> =>
      (await mine.bridge.ask(command as never, payload as never, as.caller)) as Asked;
    const answered = async (as: Who, command: string, payload: object): Promise<unknown> => {
      const answer = await asks(as, command, payload);
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      return answer.result;
    };
    await waitFor(async () => ((await answered(admin, "things", { action: "list" })) as ThingsList).things.length === 8);
    for (const [id, more] of [
      [1, { room: "Kitchen", name: "ceiling" }],
      [2, { room: "Kitchen", name: "ceiling", together: true }],
      [3, { room: "Kitchen", name: "radiator", holds: "heater" }],
      [4, { room: "Bedroom", name: "bedside" }],
      [5, { room: "Kitchen", name: "strip", holds: "lamp" }],
      [6, { room: "Kitchen", name: "fridge", holds: "alwaysOn" }],
      // Beside it the two of the ceiling are a group by their name, and not all the lights that the kitchen has.
      [7, { room: "Kitchen", name: "counter" }],
    ] as const)
      await answered(admin, "things", { action: "change", id: ID(id), ...more });
    await addShed(mine.owner.handle.runtime.devices, SHED);
    await waitFor(async () => {
      const opened = await connectToDevice(namedDeviceFolder(directory, "shed")).catch(() => undefined);
      opened?.close();
      return opened !== undefined;
    });
    /** The board's program: it takes what it is asked, and says so. */
    const connects = async () => {
      const { client, set } = await programOf(directory, "shed");
      let took = 0;
      let said = 0;
      const answers = setInterval(() => {
        for (const { id, value, n } of set().slice(took) as Extract<ClientEvent, { readonly kind: "device.set" }>[]) {
          took += 1;
          if (value !== undefined)
            void client.request(
              "device",
              { action: "applied", id, value, status: "applied", n } as never,
              `applied-${String((said += 1))}`,
            );
        }
      }, 5);
      running.push(() => clearInterval(answers));
      const measures = async (quantity: string, value: number) =>
        await client.request(
          "device",
          { action: "sensor", kind: "env.reading", eventId: `m${String((said += 1))}`, data: { quantity, value } } as never,
          `m${String(said)}`,
        );
      return { measures };
    };
    const look = async (as: Who, more: object = {}): Promise<readonly LookedEntry[]> =>
      CatalogueSchema.parse(await answered(as, "catalogue", { action: "look", ...more })).entries;
    const read = async (as: Who, refs: readonly CapabilityRef[]): Promise<readonly ControlNow[]> =>
      CatalogueReadSchema.parse(await answered(as, "catalogue", { action: "read", refs })).now;
    const day = async (as: Who, refs: readonly CapabilityRef[]): Promise<CatalogueDays> =>
      CatalogueDaysSchema.parse(await answered(as, "catalogue", { action: "day", refs }));
    const does = async (as: Who, ref: CapabilityRef, value: unknown): Promise<Asked> => {
      const answer = await asks(as, "catalogue", { action: "do", ref, value });
      return answer.ok ? { ok: true, result: CatalogueDoneSchema.parse(answer.result) } : answer;
    };
    /** What a person types at the terminal, of any command. */
    const typed = async (...argv: string[]): Promise<number> => await main([...argv, "--data-dir", directory], { io: capture().io });
    const types = async (...argv: string[]): Promise<number> => await typed("home", ...argv);
    return { mine, fake, admin, sam, asks, answered, look, read, day, does, connects, types, typed };
  };
  const set = (entry: string, name: string, part?: string): CapabilityRef => ({
    entry,
    sort: "set",
    name,
    ...(part === undefined ? {} : { part }),
  });
  const reads = (entry: string, name: string, part?: string): CapabilityRef => ({ ...set(entry, name, part), sort: "read" });
  const PLUGS = "group:r1/plug";
  const CEILING = "group:r1/light/ceiling";

  it("gives each capability that is a control as a view, with why whoever looks may not set it", async () => {
    const { mine, admin, sam, look } = await home();
    // Why one is held, without the words for it, which are looked at by themselves below.
    const viewed = async (as: typeof admin, entry: string) =>
      ((await look(as, { entry }))[0]?.views ?? []).map(({ ref, kind, cannot }) => [
        ref.name,
        kind,
        cannot === undefined ? undefined : { why: cannot.why, ...(cannot.only === undefined ? {} : { only: cannot.only }) },
      ]);
    expect(await viewed(admin, "device:shed")).toEqual([
      ["temperature", "reading", undefined],
      ["humidity", "reading", undefined],
      ...["rssi", "heap_free", "temp_c", "up_time"].map((name) => [name, "reading", undefined]),
      ["scent", "choice", undefined],
      ["strength", "level", undefined],
      // What its maker holds to the device itself is set there, by an admin too.
      ["locked", "toggle", { why: "device" }],
      // What a device does is asked for in a chat.
      ["puff", "command", { why: "chat" }],
    ]);
    expect(await viewed(admin, ID(1))).toEqual([
      ["onOff", "toggle", undefined],
      ["level", "level", undefined],
      ["colorTemp", "level", undefined],
      ["color", "colour", undefined],
    ]);
    // A view has what a control is drawn from, and nothing of how careful Tavi is with it.
    const [lamp] = await look(admin, { entry: ID(1) });
    expect(lamp?.views[1]).toEqual({
      ...{ ref: set(ID(1), "level", "1"), kind: "level", type: "integer", unit: "%", min: 1, max: 100, step: 1 },
      label: "Brightness",
      head: "amount",
    });
    // The owner says what each is called, and what of the lamp stands in its head: a page has no words of its own for them.
    expect(lamp?.label).toBe("ceiling");
    expect(lamp?.views.map(({ label, head }) => [label, head])).toEqual([
      ["Switch", "switch"],
      ["Brightness", "amount"],
      ["White tone", undefined],
      ["Colour", undefined],
    ]);
    expect(lamp?.views[3]?.colours?.map(({ label }) => label)).toEqual([
      ...["Red", "Orange", "Yellow", "Green"],
      ...["Turquoise", "Blue", "Purple", "Pink"],
    ]);
    // Each outlet of a strip is a row of its own, and none of them the strip's switch: also where a card looks at one alone.
    const [strip] = await look(admin, { entry: ID(5) });
    expect(strip?.views.map(({ head }) => head)).toEqual([undefined, undefined]);
    const outlet = strip?.views[0]?.ref;
    if (outlet === undefined) throw new Error("the strip has no outlet");
    const [alone] = await look(admin, { refs: [outlet] });
    expect(alone?.views.map(({ ref, head }) => [ref.part, head])).toEqual([[outlet.part, undefined]]);
    // And a lamp's brightness alone is its head's all the same.
    const [dimmer] = await look(admin, { refs: [set(ID(1), "level", "1")] });
    expect(dimmer?.views.map(({ label, head }) => [label, head])).toEqual([["Brightness", "amount"]]);
    expect((await look(sam, { entry: ID(3) }))[0]?.views[0]?.cannot).toEqual({
      why: "admin",
      only: "on",
      says: "Only an admin changes it.",
    });
    expect(lamp?.views.map(({ ref }) => ref)).toEqual(lamp?.capabilities.map((one) => refOf(lamp, one)));

    // A member sets what nobody is asked about: a heater is turned off by anybody, and on by an admin.
    expect(await viewed(sam, ID(3))).toEqual([["onOff", "toggle", { why: "admin", only: "on" }]]);
    expect(await viewed(sam, ID(6))).toEqual([["onOff", "toggle", { why: "admin", only: "off" }]]);
    expect(await viewed(sam, ID(5))).toEqual([
      ["onOff", "toggle", undefined],
      ["onOff", "toggle", undefined],
    ]);
    expect(await viewed(admin, ID(3))).toEqual([
      ["onOff", "toggle", undefined],
      ["power", "reading", undefined],
      ["energy", "reading", undefined],
    ]);
    // A room's plugs are turned off without the one that is to stay on, so that one holds nobody back.
    expect(await viewed(sam, PLUGS)).toEqual([["onOff", "toggle", { why: "admin", only: "on" }]]);
    // A device's settings are an admin's.
    expect((await viewed(sam, "device:shed")).filter(([, kind]) => kind !== "reading")).toEqual([
      ["scent", "choice", { why: "admin" }],
      ["strength", "level", { why: "admin" }],
      ["locked", "toggle", { why: "admin" }],
      ["puff", "command", { why: "chat" }],
    ]);
    // Firmware that makes something else of a setting holds it until somebody approves it, and holds no other.
    const stronger = SHED.clusters.map((cluster) => ({
      ...cluster,
      attributes: cluster.attributes.map((one) => ("max" in one ? { ...one, max: 20 } : one)),
    }));
    await mine.owner.handle.runtime.devices.describe("shed", null, canonicalJson({ ...SHED, clusters: stronger }));
    expect((await viewed(admin, "device:shed")).filter(([, kind]) => kind === "choice" || kind === "level")).toEqual([
      ["scent", "choice", undefined],
      ["strength", "level", { why: "unapproved" }],
    ]);
  });

  it("says it all in the language of whoever looks, with the time zone that their times are written in", async () => {
    const { admin, answered, read } = await home();
    await answered(admin, "workspace-settings", { action: "set", key: "locale", value: "bg" });
    await answered(admin, "workspace-settings", { action: "set", key: "timezone", value: "Europe/Sofia" });
    const looked = CatalogueSchema.parse(await answered(admin, "catalogue", { action: "look", entry: ID(1) }));
    expect(looked.written).toEqual({ locale: "bg", zone: "Europe/Sofia" });
    expect(looked.entries[0]?.views.map(({ label }) => label)).toEqual(["Ключ", "Яркост", "Тон на бялото", "Цвят"]);
    await answered(admin, "things", { action: "set", id: ID(1), trait: "onOff", value: true });
    expect((await read(admin, [set(ID(1), "onOff", "1"), reads(ID(9), "power")])).map(({ said, note }) => said ?? note)).toEqual([
      "включено",
      "Не е в дома.",
    ]);
  });

  it("reads each where it is kept, and tells nobody more than its own request does", async () => {
    const { mine, admin, sam, read, answered, connects, does } = await home();
    const { measures } = await connects();
    expect(await measures("temperatureC", 21.4)).toMatchObject({ ok: true });
    const refs = [
      set(ID(1), "onOff", "1"),
      set(ID(1), "level", "1"),
      reads(ID(3), "power", "2"),
      reads("device:shed", "temperature", "air"),
      reads("device:shed", "humidity", "air"),
      reads("device:shed", "rssi"),
      set("device:shed", "strength", "mist"),
      set("group:r1/light", "onOff"),
      reads(ID(9), "power"),
      // Of the lamp, which is there: by a name, a part and a sort that it has not.
      set(ID(1), "selfDestruct", "1"),
      set(ID(1), "onOff", "7"),
      reads(ID(1), "onOff", "1"),
    ];
    await answered(admin, "things", { action: "set", id: ID(1), trait: "onOff", value: true });
    const chosen = await does(admin, set("device:shed", "strength", "mist"), 7);
    // A board that is connected takes what is chosen at once: that is said as what a press at a thing did.
    expect(chosen).toMatchObject({ ok: true, result: { now: { value: 7 }, did: expect.stringMatching(/^Set to 7 here, \d{2}:\d{2}$/) } });
    const now = await read(admin, refs);
    expect(now).toHaveLength(refs.length);
    const [on, level, power, temperature, humidity, rssi, strength, lights, nothing, ...misnamed] = now;
    // The lamp has not gone: it has nothing that is called so.
    expect(misnamed).toEqual([1, 2, 3].map(() => ({ untold: "nothing", note: "It has nothing that is called so." })));
    expect(on).toMatchObject({ value: true, state: "there" });
    expect(on?.ageMs).toBeTypeOf("number");
    expect(level?.value).toBeTypeOf("number");
    expect(power?.value).toBeTypeOf("number");
    // What a board measured, with how long ago; and what it has not said yet, with nothing.
    expect(temperature).toMatchObject({ value: 21.4, state: "there" });
    expect(temperature?.ageMs).toBeLessThan(60_000);
    // Each with the owner's words for it: a page shows these, and makes none of its own.
    expect(on?.said).toBe("on");
    expect(temperature?.said).toBe("21.4\u00a0°C");
    expect(humidity).toEqual({ state: "there", said: "not known" });
    // What a board says of itself comes from its door, which this one is not at.
    expect(rssi).toEqual({ state: "there", said: "not known" });
    expect(strength).toMatchObject({ value: 7, state: "there" });
    // A group is on where one of it is.
    expect(lights).toMatchObject({ value: true });
    expect(nothing).toEqual({ untold: "gone", note: "It is not in the home." });

    // A lamp is in a colour or in a white: in a colour it still says the white that it had, and that is said to be not in use.
    const [white, colour] = [set(ID(1), "colorTemp", "1"), set(ID(1), "color", "1")];
    expect(await does(admin, white, 3_330)).toMatchObject({ ok: true });
    expect((await read(admin, [white]))[0]).not.toHaveProperty("idle");
    expect(await does(admin, colour, { hue: 235, saturation: 100 })).toMatchObject({ ok: true });
    expect((await read(admin, [white, colour])).map(({ value, idle, note }) => [value, idle, note])).toEqual([
      [3_330, true, "Not in use while a colour is on"],
      [{ hue: 235, saturation: 100 }, undefined, undefined],
    ]);

    // A member reads what is on; of the household's device nothing that moves, and nothing of what the home draws.
    const theirs = await read(sam, refs);
    // When it was said is not a member's, as in their own list of things.
    expect(theirs[0]).toEqual({ value: true, state: "there", said: "on" });
    expect(theirs[7]).toEqual({ value: true, said: "on" });
    // What a thing of theirs draws is no capability of it for them: it has nothing of that name, as one misnamed has.
    expect(theirs[2]).toEqual({ untold: "nothing", note: "It has nothing that is called so." });
    const admins = { state: "there", untold: "admin", note: "Only an admin is told how it is." };
    expect(theirs[3]).toEqual(admins);
    expect(theirs[5]).toEqual(admins);
    expect(theirs[6]).toEqual(admins);
    // Of their own device they read what it measures, as its page tells them.
    await mine.owner.handle.runtime.devices.belongs("shed", "p-sam");
    expect((await read(sam, refs))[3]).toMatchObject({ value: 21.4 });
    expect((await read(sam, refs))[6]).toMatchObject({ untold: "admin" });
  });

  it("gives the last day of what the home remembers to whoever may read it, and none of what it does not", async () => {
    const { mine, admin, sam, day, look, read, types } = await home();
    const power = reads(ID(3), "power", "2");
    expect(await types("place", ID(3), "--remember", "month")).toBe(EXIT.ok);
    const step = HOME_HISTORY_STEP_S;
    const newest = Math.floor(Date.now() / 1_000 / step) * step - step;
    // An hour ago it drew little, and then much: the last three of the ten minutes that are over.
    const stretches = [300, 1_200_000, 1_500_000].map((mean, at) => ({
      ...{ at: newest - (2 - at) * step, low: mean, mean, high: mean + 500, covered: step },
    }));
    const { homeHistory } = mine.owner.handle.runtime.store.asPort().repositories;
    const batch = { sensor: `${ID(3)}/2`, is: "power" as const, until: newest + step, habit: { longestMs: 0, secondMs: 0, followedMs: 0 } };
    // Kept once the owner has taken it up that it is to be remembered.
    await waitFor(async () => {
      await homeHistory.add("default", [{ ...batch, stretches }], newest + step);
      return (await homeHistory.stretches("default", { sensor: batch.sensor, is: "power" }, step, 0, 5e9)).length >= stretches.length;
    });
    // The catalogue says of it that it is remembered, which is what a page asks the day by.
    const [plug] = await look(admin, { refs: [power] });
    expect(plug?.capabilities).toMatchObject([{ name: "power", remembered: true }]);

    const refs = [power, set(ID(1), "onOff", "1"), reads("device:shed", "temperature", "air"), reads(ID(9), "power")];
    const told = await day(admin, refs);
    expect(told.stepMs).toBe(step * 1_000);
    expect(told.from % told.stepMs).toBe(0);
    // The ten minutes of now are the last of the day; those may be the next by the time it is asked.
    const first = ((newest - 2 * step) * 1_000 - told.from) / told.stepMs;
    expect([HOME_CHART_STEPS - 4, HOME_CHART_STEPS - 5]).toContain(first);
    const [ofPower, ofSwitch, ofBoard, ofNothing] = told.days;
    expect(ofPower?.steps).toHaveLength(HOME_CHART_STEPS);
    // In watts, as it is read; and nothing of the ten minutes in which nothing was kept.
    expect(ofPower?.steps?.slice(first, first + 3)).toEqual([
      [0.3, 0.3, 0.8],
      [1_200, 1_200, 1_200.5],
      [1_500, 1_500, 1_500.5],
    ]);
    // The ten minutes that are running are the day's last, with what it draws now: a card shows both under one head.
    const [now] = await read(admin, [power]);
    expect(ofPower?.steps?.filter((one) => one !== null)).toHaveLength(4);
    expect(ofPower?.steps?.at(-1)?.[2]).toBeCloseTo(now?.value as number, 0);
    // What is set has no day, and neither has what nobody said is to be remembered.
    expect(ofSwitch).toEqual({});
    expect(ofBoard).toEqual({});
    expect(ofNothing).toEqual({ untold: "gone" });

    // What a thing draws is not a member's to read, now or of the day; nor is what a household's device measures.
    expect((await day(sam, refs)).days).toEqual([{ untold: "nothing" }, {}, { untold: "admin" }, { untold: "gone" }]);
  });

  it("gives the day of what a board measures to an admin and to whose device it is, and to no other member", async () => {
    const { mine, admin, sam, day, look, answered, typed } = await home();
    const { devices } = mine.owner.handle.runtime;
    const warm = reads("device:shed", "temperature", "air");
    // The home has the shed's temperature in the kitchen, and remembers temperatures.
    await answered(admin, "hardware", { action: "room", id: "shed", reading: "temperature", room: "Kitchen" });
    expect(await typed("sensor", "history", "--kinds", "temperature")).toBe(EXIT.ok);
    const step = HOME_HISTORY_STEP_S;
    const newest = Math.floor(Date.now() / 1_000 / step) * step - step;
    const stretches = [205, 214].map((mean, at) => ({ at: newest - (1 - at) * step, low: mean - 5, mean, high: mean + 5, covered: step }));
    const { homeHistory } = mine.owner.handle.runtime.store.asPort().repositories;
    // Kept under the reading as the home placed it, which is no entry of its own.
    const of = { sensor: "device:shed/temperature", is: "temperature" as const };
    await waitFor(async () => {
      await homeHistory.add(
        "default",
        [{ ...of, until: newest + step, habit: { longestMs: 0, secondMs: 0, followedMs: 0 }, stretches }],
        newest + step,
      );
      return (await homeHistory.stretches("default", of, step, 0, 5e9)).length >= stretches.length;
    });
    expect((await look(admin, { refs: [warm] }))[0]?.capabilities).toMatchObject([{ name: "temperature", remembered: true }]);
    const heard = async (as: typeof admin) => (await day(as, [warm])).days[0]?.steps?.filter((one) => one !== null);
    const degrees = [
      [20, 20.5, 21],
      [20.9, 21.4, 21.9],
    ];
    expect(await heard(admin)).toEqual(degrees);

    // A household's device tells a member nothing that moves, of now or of the day.
    expect((await day(sam, [warm])).days).toEqual([{ untold: "admin" }]);
    // Their own device tells them its day, as it tells them how warm it is.
    await devices.belongs("shed", "p-sam");
    expect(await heard(sam)).toEqual(degrees);
    // Measured in a room that is one person's and not theirs, it goes with the room.
    await answered(admin, "hardware", { action: "room", id: "shed", reading: "temperature", room: "Bedroom" });
    await answered(admin, "things", { action: "room", room: "Bedroom", whose: "operator" });
    // The device is still theirs: it has nothing of that name for them.
    expect((await day(sam, [warm])).days).toEqual([{ untold: "nothing" }]);
    expect(await heard(admin)).toEqual(degrees);
    await answered(admin, "things", { action: "room", room: "Bedroom", whose: "household" });
    expect(await heard(sam)).toEqual(degrees);
    // Of somebody else's device a member has nothing.
    await devices.belongs("shed", "operator");
    expect((await day(sam, [warm])).days).toEqual([{ untold: "gone" }]);
  });

  it("sets a value as the request that sets it today does, for an admin, a member and a member of another's room", async () => {
    const { admin, sam, asks, answered, look, does, connects } = await home();
    await connects();
    /** The request of today that sets what `ref` is of. */
    const today = (
      entries: readonly LookedEntry[],
      ref: CapabilityRef,
      value: unknown,
    ): { readonly command: string; readonly payload: object } => {
      const entry = entries.find(({ id }) => id === ref.entry);
      if (entry?.is === "device") return { command: "hardware", payload: { action: "set", id: "shed", setting: ref.name, value } };
      if (entry?.is === "group") {
        const named = entry.name === undefined ? {} : { thing: entry.name };
        return { command: "things", payload: { action: "set", ...named, room: entry.room, kind: entry.types[0], trait: ref.name, value } };
      }
      return {
        command: "things",
        payload: { action: "set", id: ref.entry, ...(ref.part === undefined ? {} : { part: ref.part }), trait: ref.name, value },
      };
    };
    /** Two values that each capability takes, by the form of its value alone. */
    const valuesOf = ({ type, values, min = 1, max = 100 }: LookedEntry["views"][number]): readonly unknown[] => {
      if (type === "boolean") return [true, false];
      if (type === "choice") return [...(values ?? [])].slice(0, 2);
      if (type === "colour") return [{ hue: 120, saturation: 80 }];
      return [Math.round((min + max) / 2), max];
    };
    const all = await look(admin);
    const sets = all.flatMap((entry) => entry.views.filter(({ ref }) => ref.sort === "set"));
    expect(sets.length).toBeGreaterThan(20);
    const compared = async (as: typeof admin) => {
      const theirs = new Set((await look(as)).map(({ id }) => id));
      const ends: (ReturnType<typeof endOf> & { readonly entry: string })[] = [];
      for (const view of sets)
        for (const value of valuesOf(view)) {
          const asked = today(all, view.ref, value);
          const direct = await asks(as, asked.command, asked.payload);
          const done = await does(as, view.ref, value);
          // A group that is none of theirs has no room that could be named to its request: it is refused here.
          const isNoGroupOfTheirs = view.ref.entry.startsWith("group:") && !theirs.has(view.ref.entry);
          if (isNoGroupOfTheirs) expect([view.ref, done.ok, direct.ok]).toEqual([view.ref, false, false]);
          else expect([view.ref, value, endOf(done)]).toEqual([view.ref, value, endOf(direct)]);
          // What became of each thing is told as its own request tells it.
          if (direct.ok && asked.command === "things") expect((done.result as CatalogueDone).things).toEqual(direct.result);
          ends.push({ entry: view.ref.entry, ...endOf(done) });
        }
      return ends;
    };
    const refused = (ends: Awaited<ReturnType<typeof compared>>) => new Set(ends.flatMap(({ ok, key }) => (ok ? [] : [key])));
    const done = (ends: Awaited<ReturnType<typeof compared>>) => new Set(ends.flatMap(({ ok, entry }) => (ok ? [entry] : [])));
    // What a maker holds to the device is refused to an admin too, and everything else is done.
    const byAdmin = await compared(admin);
    expect(refused(byAdmin)).toEqual(new Set(["error.settings.atTheDevice"]));
    expect(done(byAdmin)).toEqual(new Set(all.filter(({ views }) => views.some(({ ref }) => ref.sort === "set")).map(({ id }) => id)));
    const byMember = await compared(sam);
    expect(refused(byMember)).toEqual(new Set(["error.people.adminOnly", "error.home.adminsThing"]));
    expect(done(byMember)).toEqual(new Set([ID(1), ID(2), ID(3), ID(4), ID(5), ID(6), ID(7), "group:r1/light", CEILING, PLUGS]));
    // Of a room that is one person's a member has nothing, and is told what its own request tells them.
    await answered(admin, "things", { action: "room", room: "Kitchen", whose: "operator" });
    expect(done(await compared(sam))).toEqual(new Set([ID(4)]));
  });

  it("switches one outlet of a strip alone, and a room's plugs without the one that is to stay on", async () => {
    const { admin, sam, read, does, answered, types } = await home();
    const outlets = [set(ID(5), "onOff", "1"), set(ID(5), "onOff", "2")] as const;
    await answered(admin, "things", { action: "set", id: ID(5), trait: "onOff", value: false });
    const second = await does(admin, outlets[1], true);
    expect(second).toMatchObject({ ok: true, result: { now: { value: true }, things: { ends: [{ id: ID(5), how: "done" }] } } });
    expect((await read(admin, outlets)).map(({ value }) => value)).toEqual([false, true]);
    // At the terminal the same: one of them by its part, and all of them without.
    expect(await types("on", "strip", "--part", "1")).toBe(EXIT.ok);
    expect(await types("off", "strip", "--part", "2")).toBe(EXIT.ok);
    expect((await read(admin, outlets)).map(({ value }) => value)).toEqual([true, false]);
    expect(await types("on", "strip")).toBe(EXIT.ok);
    expect((await read(admin, outlets)).map(({ value }) => value)).toEqual([true, true]);

    await answered(admin, "things", { action: "set", id: ID(6), trait: "onOff", value: true });
    const off = await does(sam, set(PLUGS, "onOff"), false);
    expect(off).toMatchObject({ ok: true, result: { things: { leftOut: ["fridge"] } } });
    expect((await read(admin, [set(ID(6), "onOff", "1"), ...outlets])).map(({ value }) => value)).toEqual([true, false, false]);
  });

  it("sets those that are one by their name, beside something of another kind that is called the same", async () => {
    const { admin, read, does, answered } = await home();
    await answered(admin, "things", { action: "change", id: ID(8), room: "Kitchen" });
    const all = [1, 2, 8, 7].map((n) => set(ID(n), "onOff", "1"));
    for (const { entry } of all) await answered(admin, "things", { action: "set", id: entry, trait: "onOff", value: false });
    const on = await does(admin, set(CEILING, "onOff"), true);
    expect(on).toMatchObject({ ok: true, result: { now: { value: true } } });
    expect((on.result as CatalogueDone).things?.ends).toEqual([ID(1), ID(2)].map((id) => ({ id, name: "ceiling", how: "done" })));
    expect((await read(admin, all)).map(({ value }) => value)).toEqual([true, true, false, false]);
  });

  it("says in words what is wrong where what was told did not do it", async () => {
    const { fake, admin, does, answered, read } = await home();
    await answered(admin, "things", { action: "set", id: ID(3), trait: "onOff", value: false });
    const done = await does(admin, set(ID(3), "onOff", "1"), true);
    expect(done.result).not.toHaveProperty("wrong");
    // What was done is said in a line with when it was, on the home's clock: a card keeps it under the control.
    expect((done.result as CatalogueDone).did).toMatch(/^Switched on here, \d{2}:\d{2}$/);
    await answered(admin, "workspace-settings", { action: "set", key: "locale", value: "bg" });
    expect((await does(admin, set(ID(3), "onOff", "1"), false)).result).toMatchObject({
      did: expect.stringMatching(/^Изключено оттук, \d{2}:\d{2}$/),
    });
    await answered(admin, "workspace-settings", { action: "set", key: "locale", value: "en" });
    await does(admin, set(ID(3), "onOff", "1"), true);
    // A brightness of none switches the lamp off and leaves its brightness as it was: that is what is said, not "Set to 0%".
    await answered(admin, "things", { action: "set", id: ID(1), trait: "level", value: 60 });
    const dark = await does(admin, set(ID(1), "level", "1"), 0);
    expect((dark.result as CatalogueDone).did).toMatch(/^Switched off here, \d{2}:\d{2}$/);
    expect((dark.result as CatalogueDone).now).toMatchObject({ value: 60 });
    // The lamp itself is off: the brightness that is kept is what it comes back to.
    expect((await read(admin, [set(ID(1), "onOff", "1")]))[0]).toMatchObject({ value: false });
    expect((await does(admin, set(ID(1), "level", "1"), 40)).result).toMatchObject({
      did: expect.stringMatching(/^Set to 40% here, \d{2}:\d{2}$/),
    });
    // A plug that takes what it is told and never says that it did: a page has the owner's sentence for it.
    fake.silent.add(ID(3));
    const deaf = await does(admin, set(ID(3), "onOff", "1"), false);
    expect(deaf).toMatchObject({
      ok: true,
      result: { things: { ends: [{ id: ID(3), how: "unanswered" }] }, wrong: "It did not answer. Is it switched off at the wall?" },
    });
    // What was not done has its own words, and no line of what was done.
    expect(deaf.result).not.toHaveProperty("did");
    // Nor has what waits for a board that is not connected: its own words say what was chosen, and that it waits.
    const waits = await does(admin, set("device:shed", "strength", "mist"), 5);
    expect(waits).toMatchObject({ ok: true, result: { now: { wanted: 5, waits: true, note: expect.stringContaining("Chosen: 5") } } });
    expect(waits.result).not.toHaveProperty("did");
    expect(waits.result).not.toHaveProperty("wrong");
    expect(CatalogueDoneSchema.safeParse(deaf.result).success).toBe(true);
  });

  it("does nothing that is no value to set, and says why", async () => {
    const { admin, read, does } = await home();
    expect(endOf(await does(admin, { entry: "device:shed", sort: "do", name: "puff", part: "mist" }, true))).toEqual({
      ok: false,
      code: "NOT_AUTHORIZED",
      key: "error.catalogue.inChat",
    });
    expect(endOf(await does(admin, reads(ID(3), "power", "2"), 4))).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      key: "error.catalogue.notSet",
    });
    expect(endOf(await does(admin, set("group:r9/light", "onOff"), true))).toEqual({
      ok: false,
      code: "NOT_FOUND",
      key: "error.catalogue.unknown",
    });
    // An outlet without its part would be all of them: it is no capability of the strip, and nothing is switched.
    const outlets = [set(ID(5), "onOff", "1"), set(ID(5), "onOff", "2")];
    const before = await read(admin, outlets);
    expect(endOf(await does(admin, set(ID(5), "onOff"), before[0]?.value !== true))).toEqual({
      ok: false,
      code: "NOT_FOUND",
      key: "error.catalogue.unknown",
    });
    expect((await read(admin, outlets)).map(({ value }) => value)).toEqual(before.map(({ value }) => value));
    // One that the home has not is refused by the request that would have set it.
    // It is not found, as a capability that a thing has not is not.
    expect(endOf(await does(admin, set(ID(9), "onOff"), true))).toEqual({ ok: false, code: "NOT_FOUND", key: "error.home.noThing" });
    expect(endOf(await does(admin, set("device:cellar", "volume"), 3))).toEqual({
      ok: false,
      code: "NOT_FOUND",
      key: "error.hardware.unknown",
    });
  });
});
