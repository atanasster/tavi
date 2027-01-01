import { describe, expect, it } from "vitest";

import {
  catalogueOf,
  refOfThing,
  showing,
  TOOL_SHOWS_KEY,
  TOOL_SHOWS_MAX,
  ToolShowsSchema,
  withDays,
  type CapabilityRef,
  type Home,
  type HomeThing,
} from "../src/index.js";
import { COACH } from "./fixtures/sample-manifests.mjs";
import { describedAs } from "./described.js";

/** What a tool's result says of the home for a page to show beside the answer, and how a thing of the home becomes a reference. */

const ROOMS: Home["rooms"] = [
  { id: "r1", name: "Kitchen" },
  { id: "r2", name: "Garden" },
];
const coach = { id: "shed", name: "Shed", room: "Kitchen", boards: [{ board: null, description: describedAs(COACH) }] };
const lamp: HomeThing = { id: "matter:home/1", kind: "light", room: "Kitchen", has: [{ is: "onOff" }, { is: "level" }] };
const strip: HomeThing = {
  ...{ id: "matter:home/2", kind: "plug", room: "Kitchen", remember: "month" },
  has: [
    { part: "a", is: "onOff" },
    { part: "b", is: "onOff" },
    { part: "m", is: "power" },
  ],
};
const placed: HomeThing = { id: "device:shed/temperature", kind: "sensor", room: "Garden", has: [{ is: "temperature" }] };
/** Another firmware measured something else under that name: it is the home's own, and no reading of the board. */
const stale: HomeThing = { id: "device:shed/humidity", kind: "sensor", room: "Garden", has: [{ is: "co2" }] };
const entries = catalogueOf({
  home: { rooms: ROOMS, things: [lamp, strip, placed, stale], history: { kinds: ["temperature"] } },
  devices: [coach],
});
const ref = (entry: string, sort: CapabilityRef["sort"], name: string, part?: string): CapabilityRef => ({
  ...{ entry, sort, name },
  ...(part === undefined ? {} : { part }),
});

describe("the reference of what a thing of the home has", () => {
  it("is a capability of its own entry, by its part where it has several", () => {
    expect(refOfThing(entries, lamp, "level")).toEqual(ref(lamp.id, "set", "level"));
    expect(refOfThing(entries, strip, "onOff", "b")).toEqual(ref(strip.id, "set", "onOff", "b"));
    expect(refOfThing(entries, strip, "power")).toEqual(ref(strip.id, "read", "power", "m"));
    expect(refOfThing(entries, lamp, "color")).toBeUndefined();
  });

  it("is the board's, of what a board measures that the home placed", () => {
    expect(refOfThing(entries, placed, "temperature")).toEqual(ref("device:shed", "read", "temperature", "air"));
    // What is the home's own under a board's name keeps its own entry.
    expect(refOfThing(entries, stale, "co2")).toEqual(ref(stale.id, "read", "co2"));
  });

  it("is nothing for whoever does not have the entry, and never another thing's", () => {
    const without = entries.filter(({ id }) => id !== stale.id && id !== lamp.id);
    expect(refOfThing(without, lamp, "onOff")).toBeUndefined();
    // Not the board's humidity, which is another reading than the carbon dioxide that the home has under its name.
    expect(refOfThing(without, stale, "co2")).toBeUndefined();
    expect(refOfThing([], placed, "temperature")).toBeUndefined();
  });
});

describe("what a result says it was about", () => {
  const on = { ref: ref(lamp.id, "set", "onOff") };
  const warm = { ref: ref("device:shed", "read", "temperature", "air") };

  it("is each capability once, in the order it was told, and nothing where it was about none", () => {
    expect(showing([])).toEqual({});
    expect(showing([on, warm, on])).toEqual({ [TOOL_SHOWS_KEY]: [on, warm] });
    // Told of twice, it keeps the mark that its day is drawn.
    expect(showing([warm, { ...warm, day: true }, warm])).toEqual({ [TOOL_SHOWS_KEY]: [{ ...warm, day: true }] });
  });

  it("is the first so many, which its own schema takes", () => {
    const many = Array.from({ length: TOOL_SHOWS_MAX + 6 }, (_, n) => ({ ref: ref(`matter:home/${String(n)}`, "set", "onOff") }));
    const kept = showing(many)[TOOL_SHOWS_KEY] ?? [];
    expect(kept).toEqual(many.slice(0, TOOL_SHOWS_MAX));
    expect(ToolShowsSchema.safeParse(kept).success).toBe(true);
    expect(ToolShowsSchema.safeParse(many).success).toBe(false);
  });

  it("has its day drawn only where that is kept", () => {
    const drawn = { ref: ref(strip.id, "read", "power", "m") };
    expect(withDays(entries, [on, warm, drawn, { ref: ref("device:shed", "read", "humidity", "air") }])).toEqual([
      on,
      { ...warm, day: true },
      { ...drawn, day: true },
      { ref: ref("device:shed", "read", "humidity", "air") },
    ]);
  });
});
