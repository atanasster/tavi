import { describe, expect, it } from "vitest";

import {
  aboutHowLong,
  boardOfEntry,
  CAPABILITY_SORTS,
  CAPABILITY_TYPES,
  caredCannot,
  CONTROL_COLOURS,
  CONTROL_KINDS,
  CONTROL_RULES,
  CatalogueSchema,
  clockWords,
  ControlNowSchema,
  controlNote,
  isColoured,
  controlOf,
  ControlRuleSchema,
  controlTitle,
  ControlViewSchema,
  controlWords,
  deviceEntries,
  didWords,
  hasNoSuch,
  figureWords,
  headWords,
  isAsSet,
  namedColour,
  requestOf,
  saidNow,
  settingNow,
  settingView,
  sliderStep,
  switchOfAmount,
  thingEntry,
  valueWords,
  viewOf,
  viewsOf,
  whiteTone,
  wordedEntry,
  type Capability,
  type CatalogueEntry,
  type ControlView,
  type HomeThing,
  type ShownDeviceSetting,
} from "../src/index.js";
import { TOLD_TITLES } from "../src/cluster-words.js";
import { createTranslator, SUPPORTED_LOCALES, type Locale } from "../src/i18n.js";
import { CORE_CANVAS_BG } from "../src/locales/core-canvas-bg.js";
import { canvasCoreEnglish, type CanvasCoreT } from "../src/locales/core-canvas.js";
import { CORE_CANVAS_EN } from "../src/locales/core-canvas-en.js";
import { describedAs } from "./described.js";
import { controlVectors } from "./fixtures/control-vectors.mjs";
import { AROMA, SAMPLES } from "./fixtures/sample-manifests.mjs";

const WORDS = {
  en: canvasCoreEnglish,
  bg: createTranslator({ en: CORE_CANVAS_EN, bg: CORE_CANVAS_BG }, "bg"),
} as const satisfies Record<Locale, CanvasCoreT>;

const boards: readonly CatalogueEntry[] = Object.entries(SAMPLES).flatMap(([name, manifest]) =>
  deviceEntries({ id: name, name, boards: [{ board: null, description: describedAs(manifest) }] }),
);

const BULB: HomeThing = {
  id: "matter:home/1",
  kind: "light",
  name: "Floor lamp",
  room: "Living room",
  has: [
    { is: "onOff", part: "1" },
    { is: "level", part: "1" },
    { is: "colorTemp", part: "1", mireds: [153, 454] },
    { is: "color", part: "1" },
  ],
} as HomeThing;
const PLUG: HomeThing = {
  id: "matter:home/2",
  kind: "plug",
  name: "Heater",
  room: "Living room",
  holds: "heater",
  remember: "month",
  has: [
    { is: "onOff", part: "1" },
    { is: "power", part: "1" },
    { is: "energy", part: "1" },
  ],
} as HomeThing;
const SENSOR: HomeThing = {
  id: "ha:binary_sensor.back_door",
  kind: "sensor",
  name: "Back door",
  room: "Hall",
  has: [{ is: "door" }, { is: "temperature" }],
} as HomeThing;
const things = [BULB, PLUG, SENSOR].map((thing) => thingEntry({}, thing));

const [aroma] = deviceEntries({ id: "mist", name: "Mist", boards: [{ board: null, description: describedAs(AROMA) }] });

const all = [...boards, ...things, ...(aroma === undefined ? [] : [aroma])];
const kindOf = (entry: CatalogueEntry, sort: Capability["sort"], name: string) => {
  const one = entry.capabilities.find((capability) => capability.sort === sort && capability.name === name);
  return one === undefined ? "none such" : controlOf(one);
};
const viewNamed = (entry: CatalogueEntry | undefined, sort: Capability["sort"], name: string): ControlView => {
  const view = entry === undefined ? undefined : viewsOf(entry).find(({ ref }) => ref.sort === sort && ref.name === name);
  if (view === undefined) throw new Error(`no view of ${name}`);
  return view;
};

describe("the rules that choose a control", () => {
  it("are rules as data, each of a sort and a kind that there is", () => {
    for (const rule of CONTROL_RULES) {
      expect(ControlRuleSchema.parse(rule)).toEqual(rule);
      expect(CAPABILITY_SORTS).toContain(rule.sort);
      expect(CONTROL_KINDS).toContain(rule.kind);
    }
    expect(new Set(CONTROL_RULES.map(({ kind }) => kind))).toEqual(new Set(CONTROL_KINDS));
  });

  it("can ask for nothing of what a capability is called, what it measures or whose it is", () => {
    // All that a rule may hold. A rule with another key is no rule.
    expect(Object.keys(ControlRuleSchema.shape).sort()).toEqual(["bounded", "kind", "sort", "takes", "timed", "types"]);
    expect(ControlRuleSchema.safeParse({ kind: "level", sort: "set", name: "volume" }).success).toBe(false);
    expect(ControlRuleSchema.safeParse({ kind: "level", sort: "set", of: "temperatureC" }).success).toBe(false);
  });

  it("give the same kind whatever a capability is called, measures, is titled, and however careful Tavi is with it", () => {
    const disguised = (one: Capability): Capability => ({
      ...one,
      name: "something_else",
      part: "elsewhere",
      of: "somethingElse",
      title: "Something else",
      called: "Mine",
      room: "Attic",
      level: "safety",
      class: "move",
      care: "each",
    });
    let seen = 0;
    for (const entry of all)
      for (const one of entry.capabilities) {
        expect(controlOf(disguised(one)), `${entry.id} ${one.name}`).toBe(controlOf(one));
        seen += 1;
      }
    expect(seen).toBeGreaterThan(80);
  });

  it("give every capability a kind, but a tool that takes values", () => {
    for (const entry of all)
      for (const one of entry.capabilities) {
        const takes = one.sort === "do" && one.takes !== undefined;
        expect(controlOf(one) === undefined, `${entry.id} ${one.sort} ${one.name}`).toBe(takes);
      }
  });

  it("give any form of value in any sort a kind", () => {
    for (const sort of ["read", "set"] as const)
      for (const type of CAPABILITY_TYPES) expect(controlOf({ sort, type }), `${sort} ${type}`).toBeDefined();
    expect(controlOf({ sort: "do" })).toBe("command");
    expect(controlOf({ sort: "do", takes: [] })).toBe("command");
    expect(controlOf({ sort: "do", takes: [{ name: "seconds", type: "integer" }] })).toBeUndefined();
  });

  it("make a slider of a number with a least and a most, and of no length of time", () => {
    expect(controlOf({ sort: "set", type: "integer", min: 0, max: 100, unit: "%" })).toBe("level");
    expect(controlOf({ sort: "set", type: "integer", min: 0, max: 270, unit: "deg" })).toBe("level");
    expect(controlOf({ sort: "set", type: "number", min: -10, max: 10, unit: "Cel" })).toBe("level");
    expect(controlOf({ sort: "set", type: "integer", min: 0, max: 10 })).toBe("level");
    expect(controlOf({ sort: "set", type: "integer", min: 60, max: 3600, unit: "s" })).toBe("figure");
    expect(controlOf({ sort: "set", type: "integer", min: 1, max: 24, unit: "h" })).toBe("figure");
    expect(controlOf({ sort: "set", type: "integer", min: 0 })).toBe("figure");
    expect(controlOf({ sort: "set", type: "number", unit: "K" })).toBe("figure");
  });

  it("take the first rule that fits, of whichever rules they are given", () => {
    const rules = [
      { kind: "figure", sort: "set", types: ["integer"] },
      { kind: "level", sort: "set", types: ["integer"], bounded: true },
    ] as const;
    expect(controlOf({ sort: "set", type: "integer", min: 0, max: 100 }, rules)).toBe("figure");
    expect(controlOf({ sort: "read", type: "integer" }, rules)).toBeUndefined();
  });
});

describe("the controls of what a home has", () => {
  it("are a switch, a slider, a figure and a row of colours for a bulb", () => {
    const [bulb] = things;
    if (bulb === undefined) throw new Error("no bulb");
    expect(kindOf(bulb, "set", "onOff")).toBe("toggle");
    expect(kindOf(bulb, "set", "level")).toBe("level");
    expect(kindOf(bulb, "set", "colorTemp")).toBe("level");
    expect(kindOf(bulb, "set", "color")).toBe("colour");
    // A bulb that does not say how white it can be has no ends for a slider.
    const plain = thingEntry({}, { ...BULB, has: [{ is: "colorTemp", part: "1" }] } as HomeThing);
    expect(kindOf(plain, "set", "colorTemp")).toBe("figure");
  });

  it("are a switch and two readings for a plug that measures", () => {
    const plug = things[1];
    if (plug === undefined) throw new Error("no plug");
    expect(kindOf(plug, "set", "onOff")).toBe("toggle");
    expect(kindOf(plug, "read", "power")).toBe("reading");
    expect(kindOf(plug, "read", "energy")).toBe("reading");
    expect(viewNamed(plug, "read", "power").remembered).toBe(true);
  });

  it("are a state and a reading for a door that also measures", () => {
    const door = things[2];
    if (door === undefined) throw new Error("no door");
    expect(kindOf(door, "read", "door")).toBe("state");
    expect(kindOf(door, "read", "temperature")).toBe("reading");
  });

  it("are there for a cluster that nobody wrote code for", () => {
    if (aroma === undefined) throw new Error("no entry");
    expect(kindOf(aroma, "set", "diffusing")).toBe("toggle");
    expect(kindOf(aroma, "set", "strength")).toBe("level");
    expect(kindOf(aroma, "set", "lasts")).toBe("figure");
    expect(kindOf(aroma, "set", "scent")).toBe("choice");
    expect(kindOf(aroma, "do", "puff")).toBe("command");
  });

  it("are what the vectors say of every sample manifest", () => {
    const { rules, manifests } = controlVectors({ CONTROL_RULES, controlOf, deviceEntries }, describedAs);
    expect(rules).toEqual(CONTROL_RULES);
    expect(manifests.map(({ name }) => name)).toEqual(Object.keys(SAMPLES));
    for (const { name, controls } of manifests) {
      const entry = boards.find(({ id }) => id === `device:${name}`);
      expect(controls.length, name).toBe(entry?.capabilities.length);
      // From the vector's own fields alone, as another implementation would.
      for (const { kind, takes, ...seen } of controls) {
        const told = takes === undefined ? undefined : Array.from({ length: takes }, () => ({ name: "value", type: "integer" as const }));
        expect(controlOf({ ...seen, ...(told === undefined ? {} : { takes: told }) }) ?? null, `${name} ${seen.name}`).toBe(kind);
      }
    }
  });
});

describe("a view", () => {
  it("is what a capability is shown from, as it is sent", () => {
    let views = 0;
    for (const entry of all)
      for (const view of viewsOf(entry)) {
        expect(ControlViewSchema.parse(view)).toEqual(view);
        views += 1;
      }
    expect(views).toBeGreaterThan(80);
    const [bulb] = things;
    if (bulb === undefined) throw new Error("no bulb");
    expect(viewNamed(bulb, "set", "level")).toEqual({
      ref: { entry: "matter:home/1", sort: "set", name: "level", part: "1" },
      kind: "level",
      type: "integer",
      unit: "%",
      min: 1,
      max: 100,
      step: 1,
    });
  });

  it("may say why whoever looks cannot set it, and which way", () => {
    const [bulb] = things;
    const view = viewNamed(bulb, "set", "onOff");
    const held = { ...view, cannot: { why: "admin", only: "off" } };
    expect(ControlViewSchema.parse(held)).toEqual(held);
    expect(ControlViewSchema.safeParse({ ...view, cannot: { why: "chat" } }).success).toBe(true);
    expect(ControlViewSchema.safeParse({ ...view, cannot: { why: "nobody" } }).success).toBe(false);
    expect(ControlViewSchema.safeParse({ ...view, cannot: { why: "admin", only: "up" } }).success).toBe(false);
  });

  it("calls what a board says of itself in Tavi's words", () => {
    const coach = boards.find(({ id }) => id === "device:coach");
    expect(controlTitle(WORDS.en, "en", viewNamed(coach, "read", "heap_free"))).toBe("Free memory");
    expect(controlTitle(WORDS.en, "en", viewNamed(coach, "read", "up_time"))).toBe("Running for");
    // Every title is of something that a board can say: a name that no element has would never be seen.
    const elements = new Set(
      Object.values(SAMPLES).flatMap((manifest) => describedAs(manifest).parts.flatMap(({ attributes }) => [...attributes.keys()])),
    );
    for (const element of Object.keys(TOLD_TITLES)) expect(elements, element).toContain(element);
  });

  it("is none of a tool that takes values", () => {
    const told = all.flatMap((entry) => entry.capabilities.filter((one) => one.takes !== undefined).map((one) => viewOf(entry, one)));
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((view) => view === undefined)).toBe(true);
  });
});

describe("what a page sets, and why it may not", () => {
  it("holds from a member what somebody is asked about, one way where only that way is", () => {
    expect(caredCannot({ name: "onOff" })).toBeUndefined();
    expect(caredCannot({ name: "onOff", care: "once" })).toEqual({ why: "admin" });
    expect(caredCannot({ name: "onOff", care: "each", careOff: "free" })).toEqual({ why: "admin", only: "on" });
    expect(caredCannot({ name: "onOff", care: "free", careOff: "once" })).toEqual({ why: "admin", only: "off" });
    // Anything but a switch goes one way.
    expect(caredCannot({ name: "level", care: "once" })).toEqual({ why: "admin" });
    expect(caredCannot({ name: "level", care: "free", careOff: "once" })).toBeUndefined();
  });

  const shown = (more: Partial<ShownDeviceSetting> = {}): ShownDeviceSetting => ({
    ...{ board: null, id: "strength", type: "integer", restarts: false, level: "preference", leastLevel: "preference" },
    ...{ pinned: false, waits: false, held: false },
    ...more,
  });
  it("says how a device's setting is as any control's is: what is in force, and what was chosen where that is something else", () => {
    const said = { value: 30, at: "2026-01-01T00:00:00.000Z", status: "applied" } as const;
    expect(settingNow(shown())).toEqual({});
    expect(settingNow(shown({ said }))).toEqual({ value: 30 });
    // What was chosen and is in force is not still to come.
    expect(settingNow(shown({ said, wanted: 30, waits: true }))).toEqual({ value: 30, waits: true });
    expect(settingNow(shown({ said, wanted: 60, waits: true }))).toEqual({ value: 30, wanted: 60, waits: true });
    expect(settingNow(shown({ wanted: 60 }))).toEqual({ wanted: 60 });
    const view = settingView("mist", shown({ unit: "s", min: 10, max: 3_600 }));
    const note = (setting: ShownDeviceSetting) => controlNote(canvasCoreEnglish, "en", view, settingNow(setting));
    expect(note(shown({ said, wanted: 60, waits: true }))).toBe("In force: 30 seconds. Chosen: 1 minute, once the device takes it.");
    expect(note(shown({ said, wanted: 60 }))).toBe("In force: 30 seconds. Chosen: 1 minute.");
    expect(note(shown({ said, wanted: 30 }))).toBeUndefined();
  });

  it("makes of a device's setting, as its own page has it, the control that the catalogue makes of it", () => {
    expect(settingView("mist", shown({ title: "Strength", min: 0, max: 10, default: 3 }))).toEqual({
      ref: { entry: "device:mist", sort: "set", name: "strength" },
      ...{ kind: "level", type: "integer", title: "Strength", min: 0, max: 10, default: 3 },
    });
    const scent = settingView("mist", shown({ id: "scent", type: "string", values: ["pine", "citrus"], board: "ear", restarts: true }));
    expect(scent).toMatchObject({ ref: { entry: "device:mist/ear" }, kind: "choice", type: "choice", restarts: true });
    expect(settingView("mist", shown({ unit: "s", min: 60, max: 3_600 })).kind).toBe("figure");
    expect(settingView("mist", shown({ type: "number" })).kind).toBe("figure");
    // Whatever the catalogue makes of a setting in a manifest, the page of its device makes the same of it.
    if (aroma === undefined) throw new Error("no entry");
    const sets = aroma.capabilities.filter(({ sort }) => sort === "set");
    expect(sets.length).toBeGreaterThan(0);
    for (const { name, type, min, max, step, unit, values } of sets) {
      const form = type === "choice" || type === "colour" || type === undefined ? "string" : type;
      const its = shown({ id: name, type: form, ...(values === undefined ? {} : { values: [...values] }) });
      const one = settingView("mist", {
        ...its,
        ...Object.fromEntries(Object.entries({ min, max, step, unit }).filter(([, is]) => is !== undefined)),
      });
      expect([name, one.kind]).toEqual([name, kindOf(aroma, "set", name)]);
    }
  });

  it("says of a setting why no page sets it: it is set at the device, or its firmware waits to be approved", () => {
    expect(settingView("mist", shown()).cannot).toBeUndefined();
    expect(settingView("mist", shown({ level: "safety" })).cannot).toEqual({ why: "device" });
    expect(settingView("mist", shown({ level: "private", held: true })).cannot).toEqual({ why: "device" });
    expect(settingView("mist", shown({ held: true })).cannot).toEqual({ why: "unapproved" });
  });

  it("names the request that sets a thing, one outlet, those that are one, and a device's setting", () => {
    const lights: CatalogueEntry = {
      ...{ id: "group:r1/light", is: "group", types: ["light"], room: "Kitchen", members: [BULB.id] },
      capabilities: [{ name: "onOff", sort: "set", type: "boolean" }],
    };
    const ceiling: CatalogueEntry = { ...lights, id: "group:r1/light/ceiling", name: "ceiling" };
    const entries = [...all, lights, ceiling];
    const set = (entry: string, name: string, part?: string) => ({
      entry,
      sort: "set" as const,
      name,
      ...(part === undefined ? {} : { part }),
    });
    expect(requestOf(entries, set(BULB.id, "onOff", "1"), true)).toEqual({
      command: "things",
      payload: { action: "set", id: BULB.id, part: "1", trait: "onOff", value: true },
    });
    expect(requestOf(entries, set(lights.id, "onOff"), false)?.payload).toEqual({
      ...{ action: "set", room: "Kitchen", kind: "light", trait: "onOff", value: false },
    });
    // By its kind too: something of another kind may be called the same there.
    expect(requestOf(entries, set(ceiling.id, "level"), 40)?.payload).toEqual({
      ...{ action: "set", thing: "ceiling", room: "Kitchen", kind: "light", trait: "level", value: 40 },
    });
    expect(requestOf(entries, set("group:r9/light", "onOff"), true)).toBeUndefined();
    expect(requestOf(entries, set("device:mist", "strength", "mist"), 7)).toEqual({
      command: "hardware",
      payload: { action: "set", id: "mist", setting: "strength", value: 7 },
    });
    expect(requestOf(entries, set("device:hall/ear", "volume"), 7)?.payload).toEqual({
      ...{ action: "set", id: "hall", board: "ear", setting: "volume", value: 7 },
    });
    // One that nobody has goes to its own request, which says what is wrong with it.
    expect(requestOf(entries, set("fake:home/9", "onOff"), true)?.command).toBe("things");
    expect([boardOfEntry("device:hall"), boardOfEntry("device:hall/ear"), boardOfEntry("fake:home/9")]).toEqual([
      { device: "hall", board: null },
      { device: "hall", board: "ear" },
      undefined,
    ]);
  });

  it("steps a slider by its own step, by one for a whole number, and finely for any other", () => {
    expect(sliderStep({ type: "number", min: -10, max: 10, step: 0.5 })).toBe(0.5);
    expect(sliderStep({ type: "integer", min: 0, max: 270 })).toBe(1);
    expect(sliderStep({ type: "number", min: 0, max: 1 })).toBe(0.01);
    expect(sliderStep({ type: "number", min: -10, max: 10 })).toBe(0.2);
    // One without ends is no slider: whatever is asked of it is a step that a slider can have.
    expect(sliderStep({ type: "number" })).toBe(1);
  });

  it("knows which of the colours that people name a colour is, each with a word in both languages", () => {
    expect(namedColour({ hue: 325, saturation: 65 })?.id).toBe("pink");
    expect(namedColour({ hue: 326, saturation: 65 })).toBeUndefined();
    expect(namedColour(true)).toBeUndefined();
    for (const { id } of CONTROL_COLOURS) {
      expect(CORE_CANVAS_EN[`control.colour.${id}`], id).toBeTypeOf("string");
      expect(CORE_CANVAS_BG[`control.colour.${id}`], id).toBeTypeOf("string");
    }
  });
});

describe("the words of a control", () => {
  const view = (fields: Partial<ControlView> & Pick<ControlView, "kind">, name = "value", entry = "device:shed"): ControlView => ({
    ref: { entry, sort: fields.kind === "reading" || fields.kind === "state" ? "read" : "set", name },
    ...fields,
  });

  it("say a value as a person reads it", () => {
    const en = (one: ControlView, value: unknown): string => valueWords(WORDS.en, "en", one, value);
    expect(en(view({ kind: "toggle", type: "boolean" }), true)).toBe("on");
    expect(en(view({ kind: "toggle", type: "boolean" }), false)).toBe("off");
    expect(en(view({ kind: "reading", type: "number", unit: "Cel" }), 21.4)).toBe("21.4\u00a0°C");
    expect(en(view({ kind: "level", type: "integer", unit: "%" }), 40)).toBe("40%");
    expect(en(view({ kind: "reading", type: "integer", unit: "s" }), 262_143)).toBe("3 days");
    expect(en(view({ kind: "figure", type: "integer", unit: "s" }), 600)).toBe("10 minutes");
    expect(en(view({ kind: "reading", type: "integer", unit: "By" }), 183_000)).toBe("179\u00a0kB");
    expect(en(view({ kind: "choice", type: "choice", values: ["pine", "citrus"] }), "pine")).toBe("pine");
    expect(en(view({ kind: "colour", type: "colour" }), { hue: 120, saturation: 80 })).toBe("hue 120°, 80%");
    // One of the colours that people name is said by its name.
    expect(en(view({ kind: "colour", type: "colour" }), { hue: 235, saturation: 100 })).toBe("Blue");
    expect(valueWords(WORDS.bg, "bg", view({ kind: "colour", type: "colour" }), { hue: 0, saturation: 100 })).toBe("Червено");
    // What a meter says to three places is said no finer than a person reads it.
    expect(en(view({ kind: "reading", type: "number", unit: "W" }), 2_000.4)).toBe("2,000\u00a0W");
    // A plug's meter is read to a watt's tenth, as an answer about it says it; a board's own reading in watts as it came.
    const [, meter] = things;
    expect(en(viewNamed(meter, "read", "power"), 12.34)).toBe("12.3\u00a0W");
    expect(en(view({ kind: "reading", type: "number", unit: "W" }, "power"), 12.34)).toBe("12.34\u00a0W");
    // A reading of a kind that the home keeps is said as the home's pages and an answer say it: a temperature to a tenth,
    // humidity whole. One whose kind nobody said, and what is set in the same unit, are as they are.
    expect(en(view({ kind: "reading", type: "number", unit: "Cel", of: "temperatureC" }), 23.456)).toBe("23.5\u00a0°C");
    expect(en(view({ kind: "reading", type: "number", unit: "Cel", of: "temperatureC" }), -0.04)).toBe("0\u00a0°C");
    expect(en(view({ kind: "reading", type: "number", unit: "%", of: "humidityPct" }), 44.6)).toBe("45%");
    expect(en(view({ kind: "reading", type: "number", unit: "Cel" }), 23.456)).toBe("23.46\u00a0°C");
    expect(en(view({ kind: "reading", type: "number", unit: "hPa", of: "pressureHpa" }), 1_013.25)).toBe("1,013\u00a0hPa");
    expect(en(view({ kind: "figure", type: "number", unit: "Cel", of: "temperatureC" }), 0.25)).toBe("0.25\u00a0°C");
    expect(en(view({ kind: "reading", type: "number", unit: "Cel" }), undefined)).toBe("not known");
    expect(en(view({ kind: "reading", type: "number" }), Number.NaN)).toBe("not known");
  });

  it("say how warm a white light is in a word, with its figure", () => {
    const white = view({ kind: "level", type: "integer", unit: "K", min: 2_200, max: 6_500 });
    expect(valueWords(WORDS.en, "en", white, 3_330)).toBe("Warm · 3,330\u00a0K");
    expect(valueWords(WORDS.en, "en", white, 4_000)).toBe("Neutral · 4,000\u00a0K");
    expect(valueWords(WORDS.bg, "bg", white, 6_500)).toBe("Студено · 6500\u00a0K");
    expect([whiteTone(3_499), whiteTone(3_500), whiteTone(4_999), whiteTone(5_000)]).toEqual(["warm", "neutral", "neutral", "cool"]);
    // A reading in kelvin is a figure: only what is set between a least and a most is a white's tone.
    expect(valueWords(WORDS.en, "en", view({ kind: "reading", type: "number", unit: "K" }), 300)).toBe("300\u00a0K");
  });

  it("say a yes or no by what is watched, and plainly of anything else", () => {
    const en = (of: string | undefined, value: boolean): string =>
      valueWords(WORDS.en, "en", view({ kind: "state", type: "boolean", ...(of === undefined ? {} : { of }) }), value);
    expect([en("door", true), en("door", false)]).toEqual(["open", "closed"]);
    expect([en("window", true), en("window", false)]).toEqual(["open", "closed"]);
    expect([en("water", true), en("water", false)]).toEqual(["wet", "dry"]);
    expect([en("presence", true), en("presence", false)]).toEqual(["somebody is there", "nobody is there"]);
    expect([en("of:lid", true), en(undefined, false)]).toEqual(["yes", "no"]);
    expect(valueWords(WORDS.bg, "bg", view({ kind: "state", type: "boolean", of: "door" }), true)).toBe("отворена");
  });

  it("call a control as a person did, then in Tavi's words, then as its maker did, then by its name", () => {
    const en = (one: ControlView): string => controlTitle(WORDS.en, "en", one);
    expect(en(view({ kind: "state", of: "door", called: "Back door" }))).toBe("Back door");
    expect(en(view({ kind: "level" }, "level", "matter:home/1"))).toBe("Brightness");
    // A board's own reading of that name is not a lamp's brightness.
    expect(en(view({ kind: "level", title: "Water level" }, "level"))).toBe("Water level");
    expect(en(view({ kind: "state", of: "water" }))).toBe("Leak sensor");
    expect(en(view({ kind: "reading", of: "temperatureC", title: "Probe" }))).toBe("Temperature");
    expect(en(view({ kind: "reading", of: "soilMoisture" }))).toBe("Soil moisture");
    expect(en(view({ kind: "reading" }, "heap_free"))).toBe("Heap free");
    expect(controlTitle(WORDS.bg, "bg", view({ kind: "level" }, "level", "matter:home/1"))).toBe("Яркост");
  });

  it("are the owner's for whoever looks: what an entry and each control is called, why one is held, and what stands in its head", () => {
    const [bulb, plug] = things;
    if (bulb === undefined || plug === undefined) throw new Error("no bulb or no plug");
    const held = {
      ...bulb,
      views: viewsOf(bulb).map((one) => (one.ref.name === "level" ? { ...one, cannot: { why: "admin" as const } } : one)),
    };
    const worded = wordedEntry(WORDS.en, "en", held);
    expect(worded.label).toBe("Floor lamp");
    expect(worded.views.map(({ label, head }) => [label, head])).toEqual([
      ["Switch", "switch"],
      ["Brightness", "amount"],
      ["White tone", undefined],
      ["Colour", undefined],
    ]);
    expect(worded.views[1]?.cannot).toEqual({ why: "admin", says: "Only an admin changes it." });
    // A colour offers the ones that people name, each by its word.
    expect(worded.views[3]?.colours?.slice(0, 2)).toEqual([
      { id: "red", label: "Red", hue: 0, saturation: 100 },
      { id: "orange", label: "Orange", hue: 30, saturation: 100 },
    ]);
    expect(worded.views.slice(0, 3).every(({ colours }) => colours === undefined)).toBe(true);
    const bulgarian = wordedEntry(WORDS.bg, "bg", held);
    expect(bulgarian.views.map(({ label }) => label)).toEqual(["Ключ", "Яркост", "Тон на бялото", "Цвят"]);
    expect(bulgarian.views[3]?.colours?.[0]?.label).toBe("Червено");
    // A strip's outlets are each a row: none of them is the strip's own switch, also where one alone is looked at.
    const [outlet] = viewsOf(plug);
    if (outlet === undefined) throw new Error("no switch");
    const outlets = ["1", "2"].map((part) => ({ ...outlet, ref: { ...outlet.ref, part } }));
    const whole = {
      ...plug,
      capabilities: outlets.map(({ ref }) => ({ ...plug.capabilities[0], sort: ref.sort, name: ref.name, part: ref.part })),
    } as typeof plug;
    const strip = wordedEntry(WORDS.en, "en", { ...whole, views: outlets });
    expect(strip.views.map(({ head }) => head)).toEqual([undefined, undefined]);
    const one = { ...whole, capabilities: whole.capabilities.slice(0, 1), views: outlets.slice(0, 1) };
    expect(wordedEntry(WORDS.en, "en", one, whole).views.map(({ head }) => head)).toEqual([undefined]);
    // A plug with one switch has it in its head, and all of a room's lights are switched and dimmed as one.
    expect(wordedEntry(WORDS.en, "en", { ...plug, views: [...viewsOf(plug)] }).views[0]?.head).toBe("switch");
    const room = wordedEntry(WORDS.en, "en", {
      ...bulb,
      id: "group:kitchen:light",
      is: "group",
      name: undefined,
      room: "Kitchen",
      views: [...viewsOf(bulb)],
    });
    expect([room.label, ...room.views.slice(0, 2).map(({ head }) => head)]).toEqual(["All lights, Kitchen", "switch", "amount"]);
    // A board's own switch of that name is a row like its other settings.
    const board = view({ kind: "toggle", type: "boolean" }, "onOff");
    expect(wordedEntry(WORDS.en, "en", { ...bulb, id: board.ref.entry, is: "device", views: [board] }).views[0]?.head).toBeUndefined();
    // What it sends is what the schema of a look takes, with the language and the zone that it is written in.
    expect(CatalogueSchema.safeParse({ entries: [worded, strip], written: { locale: "en", zone: "Europe/Sofia" } }).success).toBe(true);
    expect(CatalogueSchema.safeParse({ entries: [], written: { locale: "xx", zone: "UTC" } }).success).toBe(false);
  });

  it("say in one line what else there is to know of how it is now", () => {
    const note = (one: ControlView | undefined, now: Parameters<typeof controlNote>[3]): string | undefined =>
      controlNote(WORDS.en, "en", one, now);
    const level = view({ kind: "level", type: "integer", unit: "%", min: 1, max: 100 });
    const door = view({ kind: "state", type: "boolean", of: "door" });
    const reading = view({ kind: "reading", type: "number", unit: "Cel" });
    expect(note(level, { value: 40 })).toBeUndefined();
    // What was chosen and is not in force: still to come while the device has not answered, and no more once it has.
    expect(note(level, { value: 40, wanted: 70, waits: true })).toBe("In force: 40%. Chosen: 70%, once the device takes it.");
    expect(note(level, { wanted: 70, waits: true })).toBe("The device has not said yet what is in force. Chosen: 70%, once it takes it.");
    expect(note(level, { value: 40, wanted: 70 })).toBe("In force: 40%. Chosen: 70%.");
    expect(note(level, { wanted: 70 })).toBe("The device has not said yet what is in force. Chosen: 70%.");
    expect(note(level, { value: 70, wanted: 70 })).toBeUndefined();
    // Two colours of one hue and strength are one, though each is an object of its own.
    const colour = view({ kind: "colour", type: "colour" }, "color", "matter:home/1");
    expect(note(colour, { value: { hue: 0, saturation: 100 }, wanted: { hue: 0, saturation: 100 }, waits: true })).toBeUndefined();
    expect(note(colour, { value: { hue: 0, saturation: 100 }, wanted: { hue: 235, saturation: 100 }, waits: true })).toBe(
      "In force: Red. Chosen: Blue, once the device takes it.",
    );
    // A lamp in a colour still says the white that it had: that it is not in use is said of a white tone, and of nothing else.
    const tone = view({ kind: "level", type: "integer", unit: "K", min: 2_000, max: 6_500 }, "colorTemp", "matter:home/1");
    expect(note(tone, { value: 3_330, idle: true })).toBe("Not in use while a colour is on");
    expect(note(tone, { value: 3_330 })).toBeUndefined();
    expect(note(level, { value: 40, idle: true })).toBeUndefined();
    expect(controlNote(WORDS.bg, "bg", tone, { value: 3_330, idle: true })).toBe("Не се използва, докато свети в цвят");
    expect(saidNow(WORDS.en, "en", tone, { value: 3_330, idle: true })).toMatchObject({
      idle: true,
      note: "Not in use while a colour is on",
    });
    expect([
      isColoured({ hue: 235, saturation: 100 }),
      isColoured({ hue: 235, saturation: 0 }),
      isColoured(undefined),
      isColoured(40),
    ]).toEqual([true, false, false, false]);
    expect(note(reading, { value: 12.5, stale: true, ageMs: 10_800_000 })).toBe("3 hours ago");
    expect(note(reading, { value: 12.5, stale: true })).toBeUndefined();
    expect(note(reading, { value: 12.5, ageMs: 60_000 })).toBeUndefined();
    expect(note(door, { value: true, sinceMs: 1_500_000 })).toBe("for 25 minutes");
    // A figure is not so since some moment, and a state that nobody has said is not so for any time.
    expect(note(reading, { value: 3, sinceMs: 1_500_000 })).toBeUndefined();
    expect(note(door, { sinceMs: 1_500_000 })).toBeUndefined();
    // Why it is not told comes before all else, and is said of what is in the home no more, which has no view.
    expect(note(door, { untold: "admin", sinceMs: 5 })).toBe("Only an admin is told how it is.");
    expect(note(undefined, { untold: "gone" })).toBe("It is not in the home any more.");
    // A thing that is there and has no such control is not said to have gone; a card shows neither.
    expect(note(undefined, { untold: "nothing" })).toBe("It has nothing that is called so.");
    expect([undefined, {}, { untold: "admin" }, { untold: "gone" }, { untold: "nothing" }].map((now) => hasNoSuch(now as never))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(controlNote(WORDS.bg, "bg", level, { value: 40, wanted: 70, waits: true })).toBe(
      "В сила: 40%. Избрано: 70%, щом устройството го приеме.",
    );
    expect(controlNote(WORDS.bg, "bg", level, { value: 40, wanted: 70 })).toBe("В сила: 40%. Избрано: 70%.");
  });

  it("say what a press did and when, on the home's clock of 24 hours", () => {
    const at = Date.UTC(2026, 5, 2, 21, 14);
    expect(clockWords("UTC", at)).toBe("21:14");
    expect(clockWords("Europe/Sofia", at)).toBe("00:14");
    // A zone that nobody knows is no reason to say no time: the clock of whoever reads has it.
    expect(clockWords("Nowhere/At_all", at)).toMatch(/^\d{2}:\d{2}$/);
    expect(clockWords(undefined, at)).toMatch(/^\d{2}:\d{2}$/);
    const toggle = view({ kind: "toggle", type: "boolean" });
    expect(didWords(WORDS.en, "en", "UTC", toggle, false, at)).toBe("Switched off here, 21:14");
    expect(didWords(WORDS.en, "en", "UTC", toggle, true, at)).toBe("Switched on here, 21:14");
    expect(didWords(WORDS.bg, "bg", "Europe/Sofia", toggle, true, at)).toBe("Включено оттук, 00:14");
    const level = view({ kind: "level", type: "integer", unit: "%", min: 1, max: 100 });
    expect(didWords(WORDS.en, "en", "UTC", level, 40, at)).toBe("Set to 40% here, 21:14");
    const colour = view({ kind: "colour", type: "colour" });
    expect(didWords(WORDS.en, "en", "UTC", colour, { hue: 235, saturation: 100 }, at)).toBe("Set to blue here, 21:14");
    expect(headWords("en", "on")).toBe("On");
    expect(headWords("bg", "включено")).toBe("Включено");
    expect(headWords("en", "")).toBe("");
  });

  it("know what a press set it to for as long as it is so, as a device rounds it", () => {
    const level = view({ kind: "level", type: "integer", unit: "%", min: 1, max: 100 });
    expect(isAsSet(level, 40, 40)).toBe(true);
    // A lamp says what it rounded to.
    expect(isAsSet(level, 40, 41)).toBe(true);
    expect(isAsSet(level, 40, 45)).toBe(false);
    expect(isAsSet(level, 40, undefined)).toBe(false);
    // One with no ends is the same only where it is the same.
    expect(isAsSet(undefined, 40, 41)).toBe(false);
    expect(isAsSet(undefined, true, true)).toBe(true);
    expect(isAsSet(undefined, true, false)).toBe(false);
    expect(isAsSet(undefined, "low", "low")).toBe(true);
    // A colour as its lamp rounded it is the one that was set, also where the circle of hues closes.
    expect(isAsSet(undefined, { hue: 235, saturation: 100 }, { hue: 236, saturation: 99 })).toBe(true);
    expect(isAsSet(undefined, { hue: 358, saturation: 100 }, { hue: 1, saturation: 100 })).toBe(true);
    expect(isAsSet(undefined, { hue: 235, saturation: 100 }, { hue: 235, saturation: 80 })).toBe(false);
    expect(isAsSet(undefined, { hue: 235, saturation: 100 }, { hue: 0, saturation: 100 })).toBe(false);
  });

  it("say how one is now in the owner's words: its value, the line under it, and why its entry does not answer", () => {
    const now = (one: ControlView | undefined, told: Parameters<typeof saidNow>[3]) => saidNow(WORDS.en, "en", one, told);
    const toggle = view({ kind: "toggle", type: "boolean" });
    expect(now(toggle, { value: true, state: "there" })).toEqual({ value: true, state: "there", said: "on" });
    expect(now(toggle, { value: false, state: "away", stale: true })).toEqual({
      value: false,
      state: "away",
      stale: true,
      said: "off",
      // In the few words that stand in the head of its card.
      reach: "Cannot be reached",
    });
    expect(now(toggle, { value: false, state: "unknown" }).reach).toBe("Not heard of yet");
    expect(saidNow(WORDS.bg, "bg", toggle, { value: false, state: "down" }).reach).toBe("Няма връзка");
    // Nobody has said it: that is said, and a slider has nowhere to stand.
    expect(now(view({ kind: "level", type: "integer", min: 0, max: 10 }), {})).toEqual({ said: "not known" });
    // What is not told has no value in words, and what a device does has none to say.
    expect(now(view({ kind: "state", type: "boolean", of: "presence" }), { untold: "nobody" })).toEqual({
      untold: "nobody",
      note: "It is shown on no page.",
    });
    expect(now(view({ kind: "command" }), {})).toEqual({});
    expect(now(undefined, { untold: "gone" })).toEqual({ untold: "gone", note: "It is not in the home any more." });
    // Words that it came with are of how it was: none of them outlives what is said now.
    const level = view({ kind: "level", type: "integer", unit: "%", min: 1, max: 100 });
    const waited = now(level, { value: 40, wanted: 70, waits: true, state: "down" });
    expect(waited).toMatchObject({
      said: "40%",
      note: "In force: 40%. Chosen: 70%, once the device takes it.",
      reach: "Cannot be reached",
    });
    expect(now(level, { ...waited, value: 70, wanted: 70, waits: undefined, state: "there" })).toEqual({
      value: 70,
      wanted: 70,
      waits: undefined,
      state: "there",
      said: "70%",
    });
    for (const one of [now(toggle, { value: true, state: "down" }), now(undefined, { untold: "gone" })])
      expect(ControlNowSchema.safeParse(one).success).toBe(true);
    // A card's head says in these words that its thing is out, of each way that one is: of one that is there, nothing.
    const reach = (state: "there" | "away" | "down" | "gone" | "unknown") => now(toggle, { value: true, state }).reach;
    expect((["there", "away", "down", "gone", "unknown"] as const).map(reach)).toEqual([
      undefined,
      "Cannot be reached",
      "Cannot be reached",
      "Taken out",
      "Not heard of yet",
    ]);
  });

  it("name what how much a thing is on is switched by: the one switch of the same part", () => {
    const [bulb] = things;
    if (bulb === undefined) throw new Error("no bulb");
    const named = (name: string, from = bulb.capabilities): Capability => {
      const one = from.find((capability) => capability.name === name);
      if (one === undefined) throw new Error(`no ${name}`);
      return one;
    };
    const lead = (entry: CatalogueEntry, amount: Capability) => {
      const one = switchOfAmount(entry, amount);
      return one === undefined ? undefined : `${one.name} ${one.part ?? ""}`.trim();
    };
    expect(lead(bulb, named("level"))).toBe(`onOff ${named("onOff").part ?? ""}`.trim());
    // Nothing but how much it is on has one, and that has none where the thing has no switch.
    expect(lead(bulb, named("onOff"))).toBeUndefined();
    expect(lead({ ...bulb, capabilities: bulb.capabilities.filter(({ name }) => name !== "onOff") }, named("level"))).toBeUndefined();
    // Of a dimmer of two channels each amount has its own channel's switch, and none where two switch one part.
    const channels = ["1", "2"].flatMap((part) => [named("onOff"), named("level")].map((one) => ({ ...one, part })));
    const dimmer = { ...bulb, capabilities: channels };
    expect(channels.filter(({ name }) => name === "level").map((amount) => lead(dimmer, amount))).toEqual(["onOff 1", "onOff 2"]);
    const twice = { ...bulb, capabilities: [...channels, { ...named("onOff"), part: "1" }] };
    expect(lead(twice, named("level", channels))).toBeUndefined();
    // A board's setting of that name is no thing's brightness.
    expect(lead({ ...dimmer, id: view({ kind: "toggle", type: "boolean" }, "onOff").ref.entry }, named("level", channels))).toBeUndefined();
  });

  it("say the controls of one entry in a line", () => {
    const [bulb, , door] = things;
    const en = (name: string | undefined, shown: Parameters<typeof controlWords>[3], values = true): string =>
      controlWords(WORDS.en, "en", name, shown, { values });
    const lamp = [
      { view: viewNamed(bulb, "set", "onOff"), value: true },
      { view: viewNamed(bulb, "set", "level"), value: 40 },
    ];
    expect(en("Floor lamp", lamp)).toBe("Floor lamp: on, 40%");
    // A white's tone and a colour's name stand in a line as its other words do: small, and with no dot, which parts two things.
    const tone = { view: viewNamed(bulb, "set", "colorTemp"), value: 3_330 };
    const colour = { view: viewNamed(bulb, "set", "color"), value: { hue: 0, saturation: 100 } };
    expect(en("Floor lamp", [...lamp, tone, colour])).toBe("Floor lamp: on, 40%, warm 3,330\u00a0K, red");
    expect(controlWords(WORDS.bg, "bg", "Лампа", [tone, colour])).toBe("Лампа: топло 3330\u00a0K, червено");
    expect(en("Floor lamp", lamp, false)).toBe("Floor lamp: switch, brightness");
    expect(controlWords(WORDS.bg, "bg", "Лампа", lamp)).toBe("Лампа: включено, 40%");
    const air = [
      { view: view({ kind: "reading", type: "number", of: "temperatureC", unit: "Cel" }, "temperature"), value: 21.4 },
      { view: view({ kind: "reading", type: "number", of: "humidityPct", unit: "%" }, "humidity"), value: 45 },
    ];
    expect(en("Air sensor", air)).toBe("Air sensor: temperature 21.4\u00a0°C, humidity 45%");
    expect(en("Back door", [{ view: viewNamed(door, "read", "door"), value: true }])).toBe("Back door: open");
    // What a person named is said by that name, and not by its board's.
    const placed = { view: view({ kind: "state", type: "boolean", of: "door", called: "Back door" }, "contact"), value: false };
    expect(en("Hall sensor", [placed])).toBe("Back door: closed");
    expect(en("Hall sensor", [air[0] ?? placed, placed])).toBe("Hall sensor: temperature 21.4\u00a0°C · Back door: closed");
    expect(en("Hall sensor", [placed], false)).toBe("Back door");
    // One that does not answer says so, once for what is its own and for each thing that a person named of it.
    const reach = (shown: Parameters<typeof controlWords>[3], values = true): string =>
      controlWords(WORDS.en, "en", "Hall sensor", shown, { values, reach: "Cannot be reached" });
    expect(controlWords(WORDS.en, "en", "Floor lamp", lamp, { reach: "Cannot be reached" })).toBe("Floor lamp: cannot be reached");
    expect(reach([air[0] ?? placed, air[1] ?? placed, placed])).toBe("Hall sensor: cannot be reached · Back door: cannot be reached");
    expect(reach([placed])).toBe("Back door: cannot be reached");
    expect(reach([air[0] ?? placed, placed], false)).toBe("Hall sensor: temperature · Back door");
    expect(en(undefined, lamp)).toBe("on, 40%");
    // A title that is no plain word stays as it is written.
    const co2 = { view: view({ kind: "reading", type: "number", of: "co2Ppm", unit: "[ppm]" }, "co2"), value: 612 };
    const signal = { view: view({ kind: "reading", type: "integer", title: "Wi-Fi signal", unit: "dBm" }, "rssi"), value: -61 };
    expect(en("Air sensor", [air[0] ?? co2, co2, signal])).toBe(
      "Air sensor: temperature 21.4\u00a0°C, CO₂ 612\u00a0ppm, Wi-Fi signal -61\u00a0dBm",
    );
    expect(en("Air sensor", [co2, signal], false)).toBe("Air sensor: CO₂, Wi-Fi signal");
    // A board's yes or no, and a setting of it, say nothing without what they are of.
    const muted = { view: view({ kind: "state", type: "boolean", title: "Microphone muted" }, "muted"), value: true };
    const shows = { view: view({ kind: "toggle", type: "boolean", title: "Shows answers on the screen" }, "shows_answers"), value: true };
    const bright = { view: view({ kind: "level", type: "integer", title: "Brightness", unit: "%" }, "brightness"), value: 40 };
    expect(en("Kitchen speaker", [muted])).toBe("Kitchen speaker: microphone muted yes");
    expect(en("Desk", [shows, bright])).toBe("Desk: shows answers on the screen on, brightness 40%");
    // What is only told to do has no value: it is named.
    const measure = {
      view: { ref: { entry: "device:shed", sort: "do", name: "measure_now" }, kind: "command", title: "Measure now" } as ControlView,
    };
    expect(en("Shed", [air[0] ?? co2, measure])).toBe("Shed: temperature 21.4\u00a0°C, measure now");
  });

  it("have words for every control of every sample, in every language", () => {
    const SAMPLE_VALUES: Readonly<Record<string, unknown>> = {
      boolean: true,
      integer: 3,
      number: 2.5,
      colour: { hue: 10, saturation: 20 },
    };
    for (const locale of SUPPORTED_LOCALES)
      for (const entry of all)
        for (const one of viewsOf(entry)) {
          const value = one.type === "choice" ? one.values?.[0] : one.type === undefined ? undefined : SAMPLE_VALUES[one.type];
          const title = controlTitle(WORDS[locale], locale, one);
          const said = valueWords(WORDS[locale], locale, one, value);
          expect(title.trim(), `${entry.id} ${one.ref.name}`).not.toBe("");
          // A key that has no words comes back as itself.
          for (const words of [title, said]) expect(words, `${entry.id} ${one.ref.name}`).not.toMatch(/^control\./u);
          if (one.kind !== "command") expect(said, `${entry.id} ${one.ref.name}`).not.toBe(WORDS[locale]("control.unknown"));
        }
  });
});

describe("figures that are no plain number", () => {
  it("say memory in what it is read in", () => {
    expect(figureWords("en", 512, "By")).toBe("512\u00a0B");
    expect(figureWords("en", 0, "By")).toBe("0\u00a0B");
    expect(figureWords("en", 4_294_967_295, "By")).toBe("4\u00a0GB");
    expect(figureWords("en", 2_621_440, "By")).toBe("2.5\u00a0MB");
    expect(figureWords("en", 1_023, "By")).toBe("1,023\u00a0B");
    expect(figureWords("en", 1_048_575, "By")).toBe("1,024\u00a0kB");
  });

  it("say about how long something has run", () => {
    expect(aboutHowLong("en", 59, "s")).toBe("59 seconds");
    expect(aboutHowLong("en", 5_400, "s")).toBe("1 hour");
    expect(aboutHowLong("en", 90, "min")).toBe("1 hour");
    expect(aboutHowLong("en", 0, "s")).toBe("0 seconds");
    // What is under a minute, and what is less than nothing, as it is.
    expect(aboutHowLong("en", 0.4, "s")).toBe("0.4 seconds");
    expect(aboutHowLong("en", -3, "s")).toBe("-3 seconds");
    expect(aboutHowLong("bg", 172_800, "s")).toBe("2 дни");
    expect(aboutHowLong("en", 5, "Cel")).toBeUndefined();
  });
});
