import { describe, expect, it } from "vitest";

import {
  catalogueOf,
  CONTROLS_SHOWN_MAX,
  controlsItemOf,
  entryTitle,
  pageShownIn,
  pageShows,
  refOfThing,
  showing,
  shownIn,
  shownWords,
  TranscriptTurnSchema,
  viewsOf,
  TOOL_SHOWS_KEY,
  TOOL_SHOWS_MAX,
  ToolShowsSchema,
  withDays,
  type CapabilityRef,
  type Home,
  type HomeThing,
  type TranscriptItem,
  type TranscriptPage,
} from "../src/index.js";
import { canvasCoreEnglish } from "../src/locales/core-canvas.js";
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

  it("has no day of what a plug used, which is a count and no course", () => {
    const meter: HomeThing = {
      id: "matter:home/3",
      kind: "plug",
      room: "Kitchen",
      remember: "month",
      has: [{ is: "power" }, { is: "energy" }],
    };
    const metered = catalogueOf({ home: { rooms: ROOMS, things: [meter] }, devices: [] });
    const used = { ref: ref(meter.id, "read", "energy") };
    const draws = { ref: ref(meter.id, "read", "power") };
    expect(withDays(metered, [used, draws])).toEqual([used, { ...draws, day: true }]);
  });
});

describe("what a chat keeps of what a turn showed", () => {
  const on = { ref: ref(lamp.id, "set", "onOff") };
  const dim = { ref: ref(lamp.id, "set", "level") };
  const warm = { ref: ref("device:shed", "read", "temperature", "air"), day: true as const };
  const turnOf = (items: readonly TranscriptItem[]) => ({
    admissionKind: "reply" as const,
    items: [...items],
    outcome: { status: "completed" as const },
  });
  const pageOf = (...turns: readonly (readonly TranscriptItem[])[]): Pick<TranscriptPage, "entries"> => ({
    entries: turns.map((items, at) => ({
      ...{ taskId: "t1", admissionId: `a${String(at)}`, seq: at + 1, createdAt: "2026-10-01T00:00:00.000Z" },
      turn: turnOf(items),
    })),
  });

  it("is one item of each capability once, the first so many and that there were more, and none where nothing was shown", () => {
    expect(controlsItemOf([])).toBeUndefined();
    expect(controlsItemOf([on, warm, on])).toEqual({ kind: "controls", shows: [on, warm] });
    const many = Array.from({ length: CONTROLS_SHOWN_MAX + 1 }, (_, n) => ({ ref: ref(`matter:home/${String(n)}`, "set", "onOff") }));
    const item = controlsItemOf([...many, many[0] ?? on]);
    expect(item).toEqual({ kind: "controls", shows: many.slice(0, CONTROLS_SHOWN_MAX), more: true });
    const turn = turnOf([{ kind: "text", text: "All off." }, ...(item === undefined ? [] : [item])]);
    expect(TranscriptTurnSchema.safeParse(turn).success).toBe(true);
    // So many things, and not so many of their controls: a room of lamps that were dimmed is each by its switch and how
    // bright it is, and all of them are there.
    const lamps = Array.from({ length: CONTROLS_SHOWN_MAX }, (_, n) => `matter:home/${String(n)}`);
    const dimmed = lamps.flatMap((id) => [{ ref: ref(id, "set", "onOff") }, { ref: ref(id, "set", "level") }]);
    expect(controlsItemOf(dimmed)).toEqual({ kind: "controls", shows: dimmed });
    // One more is left out whole: how bright the last one kept is does not go without its switch, nor the other way.
    const ninth = [{ ref: ref("matter:home/9", "set", "onOff") }, { ref: ref("matter:home/9", "set", "level") }];
    const cut = controlsItemOf([...dimmed.slice(0, -1), ...ninth, ...dimmed.slice(-1)]);
    expect(cut).toEqual({ kind: "controls", shows: dimmed, more: true });
    expect(TranscriptTurnSchema.safeParse(turnOf(cut === undefined ? [] : [cut])).success).toBe(true);
    expect(TranscriptTurnSchema.safeParse(turnOf([{ kind: "controls", shows: [...dimmed, ...ninth] }])).success).toBe(false);
    // Never an item that shows nothing, nor one of more than a page shows at once.
    expect(TranscriptTurnSchema.safeParse(turnOf([{ kind: "controls", shows: [] }])).success).toBe(false);
    expect(TranscriptTurnSchema.safeParse(turnOf([{ kind: "controls", shows: many }])).success).toBe(false);
  });

  it("is sent to a reader as what they have of it: nothing of an entry that is not theirs, and no item left empty", () => {
    const theirs = entries.filter(({ id }) => id !== "device:shed");
    expect(shownIn(theirs, [on, warm, dim])).toEqual([on, dim]);
    const page = pageOf(
      [
        { kind: "text", text: "It is 21 degrees." },
        { kind: "controls", shows: [warm] },
      ],
      [
        { kind: "text", text: "On." },
        { kind: "controls", shows: [on, warm], more: true },
      ],
      [{ kind: "text", text: "Hello." }],
    );
    expect(pageShows(page)).toBe(true);
    expect(pageShownIn(page, entries)).toEqual(page);
    const sent = pageShownIn(page, theirs);
    expect(sent.entries.map(({ turn }) => turn.items)).toEqual([
      [{ kind: "text", text: "It is 21 degrees." }],
      [
        { kind: "text", text: "On." },
        { kind: "controls", shows: [on], more: true },
      ],
      [{ kind: "text", text: "Hello." }],
    ]);
    expect(JSON.stringify(sent)).not.toContain("device:shed");
    // A page that showed nothing is the page itself: nobody's catalogue is asked for.
    const plain = pageOf([{ kind: "text", text: "Hello." }]);
    expect(pageShows(plain)).toBe(false);
    expect(pageShownIn(plain, [])).toBe(plain);
  });

  it("is said in words, a line an entry: what they are, and how they are where that was read", () => {
    const looked = entries.map((entry) => ({ ...entry, views: viewsOf(entry) }));
    const words = (shown: Parameters<typeof shownWords>[3], now?: Parameters<typeof shownWords>[4]) =>
      shownWords(canvasCoreEnglish, "en", looked, shown, now);
    // What nobody named is said by what it is and where.
    expect(words([on, warm, dim])).toBe("Light, Kitchen: switch, brightness · Shed: temperature");
    expect(words([on, warm, dim], [{ value: true }, { value: 21.4 }, { value: 40 }])).toBe(
      "Light, Kitchen: on, 40% · Shed: temperature 21.4\u00a0°C",
    );
    // What is not among them is left out, and so is its value: each value goes with the reference it was read for.
    const theirs = looked.filter(({ id }) => id !== "device:shed");
    expect(words([warm, on], [{ value: 21.4 }, { value: false }])).toBe("Shed: temperature 21.4\u00a0°C · Light, Kitchen: off");
    expect(shownWords(canvasCoreEnglish, "en", theirs, [warm, on], [{ value: 21.4 }, { value: false }])).toBe("Light, Kitchen: off");
    expect(shownWords(canvasCoreEnglish, "en", theirs, [warm])).toBe("");
    // One that does not answer says that, in the owner's words where it gave them, and not what was last heard of it.
    const away = { value: true, state: "away" as const };
    expect(words([on, dim, warm], [away, { ...away, value: 40 }, { value: 21.4 }])).toBe(
      "Light, Kitchen: cannot be reached · Shed: temperature 21.4\u00a0°C",
    );
    expect(
      words(
        [on, dim],
        [
          { ...away, reach: "Няма връзка" },
          { value: 40, state: "there" },
        ],
      ),
    ).toBe("Light, Kitchen: няма връзка");
    expect(words([warm], [{ state: "gone" }])).toBe("Shed: taken out");
    // What is not how it is now is left out: a white that a lamp in a colour had, and the colour of one in a white.
    expect(words([on, dim], [{ value: true }, { value: 40, idle: true }])).toBe("Light, Kitchen: on");
    expect(words([on, dim], [{ value: true }, { value: { hue: 0, saturation: 0 } }])).toBe("Light, Kitchen: on");
    expect(words([dim], [{ value: 40, idle: true }])).toBe("");
    // One that does not answer says so, whatever of it was shown.
    expect(words([dim], [{ value: 40, state: "away", idle: true }])).toBe("Light, Kitchen: cannot be reached");
    expect(words([dim], [{ value: { hue: 0, saturation: 0 }, state: "away" }])).toBe("Light, Kitchen: cannot be reached");
    // One that answers says how it is, and what they are is said the same of either.
    expect(
      words(
        [on, dim],
        [
          { value: false, state: "there" },
          { value: 40, state: "there" },
        ],
      ),
    ).toBe("Light, Kitchen: off, 40%");
    expect(words([on, dim])).toBe("Light, Kitchen: switch, brightness");
    // All of one kind in a room are one to set, and are called that; a device goes by its name alone.
    const titled = (entry: Parameters<typeof entryTitle>[1]) => entryTitle(canvasCoreEnglish, entry);
    expect(titled({ is: "group", types: ["plug"], room: "Kitchen" })).toBe("All plugs, Kitchen");
    expect(titled({ is: "group", types: ["light"], room: "Kitchen", name: "Spots" })).toBe("Spots");
    expect(titled({ is: "thing", types: ["sensor"] })).toBe("Sensor");
    expect(titled({ is: "device", types: ["light"], room: "Kitchen" })).toBeUndefined();
  });
});
