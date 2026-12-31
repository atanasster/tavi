import {
  HOUSEHOLD_PRINCIPAL_ID,
  canonicalJson,
  type DeviceManifest,
  type DeviceRecord,
  type DeviceRule,
  type DeviceRuleAsked,
  type TaviError,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import type { DeviceCallEnd } from "../../../src/features/device/calls.js";
import type { WatchedDevice } from "../../../src/features/device/last-heard.js";
import { deviceRules, testHolds } from "../../../src/features/device/rules.js";

/** When a rule of a device acts, how often, and which cannot be made. */

const AT = "2026-12-25T12:00:00.000Z";
const record = (id: string): DeviceRecord => ({
  id,
  handle: id,
  name: id.toUpperCase(),
  area: null,
  about: null,
  approves: false,
  belongsTo: null,
  language: null,
  voice: null,
  voiceCore: null,
  shows: [],
  showsAsked: [],
  keepsSaid: true,
  keepsFaults: "month",
  missedAfterDays: 14,
  buttons: [],
  parts: [],
  manifests: [],
  addedAt: AT,
});
const BOX = {
  manifest: 1,
  device: { model: "box" },
  style: { channel: "none" },
  capabilities: {
    inputs: [
      { id: "red", kind: "button" },
      { id: "yes", kind: "button", approves: true },
      { id: "mic", kind: "switch" },
    ],
  },
  events: [{ id: "leans", kind: "motion.tilt" }],
} as unknown as DeviceManifest;
const HALL = {
  manifest: 1,
  device: { model: "hall" },
  style: { channel: "speech" },
  capabilities: { speaks: { rateHz: 16_000, duplex: "half" } },
  readings: [{ id: "temperature", quantity: "temperatureC", unit: "Cel" }],
  events: [
    { id: "came", kind: "presence.entered" },
    { id: "left", kind: "presence.left" },
  ],
  tools: [
    { name: "weigh", description: "Reads the scale.", inputSchema: { type: "object", properties: {} }, exec: { class: "read" } },
    {
      name: "ring",
      description: "Rings the bell.",
      inputSchema: { type: "object", required: ["times"], properties: { times: { type: "integer", minimum: 1, maximum: 5 } } },
      exec: { class: "write" },
    },
  ],
} as unknown as DeviceManifest;
const DONE: DeviceCallEnd = { how: "ended", outcome: "done" };

function home(rules: DeviceRule[] = [], holders: Readonly<Record<string, string>> = {}) {
  const manifests: Record<string, DeviceManifest> = { box: BOX, hall: HALL };
  const did: string[] = [];
  const broken = new Set<"hush" | "look" | "move" | "away">();
  let nowMs = 0;
  let end: () => Promise<DeviceCallEnd> = async () => DONE;
  const says = (what: string) => async (call: { readonly deviceId: string; readonly text?: string; readonly tool?: string }) => {
    did.push(`${what} ${call.deviceId} ${call.text ?? call.tool ?? ""}`.trim());
    return await end();
  };
  const registry = {
    list: () => [record("box"), record("hall")],
    get: (id: string) => (id in manifests ? record(id) : undefined),
    manifests: async (id: string) => [{ part: null, approved: canonicalJson(manifests[id]), waiting: null }],
  };
  const engine = deviceRules({
    registry: registry as never,
    rules: {
      list: async (device) => rules.filter((one) => device === undefined || one.device === device),
      add: async (rule) => {
        rules.push(rule);
        return rule;
      },
      remove: async (_device, id) =>
        rules.splice(
          rules.findIndex((one) => one.id === id),
          1,
        ).length > 0,
    },
    look: async (id) =>
      broken.has("look")
        ? await Promise.reject(new Error("no store"))
        : manifests[id] === undefined
          ? undefined
          : ({
              device: record(id),
              approved: new Map([[null, manifests[id]]]),
              changedTools: new Map(),
              connected: !broken.has("away"),
              last: [],
              health: [],
              states: [{ board: null, id: "sink", sensor: `device:${id}/sink`, is: "water", silentMs: 1 }],
            } as unknown as WatchedDevice),
    workspaceId: () => "default",
    mainPerson: () => "operator",
    holderOf: (id) => holders[id] ?? "operator",
    calls: { say: says("say"), show: says("show"), call: says("call"), stop: (id) => void did.push(`cancel ${id}`) },
    move: async ({ target }, run) => {
      did.push(`moves ${target.device.id}`);
      return broken.has("move") ? { how: "held", why: "nobody" } : await run(new AbortController().signal);
    },
    hush: async (id) => {
      if (broken.has("hush")) throw new Error("no voice");
      did.push(`hush ${id}`);
    },
    ask: async (id, words) => void did.push(`ask ${id} ${words}`),
    tell: async (id, to, words) => void did.push(`tell ${id} ${to.id} ${words}`),
    chats: async () => [{ handle: "garden", own: true, task: { taskId: "t1" } }] as never,
    newId: () => `rule-${String(rules.length)}`,
    now: () => AT,
    monotonicMs: () => nowMs,
    sleep: async (ms) => void (nowMs += ms),
    log: () => undefined,
  });
  let events = 0;
  return {
    did,
    rules,
    engine,
    broken,
    /** What the person approved of a device last. */
    approves: (id: string, manifest: object) => void (manifests[id] = { ...manifests[id], ...manifest } as DeviceManifest),
    passes: (ms: number) => void (nowMs += ms),
    ends: (next: typeof end) => void (end = next),
    makes: async (when: DeviceRuleAsked["when"], does: DeviceRuleAsked["does"], more: Partial<DeviceRuleAsked> = {}, by = "operator") => {
      try {
        await engine.add(record("box"), { when, does, ...more }, by);
        return "made";
      } catch (error) {
        return (error as TaviError).i18n?.key ?? String(error);
      }
    },
    /** It happens, and all that it sets off is over. */
    happens: async (kind: string, data?: Record<string, unknown>, ageMs?: number, stopsOnly = false) => {
      engine.happened("box", { eventId: `e${String((events += 1))}`, kind, data, ageMs, stopsOnly });
      await new Promise((resolve) => setImmediate(resolve));
    },
    last: async () => (await engine.shown("box", "operator")).at(-1)?.last?.end,
  };
}
const RED = { kind: "button.pressed", button: "red" } as const;
const SAY = { do: "call", device: "hall", tool: "say", input: { text: "Hello" } } as const;

describe("a rule of a device", () => {
  it("acts when what it waits for happens, and at nothing like it", async () => {
    const { makes, happens, did, last } = home();
    expect(await makes(RED, SAY)).toBe("made");
    expect(await makes({ kind: "motion.tilt" }, { do: "stop", device: "hall" })).toBe("made");
    await happens("button.pressed", { button: "yes" });
    await happens("motion.tilt", { upright: true });
    await happens("presence.entered");
    expect(did).toEqual([]);
    await happens("button.pressed", { button: "red" });
    expect(did).toEqual(["say hall Hello"]);
    await happens("motion.tilt", { upright: false });
    expect(did.slice(1)).toEqual(["cancel hall", "hush hall"]);
    expect(await last()).toBe("done");
  });

  it("acts no more than thirty times in ten minutes, nor while it is at it, nor late; but a stop always does", async () => {
    const { makes, happens, did, last, passes, ends } = home();
    await makes(RED, SAY);
    const pressed = async (ageMs?: number) => await happens("button.pressed", { button: "red" }, ageMs);
    await pressed(11_000);
    expect([did.length, await last()]).toEqual([0, undefined]);
    let over = (): void => undefined;
    ends(async () => await new Promise((resolve) => (over = () => resolve(DONE))));
    await pressed();
    await pressed();
    expect([did.length, await last()]).toEqual([1, "too-often"]);
    over();
    ends(async () => DONE);
    await happens("motion.tap");
    for (let at = 0; at < 40; at += 1) await pressed();
    expect([did.length, await last()]).toEqual([30, "too-often"]);
    passes(10 * 60_000);
    await pressed();
    expect([did.length, await last()]).toEqual([31, "done"]);

    const stops = home();
    await stops.makes(RED, { do: "stop", device: "hall" });
    for (let at = 0; at < 40; at += 1) await stops.happens("button.pressed", { button: "red" }, 60_000);
    expect(stops.did).toHaveLength(80);
  });

  it("acts by what is approved now, but for a stop, which is always sent", async () => {
    const { makes, happens, approves, did, last } = home();
    await makes(RED, SAY);
    approves("box", { capabilities: { inputs: [{ id: "red", kind: "button", approves: true }] } });
    await happens("button.pressed", { button: "red" });
    expect([did, await last()]).toEqual([[], "could-not"]);
    approves("box", BOX);
    await makes(RED, { do: "stop", device: "hall" });
    approves("box", { capabilities: {} });
    await happens("button.pressed", { button: "red" });
    expect(did).toEqual(["cancel hall", "hush hall"]);
  });

  it("does nothing but a stop while its device is quiet, and counts no time that its test said no", async () => {
    const { makes, happens, did, last } = home();
    await makes({ kind: "motion.tilt" }, { do: "stop", device: "hall" });
    await makes(RED, SAY, { while: { device: "hall", somebody: true } });
    await happens("button.pressed", { button: "red" }, 0, true);
    expect([did.length, await last()]).toEqual([0, undefined]);
    for (let at = 0; at < 40; at += 1) await happens("button.pressed", { button: "red" });
    expect([did.length, await last()]).toEqual([0, "not-now"]);
    await happens("motion.tilt", { upright: false }, 60_000, true);
    expect(did).toEqual(["cancel hall", "hush hall"]);
  });

  it("says of a stop whether it was confirmed, only sent, or reached nothing", async () => {
    const { engine, approves, ends, broken } = home();
    const stops = async () => await engine.stop("hall", "k");
    // It says and shows, which has ended.
    expect(await stops()).toBe("confirmed");
    approves("hall", { capabilities: { moves: { kind: "head", goals: ["look_at"] } } });
    expect(await stops()).toBe("told");
    broken.add("away");
    expect(await stops()).toBe("nothing");
    const stop = { name: "stop", description: "Stops.", inputSchema: { type: "object", properties: {} }, exec: { class: "write" } };
    approves("hall", { tools: [stop] });
    for (const [end, said] of [
      [{ how: "away" }, "nothing"],
      [{ how: "unknown" }, "told"],
      [DONE, "confirmed"],
    ] as const) {
      ends(async () => end);
      expect(await stops()).toBe(said);
    }
    expect(await engine.stop("attic", "k")).toBe("nothing");
  });

  it("stops what it can where one part of a stop fails, and tells a busy board again", async () => {
    const { makes, happens, approves, did, broken, ends, last } = home();
    const stop = { name: "stop", description: "Stops.", inputSchema: { type: "object", properties: {} }, exec: { class: "move" } };
    approves("hall", { tools: [stop] });
    await makes(RED, { do: "stop", device: "hall" });
    let refusals = 2;
    ends(async () => ((refusals -= 1) >= 0 ? { how: "refused", refused: "busy" } : DONE));
    await happens("button.pressed", { button: "red" });
    await happens("motion.tap");
    expect(did).toEqual(["cancel hall", "hush hall", "call hall stop", "call hall stop", "call hall stop"]);
    expect(await last()).toBe("done");
    did.length = 0;
    broken.add("hush");
    await happens("button.pressed", { button: "red" });
    expect([did, await last()]).toEqual([["cancel hall", "call hall stop"], "could-not"]);
    did.length = 0;
    broken.clear();
    broken.add("look");
    await happens("button.pressed", { button: "red" });
    expect(did).toEqual(["cancel hall", "hush hall"]);
  });

  it("moves what it calls in place as whatever else moves it is moved, and not where nobody could be told", async () => {
    const { makes, happens, approves, broken, did, last } = home();
    const nod = { name: "nod", description: "Nods.", inputSchema: { type: "object", properties: {} }, exec: { class: "gesture" } };
    approves("hall", { tools: [nod] } as never);
    expect(await makes(RED, { do: "call", device: "hall", tool: "nod" })).toBe("made");
    const pressed = async () => await happens("button.pressed", { button: "red" });
    await pressed();
    expect([did.splice(0), await last()]).toEqual([["moves hall", "call hall nod"], "done"]);
    broken.add("move");
    await pressed();
    expect([did, await last()]).toEqual([["moves hall"], "could-not"]);
  });

  it("shows no other admin which chat of the main admin's it tells, nor what", async () => {
    const { makes, engine } = home();
    await makes(RED, { do: "tell", to: "garden", words: "Hello" });
    expect(await engine.shown("box", "operator")).toMatchObject([{ does: { do: "tell", words: "Hello" }, names: { t1: "garden" } }]);
    const [seen] = await engine.shown("box", "p-sam");
    expect(seen).toMatchObject({ does: { do: "tell-private" }, names: {} });
    expect(JSON.stringify(seen)).not.toMatch(/garden|t1|Hello/u);
  });

  it("says that it could not where the other did not", async () => {
    const { makes, happens, ends, last } = home();
    await makes(RED, SAY);
    for (const end of [{ how: "away" }, { how: "unknown" }, { how: "ended", outcome: "interrupted" }] as const) {
      ends(async () => end as DeviceCallEnd);
      await happens("button.pressed", { button: "red" });
      expect(await last()).toBe("could-not");
    }
  });

  it("is made only of what its device, and the other, were approved to do", async () => {
    const { makes, rules } = home();
    const refused: readonly (readonly [string, Parameters<typeof makes>])[] = [
      ["error.rules.noButton", [{ kind: "button.pressed", button: "mic" }, SAY]],
      ["error.rules.noEvent", [{ kind: "motion.fall" }, SAY]],
      ["error.rules.approves", [{ kind: "button.pressed", button: "yes" }, SAY]],
      ["error.rules.buttonAsks", [RED, { do: "ask", words: "What now?" }]],
      ["error.rules.noChat", [{ kind: "motion.tilt" }, { do: "ask", words: "What now?" }]],
      ["error.rules.stopHasNoTest", [RED, { do: "stop", device: "hall" }, { while: { device: "hall", somebody: true } }]],
      ["error.rules.noReading", [RED, SAY, { while: { device: "hall", reading: "temprature", above: 1 } }]],
      ["error.rules.noPresence", [RED, SAY, { while: { device: "box", somebody: true } }]],
      ["error.rules.noTool", [RED, { do: "call", device: "hall", tool: "weigh" }]],
      ["error.rules.noTool", [RED, { do: "call", device: "box", tool: "say", input: { text: "Hello" } }]],
      ["error.rules.badInput", [RED, { do: "call", device: "hall", tool: "ring" }]],
      ["error.hardware.unknown", [RED, { do: "stop", device: "attic" }]],
      ["error.chats.nobodyCalled", [RED, { do: "tell", to: "attic", words: "Hello" }]],
      ["error.chats.itself", [RED, { do: "tell", to: "box", words: "Hello" }]],
      // It may be a chat of the main admin's that is told.
      ["error.rules.notYoursToTell", [RED, { do: "tell", to: "garden", words: "Hello" }, {}, "p-sam"]],
      ["error.rules.notYoursToTell", [RED, { do: "tell", to: "hall", words: "Hello" }, {}, "p-sam"]],
    ];
    for (const [why, asked] of refused) expect(await makes(...asked), why).toBe(why);
    expect(rules).toEqual([]);
    expect(await makes(RED, { do: "call", device: "HALL".toLowerCase(), tool: "ring", input: { times: 2 } })).toBe("made");
    expect(await makes(RED, { do: "tell", to: "garden", words: "Hello" })).toBe("made");
    expect(rules.at(-1)).toMatchObject({ does: { to: { kind: "chat", id: "t1" } } });
  });

  it("tells the household's devices and the main admin's own, and never another person's", async () => {
    const rules: DeviceRule[] = [];
    const holders: Record<string, string> = { hall: "p-sam" };
    const { makes, happens, engine, did } = home(rules, holders);
    const tells = { do: "tell", to: "hall", words: "Hello" } as const;
    const answers = async () => (await engine.offers(record("box"), "operator")).devices.find(({ id }) => id === "hall")?.answers;
    expect([await makes(RED, tells), await answers()]).toEqual(["error.chats.anothersDevice", false]);
    holders["hall"] = HOUSEHOLD_PRINCIPAL_ID;
    expect([await makes(RED, tells), await answers()]).toEqual(["made", true]);
    // Given to Sam since: the rule is there, and tells nothing.
    holders["hall"] = "p-sam";
    const before = did.length;
    await happens("button.pressed", { button: "red" });
    expect(did).toHaveLength(before);
  });

  it("offers what it can be made of", async () => {
    const { engine } = home();
    const offers = await engine.offers(record("box"), "operator");
    expect(offers).toMatchObject({
      when: [RED, { kind: "motion.tilt" }],
      asks: false,
      devices: [
        // That its leak sensor can be read is nothing to compare with a number.
        { id: "box", does: [], readings: [], answers: false },
        { id: "hall", does: ["say"], senses: true, answers: true },
      ],
      chats: [{ id: "t1", handle: "garden" }],
    });
    expect((await engine.offers(record("box"), "p-sam")).chats).toEqual([]);
  });
});

describe("what a rule looks at first", () => {
  const HOUR = 3_600_000;
  const heard = (kind: string, data: Record<string, unknown> = {}, ageMs = 0): WatchedDevice => ({
    device: record("hall"),
    last: [{ source: "device:hall", kind, data, ageMs, holds: ageMs < HOUR / 2 }],
    approved: new Map([[null, HALL]]),
    health: [],
    connected: true,
  });
  const warm = (ageMs = 0) => heard("env.reading", { quantity: "temperatureC", value: 24 }, ageMs);

  it("says yes only of what is known now, whichever way it is asked", () => {
    const hotter = { device: "hall", reading: "temperature", above: 20 };
    const colder = { device: "hall", reading: "temperature", below: 20 };
    expect([testHolds(warm(), hotter), testHolds(warm(), colder)]).toEqual([true, false]);
    expect([testHolds(warm(HOUR), hotter), testHolds(warm(HOUR), colder)]).toEqual([false, false]);
    expect(testHolds(warm(), { ...hotter, reading: "soil" })).toBe(false);
    const somebody = { device: "hall", somebody: true };
    const nobody = { device: "hall", somebody: false };
    const [came, left] = [heard("presence.entered"), heard("presence.left")];
    expect([testHolds(came, somebody), testHolds(came, nobody)]).toEqual([true, false]);
    expect([testHolds(left, somebody), testHolds(left, nobody)]).toEqual([false, true]);
    expect([testHolds(warm(), somebody), testHolds(warm(), nobody)]).toEqual([false, false]);
  });
});
