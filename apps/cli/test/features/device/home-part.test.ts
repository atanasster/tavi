import {
  canonicalJson,
  readDeviceManifest,
  type DeviceRecord,
  type DeviceSettingRecord,
  type HardwareReport,
  type HomeSensors,
  type SettingLevel,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { homePart } from "../../../src/features/device/home-part.js";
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

/** A device whose water is so warm, with what is set of it, and a home, all by hand. */
function pool({
  manifest = manifestOf(),
  waiting,
  boards,
  home: named = { rooms: [], sensors: [] } as HomeSensors,
  level = "behaviour" as SettingLevel,
  makes = (value: number): SettingEnd => ({ how: "said", value, status: "applied" }),
}: {
  readonly manifest?: object;
  readonly waiting?: object;
  readonly boards?: readonly string[];
  readonly home?: HomeSensors;
  readonly level?: SettingLevel;
  readonly makes?: (value: number) => SettingEnd;
} = {}) {
  const textOf = (one: object): string => {
    const text = canonicalJson(one as never);
    expect(readDeviceManifest(new TextEncoder().encode(text))).toMatchObject({ ok: true });
    return text;
  };
  const device = { id: "pool", parts: (boards ?? []).map((part) => ({ part })) } as unknown as DeviceRecord;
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
  const set = (value: number): void => {
    ms += 10;
    [inForce, count, saidAt] = [value, count + 1, ms];
  };
  let meanwhile = async (): Promise<void> => {};
  let comes = true;
  const its = homePart({
    registry: {
      get: () => undefined,
      list: () => [],
      show: async () => device,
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
    home: async () => ({ home, reads: true }),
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
    ...{ device, calls, set, shows },
    correct: async (to: number | null, board?: string) =>
      await its.correct(device, { reading: "deep", shows: to, ...(board === undefined ? {} : { board }) }),
    asks: async (asked: object) => await its.home(device, asked as never),
    home: () => home,
    inForce: () => inForce,
    passes: (by: number) => void (ms += by),
    during: (act: () => Promise<void>) => void (meanwhile = act),
    late: (act: () => void) => void (([comes] = [false]), (meanwhile = async () => void setTimeout(act, 0))),
  };
}
const refused = (key: string) => expect.objectContaining({ i18n: expect.objectContaining({ key }) });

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
    const at: HomeSensors = {
      rooms: [{ name: "Attic" }, { name: "Cellar" }],
      sensors: [
        { sensor: deep, is: "temperature", room: "Attic", name: "Mine" },
        { sensor: shallow, is: "temperature", room: "Cellar" },
      ],
    };
    const { asks, home } = pool({ manifest: two, home: at });
    await asks({ action: "room", room: "Attic" });
    expect(home()).toEqual(at);
    await expect(asks({ action: "room", reading: "deep", room: "cellar" })).rejects.toEqual(refused("error.home.roomHas"));
    await asks({ action: "room", reading: "deep", room: "Shed" });
    expect(home()).toEqual({
      rooms: [{ name: "Cellar" }, { name: "Shed" }],
      sensors: [{ ...at.sensors[0], room: "Shed" }, at.sensors[1]],
    });
    await asks({ action: "room", reading: "deep", room: null });
    expect(home().sensors).toEqual([at.sensors[1]]);
    await asks({ action: "room", room: null });
    expect(home()).toEqual({ rooms: [], sensors: [] });
  });

  it("has the first of them in the room it is given, and a room as it is written where there are two alike", async () => {
    const { asks, home } = pool({
      manifest: two,
      home: {
        rooms: [{ name: "Balcony" }, { name: "balcony" }],
        sensors: [
          { sensor: "ha:sensor.a", is: "humidity", room: "Balcony" },
          { sensor: "ha:sensor.b", is: "humidity", room: "balcony" },
        ],
      },
    });
    await asks({ action: "room", room: "balcony" });
    expect(home().sensors.at(-1)).toEqual({ sensor: deep, is: "temperature", room: "balcony" });
  });
});
