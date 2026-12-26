import {
  canonicalJson,
  type DeviceManifest,
  type DeviceRecord,
  type DeviceSettingRecord,
  type ManifestSetting,
  type SettingApplied,
  type SettingValue,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { settingsIn, settingsOf, takesValue } from "../../../src/features/device/declared-settings.js";
import { REAL_DEVICE_TIME, type DeviceTime } from "../../../src/features/device/device-time.js";
import { deviceSettings, LOUDNESS_WAIT_MS, SETTING_WAIT_MS, type SettingAsk } from "../../../src/features/device/settings.js";

/** A value chosen at the server, and one chosen at the device, become one: whoever was away, and whoever chose last. */

const AT = "2026-12-26T12:00:00.000Z";
const VOLUME: ManifestSetting = { id: "volume", level: "preference", type: "integer", min: 0, max: 100, default: 60, unit: "%" };
const GREETS: ManifestSetting = { id: "greets", level: "behaviour", type: "boolean", default: true };
const SPEED: ManifestSetting = { id: "max_speed", level: "preference", type: "number", min: 0, max: 1, default: 0.2 };
const COLOUR: ManifestSetting = { id: "colour", level: "preference", type: "string", values: ["warm", "cold"], default: "warm" };
const manifest = (settings: readonly ManifestSetting[], capabilities: object = {}): DeviceManifest =>
  ({
    manifest: 1,
    device: { model: "m" },
    ...("speaks" in capabilities ? { style: { channel: "speech" } } : {}),
    capabilities,
    ...(settings.length === 0 ? {} : { settings }),
  }) as unknown as DeviceManifest;

/** What a device does with its settings: what the link says it is to do, in as few lines. */
function program(says: (applied: SettingApplied) => void, top = 100) {
  const kept = new Map<string, { value: SettingValue; n?: number; here: boolean }>([["volume", { value: 60, here: false }]]);
  const said = (id: string, status: SettingApplied["status"]): void => {
    const { value, n } = kept.get(id) ?? { value: 0 };
    says({ id, value, status, ...(n === undefined ? {} : { n }) });
  };
  return {
    kept,
    asked: [] as SettingAsk[],
    takes(ask: SettingAsk): void {
      this.asked.push(ask);
      if (ask.value === undefined) return;
      const own = kept.get(ask.id);
      if (own?.here === true && ask.n <= (own.n ?? -1)) return said(ask.id, "local");
      const value = typeof ask.value === "number" ? Math.min(ask.value, top) : ask.value;
      kept.set(ask.id, { value, n: ask.n, here: false });
      said(ask.id, value === ask.value ? "applied" : "clamped");
    },
    turned(id: string, value: SettingValue): void {
      kept.set(id, { ...kept.get(id), value, here: true });
      said(id, "local");
    },
    connects(): void {
      for (const [id, { here }] of kept) said(id, here ? "local" : "applied");
    },
  };
}

function home(first: DeviceManifest = manifest([VOLUME, GREETS, SPEED, COLOUR]), records: DeviceSettingRecord[] = [], top?: number) {
  let device = { id: "hall", handle: "hall", name: "Hall", parts: [], manifests: [] } as unknown as DeviceRecord;
  let texts: { approved: string; waiting: string | null } = { approved: canonicalJson(first), waiting: null };
  let unread: { digest: string; part?: string }[] = [];
  let changed: (event: { kind: "changed" | "removed"; device: DeviceRecord }) => void = () => undefined;
  const timers = new Map<object, { run: () => void; ms: number }>();
  const time: DeviceTime = {
    ...REAL_DEVICE_TIME,
    setTimeout: (run, ms) => {
      const timer = {};
      timers.set(timer, { run, ms });
      return timer;
    },
    clearTimeout: (timer) => void (timer !== undefined && timers.delete(timer)),
  };
  const settings = deviceSettings({
    registry: {
      get: (id: string) => (id === "hall" ? device : undefined),
      manifests: async () => [{ part: null, ...texts }],
      named: () => unread,
      onChange: (listener: typeof changed) => {
        changed = listener;
        return () => undefined;
      },
    } as never,
    kept: {
      list: async () => records,
      put: async (record) => {
        const at = records.findIndex(({ id, board }) => id === record.id && board === record.board);
        records.splice(at < 0 ? records.length : at, at < 0 ? 0 : 1, record);
        return record;
      },
    },
    now: () => AT,
    log: (message) => {
      throw new Error(message);
    },
    time,
  });
  const taken: Promise<boolean>[] = [];
  const board = program((applied) => void taken.push(settings.said("hall", null, applied)), top);
  /** Until nothing is being sent, said or kept any more. */
  const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
    await Promise.all(taken);
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  };
  return {
    settings,
    board,
    settled,
    device: () => device,
    record: (id = "volume") => records.find((one) => one.id === id),
    /** Its firmware says something else of itself, which a person has approved or not. */
    describes: (next: DeviceManifest, approved: boolean) => {
      texts = approved ? { approved: canonicalJson(next), waiting: null } : { ...texts, waiting: canonicalJson(next) };
      device = { ...device };
      changed({ kind: "changed", device });
    },
    /** Its firmware names a manifest whose text nobody has seen, or again the one that was approved. */
    names: (digest?: string) => {
      unread = digest === undefined ? [] : [{ digest }];
      device = { ...device };
      changed({ kind: "changed", device });
    },
    /** It is taken out, and another let in under its name. */
    replaced: () => {
      records.length = 0;
      board.kept.clear();
      board.kept.set("volume", { value: 60, here: false });
      device = { ...device };
      changed({ kind: "changed", device });
    },
    connects: async (): Promise<() => void> => {
      const leaves = settings.watch("hall", (ask) => {
        board.takes(ask);
        return true;
      });
      board.connects();
      await settled();
      return leaves;
    },
    passes: async (ms: number) => {
      for (const [timer, { run, ms: after }] of [...timers]) {
        if (after > ms) continue;
        timers.delete(timer);
        run();
      }
      await settled();
    },
    wants: (value: SettingValue, id = "volume") => settings.want(device, [{ board: null, id, value }]),
  };
}

describe("a device's settings", () => {
  it("takes what was chosen while it was away, once it is back, and only that", async () => {
    const { settings, board, settled, wants, connects, record, device } = home();
    expect(await wants(30)).toEqual([{ how: "later" }]);
    expect(await wants(40)).toEqual([{ how: "later" }]);
    expect((await settings.shown(device())).connected).toBe(false);
    expect((await settings.shown(device())).settings[0]).toMatchObject({ id: "volume", wanted: 40, waits: true });
    await connects();
    expect(board.asked.map(({ value, n }) => [value, n])).toEqual([[40, 2]]);
    expect(record()).toMatchObject({ wanted: 40, n: 2, said: { value: 40, status: "applied", n: 2, at: AT } });
    expect((await settings.shown(device())).settings[0]).toMatchObject({ wanted: 40, waits: false });
    // It connects again, and has it.
    await connects();
    await settled();
    expect(record()).toMatchObject({ n: 2, wanted: 40 });
    expect(board.kept.get("volume")).toEqual({ value: 40, n: 2, here: false });
  });

  it("is answered with what is in force: the value, or the nearest that the device allows", async () => {
    const { wants, connects, record, board } = home(undefined, [], 80);
    await connects();
    expect(await wants(20)).toEqual([{ how: "said", value: 20, status: "applied" }]);
    expect(await wants(95)).toEqual([{ how: "said", value: 80, status: "clamped" }]);
    expect(record()).toMatchObject({ wanted: 95, said: { value: 80, status: "clamped" } });
    // What is in force already is not asked for again.
    const asked = board.asked.length;
    expect(await wants(80)).toEqual([{ how: "said", value: 80, status: "clamped" }]);
    expect(board.asked).toHaveLength(asked);
  });

  it("wants what was chosen at the device, also while it was away", async () => {
    const { wants, connects, record, board, settled } = home();
    const leaves = await connects();
    await wants(20);
    board.turned("volume", 70);
    await settled();
    expect(record()).toMatchObject({ wanted: 70, n: 1, said: { value: 70, status: "local" } });

    leaves();
    board.turned("volume", 90);
    await connects();
    expect(record()).toMatchObject({ wanted: 90, n: 1 });
    expect(board.kept.get("volume")).toMatchObject({ value: 90 });
  });

  it("holds to what was chosen here after it was turned there, and before the device was heard of again", async () => {
    const { wants, connects, record, board } = home();
    const leaves = await connects();
    await wants(20);
    leaves();
    board.turned("volume", 90);
    expect(await wants(50)).toEqual([{ how: "later" }]);
    await connects();
    expect(board.kept.get("volume")).toEqual({ value: 50, n: 2, here: false });
    expect(record()).toMatchObject({ wanted: 50, said: { value: 50, status: "applied" } });
  });

  it("asks a pinned one again once it is let go of, and no one that is not", async () => {
    const { settings, connects, record, board, settled, passes, device } = home();
    await connects();
    await settings.change(device(), { setting: "volume", value: 30, pinned: true });
    for (const value of [50, 70]) board.turned("volume", value);
    await settled();
    // A knob that is being turned is let be.
    expect(board.kept.get("volume")).toMatchObject({ value: 70, here: true });
    expect(record()).toMatchObject({ wanted: 30, pinned: true, said: { value: 70, status: "local" } });
    await passes(2_000);
    expect(board.kept.get("volume")).toEqual({ value: 30, n: 2, here: false });

    await settings.change(device(), { setting: "volume", pinned: false });
    board.turned("volume", 80);
    await settled();
    await passes(2_000);
    expect(record()).toMatchObject({ wanted: 80, pinned: false });
  });

  it("asks above the device's own count when the server was set up again and starts from none", async () => {
    const { wants, connects, record, board } = home();
    board.kept.set("volume", { value: 70, n: 41, here: true });
    await connects();
    expect(record()).toMatchObject({ n: 41, wanted: 70 });
    // The same where the device says so only as it is asked.
    const late = home();
    await late.connects();
    late.board.kept.set("volume", { value: 70, n: 41, here: true });
    expect(await late.wants(10)).toEqual([{ how: "said", value: 10, status: "applied" }]);
    expect(late.board.asked.map(({ n }) => n)).toEqual([1, 42]);
    expect(await wants(20)).toEqual([{ how: "said", value: 20, status: "applied" }]);
    expect(board.kept.get("volume")).toEqual({ value: 20, n: 42, here: false });
  });

  it("does not wait for ever for one that says nothing", async () => {
    const { settings, wants, settled, passes, device } = home();
    settings.watch("hall", () => true);
    const asked = wants(20);
    await settled();
    await passes(SETTING_WAIT_MS);
    expect(await asked).toEqual([{ how: "unanswered" }]);
    expect((await settings.shown(device())).settings[0]).toMatchObject({ wanted: 20, waits: true });
  });

  it("takes nothing of a setting that nobody approved, or of a kind it cannot be, and what it said once they do", async () => {
    const { settings, connects, record, describes, settled, device } = home(manifest([GREETS]));
    await connects();
    expect(record()).toBeUndefined();
    expect(await settings.said("hall", null, { id: "greets", value: 3, status: "applied" })).toBe(false);
    expect(await settings.said("nobody", null, { id: "greets", value: true, status: "applied" })).toBe(false);
    describes(manifest([GREETS, VOLUME]), true);
    await settled();
    expect(record()).toMatchObject({ said: { value: 60, status: "applied" } });
    expect((await settings.shown(device())).settings.map(({ id }) => id)).toEqual(["greets", "volume"]);
  });

  it("is sent nothing while it is not known what its firmware says of itself, and what was chosen once it is", async () => {
    const { connects, board, names, settled, wants, settings, device } = home();
    const leaves = await connects();
    leaves();
    await wants(20);
    names("5e".repeat(32));
    await connects();
    expect(board.asked).toEqual([]);
    expect((await settings.shown(device())).settings[0]).toMatchObject({ held: true });
    await expect(wants(30)).rejects.toMatchObject({ code: "CONFLICT" });
    names();
    await settled();
    expect(board.asked.map(({ value }) => value)).toEqual([20]);
    expect(board.kept.get("volume")).toMatchObject({ value: 20 });
  });

  it("looks again at the level as it changes a value, and takes back what it may not send any more", async () => {
    const { settings, connects, board, device, wants, settled, record } = home();
    await connects();
    await wants(20);
    const raised = settings.change(device(), { setting: "volume", level: "safety" });
    await expect(settings.change(device(), { setting: "volume", value: 10 })).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await raised;
    await settled();
    expect(board.asked.map(({ value, n }) => [value, n])).toEqual([
      [20, 1],
      [undefined, 1],
    ]);
    expect(record()).toMatchObject({ level: "safety", n: 1 });
    // All of them, or none.
    const both = [
      { board: null, id: "colour", value: "cold" },
      { board: null, id: "volume", value: 30 },
    ];
    await expect(settings.want(device(), both)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(record("colour")?.wanted).toBeUndefined();
  });

  it("leaves a knob alone on a board that was never set from here, and keeps the later choice of two under one count", async () => {
    const { settings, connects, board, settled, record } = home();
    await connects();
    for (const value of [40, 50]) board.turned("volume", value);
    await settled();
    expect(board.asked).toEqual([]);
    expect(board.kept.get("volume")).toEqual({ value: 50, here: true });
    expect(record()).toMatchObject({ wanted: 50, n: 0 });
    // It took what was asked, and was turned before it was heard: only the last was passed on.
    const late = home();
    late.settings.watch("hall", () => true);
    const asked = late.wants(30);
    await late.settled();
    expect(await late.settings.said("hall", null, { id: "volume", value: 55, status: "local", n: 1 })).toBe(true);
    expect(await asked).toEqual([{ how: "said", value: 55, status: "local" }]);
    expect(late.record()).toMatchObject({ wanted: 55, n: 1 });
    // One that has miscounted leaves room for what is chosen next.
    expect(await settings.said("hall", null, { id: "volume", value: 1, status: "applied", n: 2 ** 32 - 1 })).toBe(false);
  });

  it("sends another board under the same name what is chosen for it first", async () => {
    const { connects, board, replaced, settled, wants } = home();
    await connects();
    await wants(40);
    replaced();
    await settled();
    expect(await wants(40)).toEqual([{ how: "said", value: 40, status: "applied" }]);
    expect(board.kept.get("volume")).toMatchObject({ value: 40, n: 1 });
  });

  it("is let be while firmware that makes something else of it waits to be approved", async () => {
    const { settings, connects, board, describes, settled, device, wants } = home();
    const leaves = await connects();
    leaves();
    await wants(20);
    describes(manifest([{ ...VOLUME, max: 10, default: 5 } as ManifestSetting, GREETS]), false);
    await connects();
    expect(board.asked).toEqual([]);
    await expect(settings.change(device(), { setting: "volume", value: 30 })).rejects.toMatchObject({ code: "CONFLICT" });
    // Approved, it does not take what was wanted of the one before.
    describes(manifest([{ ...VOLUME, max: 10, default: 5 } as ManifestSetting, GREETS]), true);
    await settled();
    expect(board.asked).toEqual([]);
  });

  it("is changed by a person within what it takes, and never from afar where it keeps somebody safe or unseen", async () => {
    const mover = manifest([VOLUME, GREETS, SPEED, { ...GREETS, id: "camera_on", level: "preference" } as ManifestSetting], {
      moves: { kind: "base", goals: ["move"] },
    });
    const { settings, connects, board, device, record, settled } = home(mover);
    await connects();
    const refuses = async (asked: Parameters<typeof settings.change>[1], code: string) =>
      await expect(settings.change(device(), asked)).rejects.toMatchObject({ code });
    for (const value of [101, 1.5, "loud", true]) await refuses({ setting: "volume", value }, "INVALID_INPUT");
    await refuses({ setting: "bass", value: 1 }, "NOT_FOUND");
    for (const setting of ["max_speed", "camera_on"]) {
      const value = setting === "max_speed" ? 0.1 : false;
      await refuses({ setting, value }, "NOT_AUTHORIZED");
      await refuses({ setting, pinned: true }, "NOT_AUTHORIZED");
      await refuses({ setting, level: "preference" }, "INVALID_INPUT");
    }
    // Held to more than its maker says, it is no more to be changed, nor is what was wanted of it sent.
    await settings.change(device(), { setting: "volume", level: "safety" });
    await refuses({ setting: "volume", value: 10 }, "NOT_AUTHORIZED");
    board.turned("volume", 75);
    await settled();
    expect(record()).toMatchObject({ level: "safety", said: { value: 75 } });
    expect(record()?.wanted).toBeUndefined();
    expect(await settings.loudness(device(), { step: 1 })).toBeUndefined();
    expect(board.asked).toEqual([]);
    await settings.change(device(), { setting: "volume", level: "preference", value: 10 });
    expect(record()?.level).toBeUndefined();
    expect(board.kept.get("volume")).toMatchObject({ value: 10 });
  });

  it("makes a speaker louder by a tenth, twice where that is said twice, and as loud as said", async () => {
    const speaker = manifest([], { speaks: { rateHz: 16_000, duplex: "half", volume: { min: 0, max: 100 } } });
    const { settings, connects, board, settled, device, describes } = home(speaker, [], 85);
    expect(await settings.loudness(device(), { step: 1 })).toBeUndefined();
    await connects();
    const twice = [settings.loudness(device(), { step: 1 }), settings.loudness(device(), { step: 1 })];
    expect(await Promise.all(twice)).toEqual([{ level: 7 }, { level: 8 }]);
    expect(board.kept.get("volume")?.value).toBe(80);
    // It says how loud it is, and not how loud it was to be.
    expect(await settings.loudness(device(), { level: 10 })).toEqual({ level: 9 });
    expect(await settings.loudness(device(), { level: 3 })).toEqual({ level: 3 });
    expect(board.kept.get("volume")?.value).toBe(30);
    for (let turn = 0; turn < 5; turn += 1) await settings.loudness(device(), { step: -1 });
    await settled();
    expect(board.kept.get("volume")?.value).toBe(0);
    describes(manifest([GREETS]), true);
    await settled();
    expect(await settings.loudness(device(), { step: 1 })).toBeUndefined();
    // Nobody who stands there waits long for one that says nothing.
    const silent = home(speaker);
    silent.settings.watch("hall", () => true);
    const said = silent.settings.loudness(silent.device(), { step: 1 });
    await silent.settled();
    await silent.passes(LOUDNESS_WAIT_MS);
    expect(await said).toEqual({});
  });

  it("asks which board is meant where several have it", async () => {
    const boards = ["ear", "shelf"];
    const device = { id: "hall", handle: "hall", parts: boards.map((part) => ({ part })), manifests: [] } as unknown as DeviceRecord;
    const { settings } = home();
    const two = deviceSettings({
      registry: {
        get: () => device,
        manifests: async () => boards.map((part) => ({ part, approved: canonicalJson(manifest([VOLUME])), waiting: null })),
        named: () => [],
        onChange: () => () => undefined,
      } as never,
      kept: { list: async () => [], put: async (record) => record },
      now: () => AT,
      log: () => undefined,
    });
    expect(settings).toBeDefined();
    await expect(two.change(device, { setting: "volume", value: 5 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(two.change(device, { setting: "volume", board: "roof", value: 5 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await two.change(device, { setting: "volume", board: "shelf", value: 5 });
  });
});

describe("what a manifest declares can be set", () => {
  it("is never less strict than its name says, nor than its maker", () => {
    const levels = (of: DeviceManifest) => settingsIn(of).map(({ setting, leastLevel }) => [setting.id, leastLevel]);
    const named = (id: string, level: ManifestSetting["level"] = "preference") => ({ ...GREETS, id, level }) as ManifestSetting;
    const settings = [named("mic_on"), named("estop_first"), named("max_speed"), named("glow", "behaviour"), named("mimic")];
    expect(levels(manifest(settings))).toEqual([
      ["mic_on", "private"],
      ["estop_first", "safety"],
      ["max_speed", "preference"],
      ["glow", "behaviour"],
      ["mimic", "preference"],
    ]);
    const heard = ["mic2_on", "camera1", "cam0_on", "cameras_on", "microphones_on", "unmute", "listening", "records", "video_on"];
    for (const id of heard) expect(levels(manifest([named(id)]))).toEqual([[id, "private"]]);
    expect(levels(manifest([named("estop1"), named("forces")])).map(([, level]) => level)).toEqual(["safety", "safety"]);
    const moves = [{ name: "turn", description: "Turns.", inputSchema: { type: "object" }, exec: { class: "move" } }];
    expect(levels({ ...manifest([named("max_speed")]), tools: moves } as unknown as DeviceManifest)).toEqual([["max_speed", "safety"]]);
    // A head tells the base how fast to be as well as the base does.
    const base = { ...manifest([]), tools: moves } as unknown as DeviceManifest;
    const approved = new Map([
      ["base", base],
      ["head", manifest([named("max_speed")])],
    ]);
    const robot = { parts: [{ part: "base" }, { part: "head" }] } as never;
    expect(settingsOf({ device: robot, approved })).toMatchObject([{ board: "head", leastLevel: "safety" }]);
  });

  it("takes a value of its kind, in its range and on its step", () => {
    const step = { id: "warmth", type: "number", min: 0, max: 1, step: 0.1 } as const;
    expect([0, 0.3, 0.7, 1].map((value) => takesValue(step, value))).toEqual([true, true, true, true]);
    expect([0.25, 1.1, "0.3", true, Number.NaN].map((value) => takesValue(step, value))).toEqual([false, false, false, false, false]);
    expect(["warm", "hot", 1].map((value) => takesValue(COLOUR, value))).toEqual([true, false, false]);
  });
});
