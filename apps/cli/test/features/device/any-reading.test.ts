import {
  canonicalJson,
  readingsKept,
  LinkServerMessageSchema,
  readDeviceManifest,
  type ClientEvent,
  type DeviceHome,
  type DeviceRecord,
  type HomeHistoryStretch,
  type HomePage,
  type HomePlaces,
  type LinkServerMessage,
} from "@tavi/contracts";
import * as draws from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import { homeMeant, homeNow, homePast, toldOf } from "../../../src/features/device/home-ask.js";
import { homePart } from "../../../src/features/device/home-part.js";
import { createHomeScreens } from "../../../src/features/device/home-screens.js";
import { boardScreens } from "../../../src/features/door/screens.js";
import { boardSensors } from "../../../src/features/sensor/boards.js";

/**
 * A device with a quantity nobody has heard of, from its own description to a room, a memory, a question and a screen.
 * Nothing in Tavi knows any name in it: where this needs a line of its own, that line is one too many.
 */
const textWith = (more: readonly object[]): string =>
  canonicalJson({
    manifest: 1,
    device: { model: "root-watcher" },
    readings: [
      {
        id: "roots",
        quantity: "rootThirst",
        title: "Root thirst",
        unit: "mT",
        min: 0,
        max: 400,
        step: 0.5,
        correctedBy: "sip",
        refreshedBy: "taste",
      },
      { id: "heavy", quantity: "potWeight", unit: "g", min: 0, max: 40_000, step: 1 },
      { id: "sky", quantity: "pressureHpa", unit: "hPa", step: 0.1 },
      ...more,
    ],
    settings: [{ id: "sip", type: "number", min: -50, max: 50, step: 0.5, default: 0, unit: "mT", level: "behaviour" }],
    tools: [
      {
        name: "taste",
        description: "Tastes the soil now.",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true },
        exec: { class: "read", maxMs: 4_000 },
      },
    ],
  });
const AT = Date.parse("2026-12-28T10:00:00.000Z");
const MINUTE = 60_000;

async function planted(more: readonly object[] = []) {
  const text = textWith(more);
  const read = readDeviceManifest(new TextEncoder().encode(text));
  if (!read.ok) throw new Error(JSON.stringify(read));
  const clock = { ms: 0 };
  const wallMs = (): number => AT + clock.ms;
  const hub = draws.createSensorHub({ monotonicMs: () => clock.ms, wallMs });
  const plant = { id: "plant", name: "Plant", parts: [], shows: [], showsAsked: [] } as unknown as DeviceRecord;
  let panel = { id: "panel", name: "Panel", parts: [], shows: [], showsAsked: [] } as unknown as DeviceRecord;
  let home: HomePlaces = { rooms: [], sensors: [] };
  const calls: string[] = [];
  const wants: unknown[] = [];
  const part = homePart({
    registry: {
      get: (id) => (id === "panel" ? panel : plant),
      list: () => [],
      show: async (_id, { always = [] }) => (panel = { ...panel, shows: [...always] }),
      manifests: async () => [{ part: null, approved: text, waiting: null }] as never,
    },
    settings: {
      standing: async () => [
        {
          ...{ board: null, setting: { id: "sip", type: "number", min: -50, max: 50, step: 0.5, default: 0, unit: "mT" } },
          ...{ leastLevel: "behaviour", level: "behaviour", held: false },
          record: { said: { value: 0, n: 0, status: "applied", at: new Date(AT).toISOString() } } as never,
        },
      ],
      want: async (_device, changes) => {
        wants.push(...changes.map(({ id, value }) => [id, value]));
        return changes.map(({ value }) => ({ how: "said", value, status: "applied" }));
      },
    },
    home: async () => ({ home, reads: true, gives: [] }),
    changeHome: async (edit) => void (home = edit(home)),
    call: async (_device, _board, tool) => {
      calls.push(tool);
      return { how: "ended", outcome: "done" } as never;
    },
    reports: async () => [
      {
        board: null,
        readings: [{ quantity: "rootThirst", id: "roots", unit: "mT", value: 90, at: new Date(wallMs()).toISOString(), stale: false }],
      },
    ],
    now: () => new Date(wallMs()).toISOString(),
  });
  await part.home(plant, { action: "room", id: "plant", room: "Balcony" });
  await part.home(plant, { action: "remember", id: "plant", on: ["of:rootThirst", "of:potWeight"] });
  await part.home(plant, { action: "screen", id: "plant", screen: "panel", on: true });

  hub.recorder.follow(readingsKept(home).map((one) => ({ ...one, until: 0, habit: { longestMs: 0, secondMs: 0, followedMs: 0 } })));
  const boards = boardSensors({
    home: () => home,
    known: async () => ({ approved: new Map([[null, read.manifest]]), settings: [] }),
    ledger: async () => hub.home,
    onState: () => undefined,
    monotonicMs: () => clock.ms,
    warn: (message) => expect.unreachable(message),
  });
  const says = async (reading: string, value: number): Promise<boolean> =>
    await boards.reported("plant", null, { kind: "device.reading", data: { reading, value }, ageMs: 0 });
  let taken: readonly HomeHistoryStretch[] = [];
  const screens = createHomeScreens({
    closedTo: () => new Set(),
    things: { lights: () => ({}), power: () => ({}), used: async () => ({}), onChange: () => undefined },
    history: {
      stretches: async (_workspace, of) => {
        const written = hub.recorder.take().filter(({ sensor, is }) => sensor === of.sensor && is === of.is);
        taken = [...taken, ...written.flatMap(({ stretches }) => stretches)];
        return draws.joinedStretches(taken, hub.recorder.open(of));
      },
    },
    zoneOf: async () => "Europe/Sofia",
    quietHoursOf: async () => undefined,
    now: wallMs,
    devices: { get: () => panel, list: () => [panel], onChange: () => () => {} },
    sensors: async () => ({ ledger: hub.home, draws }),
    warn: (message) => expect.unreachable(message),
    after: () => () => {},
  });
  return { clock, says, screens, plant, part, calls, wants, home: () => home, panel: () => panel };
}

/** What a board is sent of a home; `any`: it has pages for what Tavi has no word for. */
function sent(home: DeviceHome, any: boolean, page?: HomePage): readonly LinkServerMessage[] {
  const got: LinkServerMessage[] = [];
  const board = {
    shows: () => true,
    takesAny: () => any,
    takesThings: () => true,
    send: (message: LinkServerMessage) => (got.push(message), true),
  };
  const screens = boardScreens({
    ...{ onCard: () => {}, onPage: () => {}, onAsks: () => {}, log: () => {}, ask: (async () => undefined) as never },
    ...{ screens: () => [board], nowMs: () => 0, wallMs: () => AT },
  });
  screens.settings({ language: "bg", device: { timezone: "Europe/Sofia" } } as never);
  const envelope = { protocolVersion: 1, epoch: "device", sequence: 1, runId: "device", attemptId: "device", at: "" };
  screens.event({ ...envelope, kind: "device.home", ...home } as unknown as ClientEvent);
  if (page !== undefined) screens.event({ ...envelope, kind: "device.page", ...page } as unknown as ClientEvent);
  for (const message of got) expect(LinkServerMessageSchema.parse(message)).toEqual(message);
  return got.filter(({ type }) => type === "home" || type === "spark" || type === "page");
}

describe("a device that measures what nobody has heard of", () => {
  it("is in a room as its description has it, whatever that is", async () => {
    const { home, panel } = await planted();
    expect(home()).toMatchObject({
      sensors: [
        { sensor: "device:plant/roots", is: "of:rootThirst", room: "Balcony", measure: { title: "Root thirst", unit: "mT", digits: 1 } },
        { sensor: "device:plant/heavy", is: "of:potWeight", measure: { unit: "g", digits: 0 } },
        { sensor: "device:plant/sky", is: "of:pressureHpa", measure: { unit: "hPa", digits: 1 } },
      ],
      history: { kinds: ["of:rootThirst", "of:potWeight"], keep: "month" },
    });
    expect(panel().shows).toEqual(["of:rootThirst", "of:potWeight", "of:pressureHpa"]);
  });

  it("is measured now and put right by names of its own", async () => {
    const { plant, part, calls, wants } = await planted();
    const { readings } = await part.home(plant, { action: "home", id: "plant" });
    expect(readings[0]).toMatchObject({ id: "roots", correctedBy: "sip", measureMs: 4_000 });
    expect(await part.correct(plant, { reading: "roots", shows: 95.5 })).toEqual({ correction: 5.5, measured: 90 });
    expect([calls, wants]).toEqual([["taste"], [["sip", 5.5]]]);
  });

  it("is told of in a chat by its name, now and as it was", async () => {
    const { clock, says, screens, home } = await planted();
    screens.named("default", home());
    await says("roots", 87.5);
    clock.ms += 10 * MINUTE;
    await says("roots", 120.5);
    clock.ms += MINUTE;
    await says("sky", 1_013.24);
    const view = await screens.view("default", undefined);
    if (view === undefined) throw new Error("nothing is known of the home");
    for (const said of ["root thirst", "Root Thirst", "rootThirst"])
      expect(homeNow(view, homeMeant(view, { room: "balcony", what: said }, undefined), clock.ms + AT)).toEqual({
        rooms: [{ room: "Balcony", others: [{ what: "Root thirst", unit: "mT", now: 120.5 }] }],
      });
    expect(homeNow(view, homeMeant(view, { what: "налягане" }, undefined), clock.ms + AT)).toEqual({
      rooms: [{ room: "Balcony", others: [{ what: "Air pressure", unit: "hPa", now: 1_013.2 }] }],
    });
    const chart = await screens.remembered("default", undefined, { room: "Balcony", reading: "of:rootThirst", ago: 0 });
    expect(homePast(chart ?? {}, toldOf(view.home, "of:rootThirst"), "today", clock.ms + AT, "Europe/Sofia")).toMatchObject({
      ...{ what: "Root thirst", unit: "mT" },
      lowest: { value: 87.5 },
      highest: { value: 120.5 },
    });
  });

  it("is asked about in the words its maker has for it, in Bulgarian as in English", async () => {
    const { clock, says, screens, home } = await planted([{ id: "mould", quantity: "sporeCount", title: "Плесен", unit: "mT" }]);
    screens.named("default", home());
    await says("mould", 12);
    const view = await screens.view("default", undefined);
    if (view === undefined) throw new Error("nothing is known of the home");
    expect(homeNow(view, homeMeant(view, { room: "balcony", what: "плесен" }, undefined), clock.ms + AT)).toEqual({
      rooms: [{ room: "Balcony", others: [{ what: "Плесен", unit: "mT", now: 12 }] }],
    });
  });

  it("is drawn on a board that has pages for it, in the household's words, and leaves one from before as it was", async () => {
    const { clock, says, screens, home } = await planted();
    const got: DeviceHome[] = [];
    screens.named("default", home());
    await says("roots", 87.5);
    await says("heavy", 38_250);
    await says("sky", 1_013.24);
    clock.ms += MINUTE;
    screens.watch("panel", "default", (one) => void got.push(one), { has: () => true, open: () => {} });
    await expect.poll(() => got.at(-1)?.days?.length).toBe(2);
    const shown = got.at(-1);
    if (shown === undefined) throw new Error("nothing was shown");
    const page: HomePage = { page: "line", room: "Balcony", reading: "of:rootThirst" };
    const messages = sent(shown, true, page);
    expect(messages).toContainEqual(
      expect.objectContaining({
        kept: ["of:rootThirst", "of:potWeight"],
        measures: [
          { reading: "of:rootThirst", title: "Root thirst", unit: "mT" },
          { reading: "of:potWeight", title: "Pot weight", unit: "g" },
          { reading: "of:pressureHpa", title: "Налягане", unit: "hPa" },
        ],
        rooms: [
          {
            name: "Balcony",
            picture: "room",
            others: [
              { reading: "of:rootThirst", now: 87.5, digits: 1 },
              // Too much for a board to hold in grams.
              { reading: "of:potWeight", now: 38_250, digits: -1 },
              { reading: "of:pressureHpa", now: 1_013.2, digits: 1 },
            ],
          },
        ],
      }),
    );
    expect(messages.filter(({ type }) => type === "spark")).toHaveLength(2);
    expect(messages.at(-1)).toEqual({ type: "page", ...page });

    const before = sent(shown, false, page);
    expect(JSON.stringify(before)).not.toMatch(/of:|others|measures/u);
    // Nothing is left of that room there, so nothing of it is opened.
    expect(before.some(({ type }) => type === "page")).toBe(false);
  });
});
