import { catalogueOf, type Home, type Shown, type ThingDescription, type ToolRule } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { sha256Hex } from "@tavi/node-kit";
import { delay, fakeLamp, fakePlug, fakeThings } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHomeThings } from "../../../src/features/things/owner.js";
import { createHomeQuick, type QuickAsk } from "../../../src/features/things/quick.js";
import { homeFor } from "../../../src/features/things/shared-rooms.js";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const lamp = [
  { part: "1", is: "onOff" },
  { part: "1", is: "level" },
] as Home["things"][number]["has"];
const plug = [
  { part: "1", is: "onOff" },
  { part: "2", is: "power" },
] as Home["things"][number]["has"];
const HOME: Home = {
  rooms: [
    { id: "r1", name: "Hall" },
    { id: "r2", name: "Kitchen" },
  ],
  things: [
    { id: "fake:home/1", kind: "light", room: "Hall", name: "Hall lamp", has: lamp },
    { id: "fake:home/2", kind: "light", room: "Kitchen", has: lamp },
    { id: "fake:home/3", kind: "plug", room: "Kitchen", name: "Heater", holds: "heater", has: plug },
    { id: "fake:home/4", kind: "plug", room: "Kitchen", name: "TV", holds: "screen", has: plug },
  ],
};

async function house({
  isAdmin = true,
  here = "Hall",
  rules = [],
  locales = ["en"],
  isOffered = true,
  closed,
  noCatalogue = false,
}: {
  /** What the home has cannot be read for a page. */
  readonly noCatalogue?: boolean;
  readonly isAdmin?: boolean;
  readonly here?: string;
  readonly rules?: readonly ToolRule[];
  readonly locales?: readonly Locale[];
  readonly isOffered?: boolean;
  /** A room that is one person's, who is not the one that speaks. */
  readonly closed?: string;
} = {}) {
  const things = createHomeThings({ monotonicMs: () => performance.now(), warn: () => undefined });
  const has: ThingDescription[] = [fakeLamp("fake:home/1"), fakeLamp("fake:home/2"), fakePlug("fake:home/3"), fakePlug("fake:home/4")];
  const fake = fakeThings("fake:home", has);
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(things.state("fake:home/4")).toBe("there"));
  for (const { id } of has) fake.says(id, "1", "onOff", false);
  const [onSet, warn] = [vi.fn(), vi.fn()];
  const whole = { ...HOME, rooms: HOME.rooms.map((room) => (room.name === closed ? { ...room, whose: "p-kim" } : room)) };
  const home = homeFor(whole, "p", () => true);
  const quick = createHomeQuick({
    ...{ things, onSet, warn, rules: async () => rules, isOffered: async () => isOffered },
    entries: async () => {
      if (noCatalogue) throw new Error("the catalogue is away");
      return catalogueOf({ home, devices: [] });
    },
    asker: async ({ deviceId }) => ({ home, isAdmin, tellsPower: isAdmin, ...(deviceId === undefined || here === closed ? {} : { here }) }),
    actsIn: new Set(locales),
  });
  const who = { workspaceId: "w", principalId: "p", chat: "chat-1", locales: ["en", "bg"] as const };
  const says = async (text: string, alone = true, more: Partial<QuickAsk> = {}) =>
    await quick.atBoard({ ...who, text, deviceId: "hall", ...more }, async () => alone);
  const types = async (text: string, more: Partial<QuickAsk> = {}) => await quick.firstCall({ ...who, text, deviceId: undefined, ...more });
  const isOn = (id: number) => things.said(`fake:home/${String(id)}`, "1", "onOff")?.value;
  return { things, fake, quick, says, types, isOn, onSet, warn };
}
const answerOf = (quick: Awaited<ReturnType<Awaited<ReturnType<typeof house>>["says"]>>) => {
  if (quick === undefined || !("answer" in quick)) throw new Error(`no answer: ${JSON.stringify(quick)}`);
  return quick.answer;
};
/** What a page shows beside an answer, as words. */
const shownAs = (shows: readonly Shown[]) => shows.map(({ ref }) => `${ref.entry.replace("fake:home/", "")} ${ref.name}`);

describe("a plain sentence at a board", () => {
  it("switches the lights of its room with a tone and no words, and leaves a line", async () => {
    const { says, isOn, onSet } = await house();
    const on = answerOf(await says("Turn on the lights, please."));
    expect(on).toMatchObject({ text: "", isDone: true, locale: "en" });
    expect(await on.line).toBe("Switched on Hall lamp.");
    expect(await on.late).toBeUndefined();
    // What it changed is what a page shows beside the line, as the tool's own result would have said.
    expect(shownAs(await on.shows)).toEqual(["1 onOff"]);
    expect([isOn(1), isOn(2)]).toEqual([true, false]);
    expect(onSet).toHaveBeenCalledTimes(1);
    // Another room's, by its name.
    expect(await answerOf(await says("kitchen light on")).line).toBe("Switched on Kitchen light.");
    expect(isOn(2)).toBe(true);
    const back = answerOf(await says("undo that"));
    expect(await back.line).toBe("Switched off Kitchen light.");
    expect([isOn(1), isOn(2)]).toEqual([true, false]);
    // Once.
    expect(await says("undo that")).toBeUndefined();
  });

  it("switches nothing of one person's room, from in there or from elsewhere, and does not say that it is there", async () => {
    const { fake, says } = await house({ isAdmin: false, closed: "Hall" });
    for (const words of ["lights off", "turn on the lights", "hall lamp on", "hall lights on"]) await says(words);
    expect(fake.sent).toEqual([]);
    const elsewhere = await says("what is on at home");
    expect(JSON.stringify(elsewhere ?? "")).not.toContain("Hall");
    // Nor is its lamp among what a page is given to show.
    expect(shownAs(await answerOf(elsewhere).shows)).not.toContain("1 onOff");
    // Of a room of everybody's it still does.
    await answerOf(await says("kitchen light on")).line;
    expect(fake.sent).toHaveLength(1);
  });

  it("is done and answered all the same where what it was about cannot be worked out for a page, which is then shown nothing", async () => {
    const { says, isOn, warn } = await house({ noCatalogue: true });
    const on = answerOf(await says("lights on"));
    expect(await on.line).toBe("Switched on Hall lamp.");
    expect(isOn(1)).toBe(true);
    expect(await on.shows).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toEqual({ error: "the catalogue is away" });
  });

  it("tells what is on", async () => {
    const { says } = await house();
    const told = answerOf(await says("are the lights on"));
    expect(told).toMatchObject({ text: "Hall lamp is off.", isDone: false });
    // One thing alone is shown whole: its switch and how bright it is.
    expect(shownAs(await told.shows)).toEqual(["1 onOff", "1 level"]);
    await answerOf(await says("lights on")).line;
    const whole = answerOf(await says("what is on at home"));
    expect(whole.text).toBe("On: Hall lamp.");
    // Of several, each thing's switch, and before the kitchen's two plugs the one switch of both: what was asked is what is on.
    expect(shownAs(await whole.shows)).toEqual(["1 onOff", "2 onOff", "group:r2/plug onOff", "3 onOff", "4 onOff"]);
  });

  it("is a turn that begins with the call where a person has to be asked", async () => {
    const { says, isOn, onSet } = await house();
    expect(await says("turn on the heater")).toEqual({
      firstCall: {
        tool: "home.set",
        input: { thing: "Heater", trait: "onOff", value: true },
        settles: { as: "done", lang: "en" },
      },
    });
    expect([isOn(3), onSet.mock.calls.length]).toEqual([false, 0]);
    // With no chat yet there is nowhere to write the line.
    expect(await says("lights on", true, { chat: undefined })).toHaveProperty("firstCall");
    const forbidden = await house({
      rules: [{ ruleId: "r", workspaceId: "w", toolPattern: "home.set", decision: "deny", createdAt: "2026-01-01T00:00:00.000Z" } as never],
    });
    expect(await forbidden.says("lights on")).toHaveProperty("firstCall");
    expect(forbidden.isOn(1)).toBe(false);
    // Its chat has not that tool, or a plugin checks each call: the turn sees to it.
    const without = await house({ isOffered: false });
    for (const text of ["lights on", "are the lights on"]) expect(await without.says(text), text).toHaveProperty("firstCall");
    expect(without.isOn(1)).toBe(false);
  });

  it("leaves to a turn what two boards heard with no room said", async () => {
    const { says, isOn } = await house();
    expect(await says("turn on the lights", false)).toBeUndefined();
    expect(isOn(1)).toBe(false);
    expect(answerOf(await says("turn on the kitchen lights", false)).isDone).toBe(true);
  });

  it("says so where the lamp did not do it", async () => {
    const { says, fake } = await house();
    fake.gone("fake:home/1");
    await delay(5);
    const known = answerOf(await says("lights on"));
    expect(known).toMatchObject({ text: "No answer from Hall lamp.", isDone: false });
    expect(await known.line).toBe("No answer from Hall lamp.");
  });

  it("switches nothing that it is asked about", async () => {
    const { says, types } = await house();
    for (const text of ["kitchen lights on?", "TV on?", "Lights off? "])
      expect([await says(text), await types(text)], text).toEqual([undefined, undefined]);
    expect(await types("Could you turn the kitchen lights on?")).toMatchObject({ tool: "home.set" });
  });

  it("leaves to the model what cannot be looked up, and says so without the words", async () => {
    const { quick, warn } = await house();
    const ask = { workspaceId: "w", principalId: "p", chat: "c", deviceId: "hall", locales: ["en"] as const, text: "lights on" };
    const broken = async (): Promise<never> => {
      throw new Error("the store is closed");
    };
    expect(await quick.atBoard(ask, broken)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.any(String), { error: "the store is closed" });
  });

  it("reads Bulgarian, and acts on it only once it may", async () => {
    expect(await (await house()).says("включи лампата в коридора")).toBeUndefined();
    const { says } = await house({ locales: ["en", "bg"] });
    const answer = answerOf(await says("включи осветлението"));
    expect(answer.locale).toBe("bg");
    expect(await answer.line).toBe("Включих Hall lamp.");
  });
});

describe("a finger on a light on a board's screen", () => {
  const who = { workspaceId: "w", principalId: "p", deviceId: "hall" };
  const chat = async (): Promise<string> => "chat-1";
  const NUMBER = 1;
  const lightOf = (id: string): number => Number.parseInt(sha256Hex(id).slice(0, 8), 16);

  it("switches it at once, for a member too, and is undone by a word to the same board", async () => {
    const { quick, isOn, onSet, says } = await house({ isAdmin: false });
    expect(await quick.atScreen(who, chat, lightOf("fake:home/1"), true)).toBe(true);
    await vi.waitFor(() => expect(isOn(1)).toBe(true));
    expect(onSet).toHaveBeenCalledTimes(1);
    expect(await answerOf(await says("undo that")).line).toBe("Switched off Hall lamp.");
    expect(isOn(1)).toBe(false);
  });

  it("switches nothing of another room, of a room that is somebody else's, or that somebody is asked about", async () => {
    const { quick, fake } = await house();
    const kitchen = await house({ here: "Kitchen" });
    const closed = await house({ closed: "Hall" });
    for (const [at, number] of [
      [quick, lightOf("fake:home/2")],
      [quick, NUMBER],
      [kitchen.quick, lightOf("fake:home/3")],
      [closed.quick, lightOf("fake:home/1")],
    ] as const)
      expect(await at.atScreen(who, chat, number, true)).toBe(false);
    expect([fake.sent, kitchen.fake.sent, closed.fake.sent]).toEqual([[], [], []]);
  });

  it("goes by the rules of whoever the board answers as, and by what its chat may use", async () => {
    const rules = [
      { ruleId: "r", workspaceId: "w", toolPattern: "home.set", decision: "deny", createdAt: "2026-01-01T00:00:00.000Z" } as never,
    ];
    for (const more of [{ rules }, { isOffered: false }]) {
      const { quick, fake } = await house(more);
      expect(await quick.atScreen(who, chat, lightOf("fake:home/1"), true)).toBe(false);
      expect(fake.sent).toEqual([]);
    }
  });
});

describe("two touches of one light", () => {
  it("are told to it in their order, however long the first is judged", async () => {
    const { quick, fake } = await house();
    const light = Number.parseInt(sha256Hex("fake:home/1").slice(0, 8), 16);
    const who = { workspaceId: "w", principalId: "p", deviceId: "hall" };
    const slow = async (): Promise<string> => {
      await delay(30);
      return "chat-1";
    };
    const both = [quick.atScreen(who, slow, light, true), quick.atScreen(who, async () => "chat-1", light, false)];
    expect(await Promise.all(both)).toEqual([true, true]);
    await vi.waitFor(() => expect(fake.sent.map(({ value }) => value)).toEqual([true, false]));
  });
});

describe("a plain sentence in a chat", () => {
  it("is the turn's first call, which names its room", async () => {
    const { types } = await house();
    const settles = { as: "done", lang: "en" };
    const input = { room: "Kitchen", kind: "light", trait: "level", value: 40 };
    expect(await types("set the kitchen lights to 40%")).toEqual({ tool: "home.set", input, settles });
    // A typed chat stands in no room.
    expect(await types("turn on the lights")).toBeUndefined();
    expect(await types("how much power is the TV using")).toEqual({
      tool: "home.things",
      input: { things: ["TV"] },
      settles: { as: "power", lang: "en" },
    });
    for (const text of ["turn off everything", "turn off the garage lights", "write me a poem about the kitchen lights", "undo that"])
      expect(await types(text), text).toBeUndefined();
  });

  it("leaves to the model what an admin alone may have done", async () => {
    const { types } = await house({ isAdmin: false });
    expect(await types("turn on the heater")).toBeUndefined();
    expect(await types("turn on the kitchen lights")).toBeDefined();
  });
});
