import { describe, expect, it } from "vitest";

import {
  CatalogueDaysSchema,
  CatalogueDoneSchema,
  CatalogueReadSchema,
  CatalogueSchema,
  viewAt,
  type Catalogue,
  type ControlView,
} from "../src/controls.js";
import { HOME_CHART_STEPS } from "../src/home-charts.js";
import {
  controlsOf,
  drawnAs,
  entryOfLine,
  entryOfRoom,
  isRefused,
  lineNow,
  switchWords,
  daysOfAll,
  lookedOfAll,
  nowOfAll,
  readThingControls,
  refusedWhy,
  viewNamed,
  viewsOfLine,
  wattsNow,
  type ControlsRead,
} from "../src/controls-drawn.js";
import { CAPABILITIES_MAX, DAYS_AT_ONCE, READ_AT_ONCE, refKey, type CapabilityRef } from "../src/catalogue.js";
import { canvasCoreEnglish } from "../src/locales/core-canvas.js";
import { lookedOfThings, playedCatalogue, type PlayedHome } from "../src/played-catalogue.js";
import type { ThingNow, ThingsSet } from "../src/things-ipc.js";
import { thingLines } from "../src/things-view.js";

/**
 * A home that is played answers `catalogue` from the list that it shows, by the owner's own functions; and a list is drawn
 * from what that answers. Both are tried here over one small home: a lamp, two lights that go by one name, a strip of two
 * outlets that measures what it draws, and a plug that nobody said what it holds.
 */
const has = (trait: ThingNow["has"][number]["trait"], value: ThingNow["has"][number]["value"], part = "1") => ({ part, trait, value });
const light = (id: string, over: Partial<ThingNow> = {}): ThingNow => ({
  ...{ id, kind: "light", state: "there", room: "Kitchen", has: [has("onOff", false), has("level", 40)] },
  ...over,
});
function home(isMember = false) {
  let things: readonly ThingNow[] = [
    light("lamp", { name: "Lamp", has: [has("onOff", true), has("level", 60)] }),
    light("c1", { name: "Ceiling" }),
    light("c2", { name: "Ceiling", state: "away" }),
    {
      ...{ id: "strip", kind: "plug", state: "there", name: "Strip", room: "Kitchen", holds: "lamp" },
      has: [has("onOff", true, "1"), has("onOff", false, "2"), has("power", 12, "1"), has("power", 30, "2")],
    },
    { id: "plug", kind: "plug", state: "there", name: "Plug", room: "Hall", has: [has("onOff", false)] },
    { id: "new", kind: "light", state: "there", isNew: true, has: [has("onOff", false)] },
  ];
  const asked: unknown[] = [];
  const played: PlayedHome = {
    list: async () => ({ rooms: [{ name: "Kitchen" }, { name: "Hall" }], things }),
    set: async (payload): Promise<ThingsSet> => {
      asked.push(payload);
      const told = things.filter(({ id, room, kind }) =>
        payload["id"] === undefined ? room === payload["room"] && kind === payload["kind"] : id === payload["id"],
      );
      things = things.map((one) =>
        told.includes(one) && one.state === "there"
          ? {
              ...one,
              has: one.has.map((its) =>
                its.trait === payload["trait"] && (payload["part"] ?? its.part) === its.part
                  ? { ...its, value: payload["value"] as (typeof its)["value"] }
                  : its,
              ),
            }
          : one,
      );
      return {
        ends: told.map(({ id, name = "", state }) => ({ id, name, how: state === "there" ? "done" : "unanswered" })),
        leftOut: [],
        unknown: [],
      };
    },
    isMember,
  };
  const read = async (): Promise<ControlsRead> => {
    const { entries } = CatalogueSchema.parse(await playedCatalogue(played, { action: "look" }));
    const now = await nowOfAll(
      entries.flatMap(({ views }) => views.map(({ ref }) => ref)),
      async (refs) => CatalogueReadSchema.parse(await playedCatalogue(played, { action: "read", refs: [...refs] })),
    );
    return { entries, now: (ref) => now.get(refKey(ref)) };
  };
  const lines = async () => thingLines((await played.list()).things.filter(({ isNew }) => isNew !== true));
  return { played, asked, read, lines };
}

describe("the catalogue of a home that is played", () => {
  it("has each thing that was placed, those that go by one name as one, and those of a kind in a room", async () => {
    const { read } = home();
    const { entries } = await read();
    expect(entries.map(({ id }) => id).filter((id) => !id.startsWith("group:"))).toEqual(["lamp", "c1", "c2", "strip", "plug"]);
    expect(entryOfLine(entries, ["c1", "c2"])).toMatchObject({ is: "group", name: "Ceiling", members: ["c1", "c2"] });
    expect(entryOfLine(entries, ["lamp"])?.id).toBe("lamp");
    expect(entryOfLine(entries, ["lamp", "c1"])).toBeUndefined();
    expect(entryOfRoom(entries, "Kitchen", "light")?.members).toEqual(["lamp", "c1", "c2"]);
    expect(entryOfRoom(entries, "Hall", "light")).toBeUndefined();
  });

  it("says how each is now: a thing as its list does, several that are one as those that answer", async () => {
    const { read, lines } = home();
    const controls = await read();
    const allLines = await lines();
    const [lamp, ceiling, strip, plug] = allLines.map((line) => lineNow(controls, line));
    expect(lamp).toMatchObject({ isOn: true, isSaid: true, brightness: 60 });
    expect([lamp?.switches.length, lamp?.levels[0]?.view.kind, lamp?.switches[0]?.which, lamp?.watts]).toEqual([
      1,
      "level",
      undefined,
      undefined,
    ]);
    // One of the two does not answer: what is said of them is what the other says.
    expect(ceiling).toMatchObject({ isOn: false, brightness: 40 });
    // A strip has a switch for each outlet, called by its part, and draws what its outlets do together.
    expect(strip?.switches.map(({ view, which }) => [view.ref.part, which])).toEqual([
      ["1", "1"],
      ["2", "2"],
    ]);
    expect([strip?.isOn, strip?.watts, strip?.levels]).toEqual([true, 42, []]);
    // All that a line has: each says which it is among those of its own name, and one that is alone of its name says nothing.
    const all = (ids: readonly string[]) => viewsOfLine(controls.entries, ids).map(({ view, which }) => [view.ref.name, which]);
    expect(all(["lamp"])).toEqual([
      ["onOff", undefined],
      ["level", undefined],
    ]);
    expect(all(["strip"])).toEqual([
      ["onOff", "1"],
      ["onOff", "2"],
      ["power", "1"],
      ["power", "2"],
    ]);
    expect([plug?.isOn, plug?.watts]).toEqual([false, undefined]);
    // One outlet that said is enough for a strip to be said; a line of which nothing was said is not off.
    expect([strip?.isSaid, plug?.isSaid]).toEqual([true, true]);
    const [lampLine] = allLines;
    if (lamp === undefined || plug === undefined || lampLine === undefined) throw new Error("the played home has a lamp and a plug");
    const unsaid = lineNow({ entries: controls.entries, now: () => undefined }, lampLine);
    expect([unsaid.switches.length, unsaid.isOn, unsaid.isSaid]).toEqual([1, false, false]);
    expect([lamp, plug, unsaid].map((now) => switchWords(canvasCoreEnglish, "en", now))).toEqual(["On", "Off", "Not known"]);
    expect(switchWords(canvasCoreEnglish, "en", { ...unsaid, switches: [] })).toBeUndefined();
    expect(wattsNow(controls, ["strip", "lamp"])).toBe(42);
    const gone: CapabilityRef = { entry: "nothing", sort: "set", name: "onOff" };
    expect(await playedCatalogue(home().played, { action: "read", refs: [gone] })).toEqual({ now: [{ untold: "gone" }] });
  });

  it("says of a lamp in a colour that its white is not in use, as an owner does, and of one in white nothing", async () => {
    const lamp = (saturation: number): ThingNow =>
      light("lamp", { has: [has("onOff", true), has("colorTemp", 3_330), has("color", { hue: 235, saturation })] });
    const refs = ["colorTemp", "color"].map((name): CapabilityRef => ({ entry: "lamp", part: "1", sort: "set", name }));
    const now = async (saturation: number) => {
      const played: PlayedHome = {
        list: async () => ({ rooms: [], things: [lamp(saturation)] }),
        set: async () => ({ ends: [], leftOut: [], unknown: [] }),
      };
      return CatalogueReadSchema.parse(await playedCatalogue(played, { action: "read", refs })).now;
    };
    expect(await now(100)).toEqual([
      { value: 3_330, state: "there", idle: true },
      { value: { hue: 235, saturation: 100 }, state: "there" },
    ]);
    expect((await now(0))[0]).toEqual({ value: 3_330, state: "there" });
  });

  it("has a lamp's white between the ends that its list says, as a home that is not played has it", () => {
    const white = (kelvin?: [number, number]) => {
      const lamp = light("lamp", {
        has: [has("onOff", true), { ...has("colorTemp", 3_330), ...(kelvin === undefined ? {} : { kelvin }) }],
      });
      const view = lookedOfThings({ rooms: [], things: [lamp] })[0]?.views.find(({ ref }) => ref.name === "colorTemp");
      return view === undefined ? undefined : [drawnAs(view, { value: 3_330 }), view.min, view.max];
    };
    // Whichever end the list says first.
    expect(white([2_000, 5_000])).toEqual(["level", 2_000, 5_000]);
    expect(white([5_000, 2_000])).toEqual(["level", 2_000, 5_000]);
    // One whose ends nobody knows is a figure, which is typed.
    expect(white()).toEqual(["figure", undefined, undefined]);
  });

  it("sets one by the request that an owner would make of it, and says how it is after that", async () => {
    const { played, asked, read } = home();
    const { entries } = await read();
    const outlet = viewsOfLine(entries, ["strip"], "onOff").find(({ which }) => which === "2")?.view;
    const all = viewNamed(entryOfRoom(entries, "Kitchen", "light"), "onOff");
    if (outlet === undefined || all === undefined) throw new Error("the strip has an outlet, and the kitchen its lights");
    const done = CatalogueDoneSchema.parse(await playedCatalogue(played, { action: "do", ref: outlet.ref, value: true }));
    expect(done).toMatchObject({ now: { value: true }, things: { ends: [{ id: "strip", how: "done" }] } });
    expect(asked).toEqual([{ action: "set", id: "strip", part: "2", trait: "onOff", value: true }]);
    expect(done).not.toHaveProperty("did");
    // Given the words of whoever looks, it says a press as an owner does: what was done and when.
    const worded = { ...played, words: { core: canvasCoreEnglish, locale: "en" as const, zone: "UTC" } };
    expect(CatalogueDoneSchema.parse(await playedCatalogue(worded, { action: "do", ref: outlet.ref, value: true })).did).toMatch(
      /^Switched on here, \d{2}:\d{2}$/,
    );
    // And all else as an owner does: what each is called, what stands in a card's head, and how each is in words.
    const looked = CatalogueSchema.parse(await playedCatalogue(worded, { action: "look", refs: [all.ref] }));
    expect(looked.written).toEqual({ locale: "en", zone: "UTC" });
    expect(looked.entries[0]?.views.map(({ label, head }) => [label, head])).toEqual([["Switch", "switch"]]);
    // What stands in a head goes by all that a thing has: one outlet of a strip is no main switch, looked at alone either.
    const one = CatalogueSchema.parse(await playedCatalogue(worded, { action: "look", refs: [outlet.ref] }));
    expect(one.entries[0]?.views.map(({ head }) => head)).toEqual([undefined]);
    const now = CatalogueReadSchema.parse(await playedCatalogue(worded, { action: "read", refs: [outlet.ref] })).now;
    expect(now).toEqual([{ value: true, state: "there", said: "on" }]);
    // Given none, it says none.
    expect(CatalogueSchema.parse(await playedCatalogue(played, { action: "look", refs: [all.ref] }))).not.toHaveProperty("written");
    const lit = CatalogueDoneSchema.parse(await playedCatalogue(played, { action: "do", ref: all.ref, value: true }));
    expect(asked.at(-1)).toEqual({ action: "set", room: "Kitchen", kind: "light", trait: "onOff", value: true });
    expect(lit.things?.ends.map(({ how }) => how)).toEqual(["done", "done", "unanswered"]);
    expect(lit.now.value).toBe(true);
    await expect(
      playedCatalogue(played, { action: "do", ref: { entry: "nothing", sort: "set", name: "onOff" }, value: true }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("gives several of one name that stand in no room each their own control, told apart by their place in the line", async () => {
    const spare = ["x", "y"].map(
      (id): ThingNow => ({ id, kind: "light", state: "there", name: "Spare", has: [has("onOff", false), has("level", 40)] }),
    );
    const entries = lookedOfThings({ rooms: [], things: spare });
    expect(entryOfLine(entries, ["x", "y"])).toBeUndefined();
    expect(viewsOfLine(entries, ["x", "y"], "onOff").map(({ view, which }) => [view.ref.entry, which])).toEqual([
      ["x", "1"],
      ["y", "2"],
    ]);
    const read: ControlsRead = { entries, now: ({ entry }) => ({ value: entry === "y" }) };
    expect(lineNow(read, { all: spare })).toMatchObject({ isOn: true, levels: [{ which: "1" }, { which: "2" }] });
  });

  it("shows a member what is theirs to set, and why a plug that nobody said what it holds is not", async () => {
    const { read, lines } = home(true);
    const controls = await read();
    const of = (id: string) => viewNamed(entryOfLine(controls.entries, [id]), "onOff");
    expect(of("lamp")?.cannot).toBeUndefined();
    expect(of("plug")?.cannot?.why).toBe("admin");
    // What is on is told them. What the home draws is the admins': an owner shows a member no such control, and the strip has nothing of that name for them.
    expect(viewNamed(entryOfLine(controls.entries, ["strip"]), "power")).toBeUndefined();
    const strip = (await lines()).find(({ first }) => first.id === "strip");
    expect(strip === undefined ? undefined : lineNow(controls, strip)).toMatchObject({ isOn: true });
    expect(wattsNow(controls, ["strip"])).toBeUndefined();
    const power = { entry: "strip", sort: "read", name: "power", part: "1" } as const;
    expect(await playedCatalogue(home(true).played, { action: "read", refs: [power] })).toEqual({ now: [{ untold: "nothing" }] });
    expect(await playedCatalogue(home().played, { action: "read", refs: [power] })).toMatchObject({ now: [{ value: expect.any(Number) }] });
  });

  it("answers for given capabilities with those alone, and sets nothing that is read", async () => {
    const { played } = home();
    const on = { entry: "strip", sort: "set", name: "onOff", part: "2" } as const;
    const { entries } = (await playedCatalogue(played, { action: "look", refs: [on] })) as Catalogue;
    expect(entries.map(({ id, capabilities, views }) => [id, capabilities.length, views.map(({ ref }) => ref)])).toEqual([
      ["strip", 1, [on]],
    ]);
    const power = { entry: "strip", sort: "read", name: "power", part: "1" } as const;
    await expect(playedCatalogue(played, { action: "do", ref: power, value: 1 })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      i18n: { key: "error.catalogue.notSet" },
    });
    await expect(playedCatalogue(played, { action: "do", ref: { ...on, entry: "nothing" }, value: true })).rejects.toMatchObject({
      code: "NOT_FOUND",
      i18n: { key: "error.catalogue.unknown" },
    });
  });
});

describe("what a list draws of a control", () => {
  it("draws it by its kind, but for one that is not told and one that is not set here", () => {
    const toggle = { kind: "toggle" } as const;
    expect(drawnAs(toggle, { value: true })).toBe("toggle");
    expect(drawnAs(toggle, { untold: "admin" })).toBe("untold");
    // A switch that is an admin's shows how it is at a glance, and stands still.
    expect(drawnAs({ ...toggle, cannot: { why: "admin" } }, undefined)).toBe("toggle");
    expect(drawnAs({ ...toggle, cannot: { why: "device" } }, undefined)).toBe("held");
    expect(drawnAs({ kind: "level", cannot: { why: "admin" } }, undefined)).toBe("held");
    expect(drawnAs({ kind: "level" }, undefined)).toBe("level");
    // What is only read, and what is asked for in a chat, is words whoever looks.
    expect(drawnAs({ kind: "reading" }, undefined)).toBe("reading");
    expect(drawnAs({ kind: "command", cannot: { why: "chat" } }, undefined)).toBe("command");
  });

  it("refuses one way alone where the view names it", () => {
    expect([isRefused({}, true), isRefused({ cannot: { why: "admin" } }, false)]).toEqual([false, true]);
    expect([true, false].map((next) => isRefused({ cannot: { why: "admin", only: "on" } }, next))).toEqual([true, false]);
    expect([true, false].map((next) => refusedWhy({ cannot: { why: "device", only: "on" } }, next))).toEqual(["device", undefined]);
    expect(refusedWhy({}, true)).toBeUndefined();
  });

  it("reads a home's things, and leaves its devices to their own pages", async () => {
    const { entries } = await home().read();
    const [lamp] = entries;
    if (lamp === undefined) throw new Error("the played home has no lamp");
    const board = { ...lamp, id: "device:d1", is: "device" as const };
    const asked: number[] = [];
    const written = { locale: "en" as const, zone: "Europe/Sofia" };
    const read = await readThingControls(
      async () => ({ entries: [board, ...entries], written }),
      async (refs) => {
        asked.push(refs.length);
        return { now: refs.map(({ entry }) => ({ value: entry })) };
      },
    );
    expect(read.entries.map(({ id }) => id)).toEqual(entries.map(({ id }) => id));
    expect(asked).toEqual([entries.flatMap(({ views }) => views).length]);
    const [first] = lamp.views;
    expect(first === undefined ? undefined : controlsOf(read).now(first.ref)).toEqual({ value: "lamp" });
    // In whose words it is written, in which time zone its times are, and when it was read, goes with what was read.
    expect(read.written).toEqual(written);
    expect(Math.abs((read.at ?? 0) - Date.now())).toBeLessThan(5_000);
  });

  it("asks for many days with as few requests as take them all, and has a day of those alone that have one", async () => {
    const refs = Array.from(
      { length: DAYS_AT_ONCE + 2 },
      (_, at): CapabilityRef => ({ entry: "sensor", sort: "read", name: "temperature", part: String(at) }),
    );
    const steps = Array.from({ length: HOME_CHART_STEPS }, (_, at) => (at === 0 ? ([20, 21, 22] as [number, number, number]) : null));
    const asked: number[] = [];
    const days = await daysOfAll(refs, async (some) => {
      asked.push(some.length);
      // The first of each request has a day; of the next nothing is remembered, and the third is an admin's.
      return CatalogueDaysSchema.parse({
        from: 600_000,
        stepMs: 600_000,
        days: some.map((_, at) => [{ steps }, {}, { untold: "admin" }][at] ?? {}),
      });
    });
    expect(asked).toEqual([DAYS_AT_ONCE, 2]);
    expect([...days.keys()]).toEqual([refKey(refs[0] as CapabilityRef), refKey(refs[DAYS_AT_ONCE] as CapabilityRef)]);
    expect(days.get(refKey(refs[0] as CapabilityRef))).toEqual({ from: 600_000, stepMs: 600_000, steps });
  });

  it("remembers nothing of a home that is played: a day is asked for and none is drawn", async () => {
    const { played } = home();
    const ref: CapabilityRef = { entry: "lamp", sort: "set", name: "onOff" };
    const answer = CatalogueDaysSchema.parse(await playedCatalogue(played, { action: "day", refs: [ref, ref] }));
    expect(answer.days).toEqual([{}, {}]);
    expect(await daysOfAll([ref], async () => answer)).toEqual(new Map());
  });

  it("looks at many with as few requests as take them all, and finds a control among entries that came in parts", async () => {
    const refs = Array.from(
      { length: CAPABILITIES_MAX + 2 },
      (_, at): CapabilityRef => ({ entry: "strip", sort: "set", name: "onOff", part: String(at) }),
    );
    const asked: number[] = [];
    const entries = await lookedOfAll(refs, async (some) => {
      asked.push(some.length);
      const views = some.map((ref): ControlView => ({ ref, kind: "toggle", type: "boolean" }));
      return { entries: [{ id: "strip", is: "thing", types: ["plug"], capabilities: [], views }] };
    });
    expect(asked).toEqual([CAPABILITIES_MAX, 2]);
    // One entry, looked at twice: each of its controls is found in the part that has it.
    expect(entries).toHaveLength(2);
    const last = refs.at(-1) as CapabilityRef;
    expect(viewAt(entries, last)).toEqual({ entry: entries[1], view: { ref: last, kind: "toggle", type: "boolean" } });
    expect(viewAt(entries, { ...last, part: "none" })).toBeUndefined();
    expect(viewAt(entries, { ...last, entry: "lamp" })).toBeUndefined();
    expect(await lookedOfAll([], async () => ({ entries: [] }))).toEqual([]);
    expect(asked).toHaveLength(2);
  });

  it("asks how many are now with as few requests as take them all", async () => {
    const refs = Array.from(
      { length: READ_AT_ONCE + 3 },
      (_, at): CapabilityRef => ({ entry: `t${String(at)}`, sort: "set", name: "onOff" }),
    );
    const asked: number[] = [];
    const now = await nowOfAll(refs, async (some) => {
      asked.push(some.length);
      return { now: some.map(({ entry }) => ({ value: entry })) };
    });
    expect(asked).toEqual([READ_AT_ONCE, 3]);
    expect([now.size, now.get(refKey(refs.at(-1) as CapabilityRef))]).toEqual([refs.length, { value: `t${String(READ_AT_ONCE + 2)}` }]);
  });
});
