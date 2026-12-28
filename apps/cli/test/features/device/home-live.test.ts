import type { DeviceSeen } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createHomeLive, type LiveSensor } from "../../../src/features/device/home-live.js";
import type { Refresher } from "../../../src/features/device/home-part.js";
import { createReads } from "../../../src/features/device/reads.js";

/** Which readings are measured again, and when: while they are looked at, and for whoever asks. Every clock by hand. */

const START = Date.parse("2026-12-28T10:00:00.000Z");
const GLASS = {};

/** A balcony stick that measures warmth and damp with one tool, a pot that has its own, and a home system's kitchen that has none. */
function setUp() {
  const clock = { ms: 0 };
  const waits = new Set<{ readonly at: number; readonly act: () => void }>();
  const after = (ms: number, act: () => void) => {
    const wait = { at: clock.ms + ms, act };
    waits.add(wait);
    return wait;
  };
  const settled = async (): Promise<void> => await new Promise((resolve) => void setImmediate(resolve));
  const pass = async (ms: number): Promise<void> => {
    const until = clock.ms + ms;
    for (;;) {
      await settled();
      const [next] = [...waits].filter(({ at }) => at <= until).sort((one, other) => one.at - other.at);
      if (next === undefined) break;
      waits.delete(next);
      clock.ms = Math.max(clock.ms, next.at);
      next.act();
    }
    clock.ms = until;
  };
  const now = (): number => START + clock.ms;

  const heard = new Map<string, number>();
  const sensors = {
    Balcony: ["device:stick/warm", "device:stick/damp"],
    Hall: ["device:pot/soil"],
    Kitchen: ["ha:sensor.kitchen"],
  } as const;
  type Room = keyof typeof sensors;
  const sensorOf = (sensor: string): LiveSensor => ({ sensor, is: "temperature", heardAt: heard.get(sensor) });
  const tools = new Map<string, Refresher>(
    [...sensors.Balcony, ...sensors.Hall].map((sensor) => {
      const deviceId = sensor.startsWith("device:stick") ? "stick" : "pot";
      return [sensor, { deviceId, board: null, tool: `${deviceId}_now`, maxMs: 5_000 }];
    }),
  );
  /** How long each device takes to measure, how that ends, and how long after that its readings come. */
  const takes = { ms: 1_000, outcome: "done" as "done" | "failed", lateMs: 0 };
  const calls: { readonly deviceId: string; readonly at: number }[] = [];
  /** A board does one thing at a time; of what is refused nothing is measured. */
  const busy = { boards: new Set<string>(), refused: 0 };
  const may = { rooms: new Set<string>(["Balcony", "Hall", "Kitchen"]) };
  const broken = new Set<string>();
  const missed: string[] = [];
  const live = createHomeLive({
    reads: createReads({
      now: () => new Date(now()).toISOString(),
      after: (ms, act) => {
        const wait = after(ms, act);
        return () => void waits.delete(wait);
      },
    }),
    lookedAt: (_deviceId, _workspaceId, looks) =>
      looks.flatMap(({ room }) => (may.rooms.has(room) ? sensors[room as Room].map(sensorOf) : [])),
    heardAt: ({ sensor }) => heard.get(sensor),
    refresherOf: async (sensor) => {
      if (broken.has(sensor)) throw new Error("the store is closed");
      return tools.get(sensor);
    },
    missed: (sensor) => void missed.push(sensor),
    call: async ({ deviceId }) => {
      if (busy.boards.has(deviceId)) {
        busy.refused += 1;
        return { how: "refused", refused: "busy" };
      }
      busy.boards.add(deviceId);
      calls.push({ deviceId, at: clock.ms });
      const { outcome, lateMs, ms } = takes;
      await new Promise<void>((resolve) => void after(ms, resolve));
      busy.boards.delete(deviceId);
      const come = (): void => {
        for (const [sensor, one] of tools) if (one.deviceId === deviceId) heard.set(sensor, now());
      };
      if (outcome === "done") after(lateMs, come);
      return { how: "ended", outcome } as never;
    },
    now,
    time: {
      setTimeout: (act, ms) => after(ms, act) as never,
      clearTimeout: (timer) => void waits.delete(timer as never),
    },
  });
  const looks = (light: DeviceSeen["light"], ...rooms: readonly Room[]): void =>
    live.seen({ things: [], light, ...(rooms.length === 0 ? {} : { home: rooms.map((room) => ({ room })) }) }, GLASS);
  const asks = async (...rooms: readonly Room[]): Promise<{ readonly over: () => boolean }> => {
    let isOver = false;
    void live.fresh(rooms.flatMap((room) => sensors[room].map(sensorOf))).then(() => (isOver = true));
    await settled();
    return { over: () => isOver };
  };
  return {
    live,
    looks,
    asks,
    pass,
    calls,
    takes,
    heard,
    now,
    tools,
    busy,
    may,
    broken,
    missed,
    settled,
    at: () => calls.map(({ at }) => at),
  };
}

describe("a reading that somebody looks at", () => {
  it("is measured at once and every half a minute, by one call for all that its device measures, until they leave", async () => {
    const { live, looks, pass, calls, at } = setUp();
    live.watch("panel", "default", GLASS);
    looks("lit", "Balcony");
    await pass(63_000);
    expect(calls.map(({ deviceId }) => deviceId)).toEqual(["stick", "stick", "stick"]);
    // Half a minute from when the one before was over, which took a second.
    expect(at()).toEqual([0, 31_000, 62_000]);
    looks("lit");
    await pass(120_000);
    expect(calls).toHaveLength(3);
  });

  it("is measured for nobody: neither on glass that has dimmed, nor once that is gone", async () => {
    const { live, looks, pass, calls } = setUp();
    const gone = live.watch("panel", "default", GLASS);
    looks("dimmed", "Balcony");
    await pass(60_000);
    expect(calls).toHaveLength(0);
    looks("lit", "Balcony");
    await pass(5_000);
    expect(calls).toHaveLength(1);
    gone();
    await pass(120_000);
    // What a glass says that is not there is of nobody.
    looks("lit", "Balcony");
    await pass(120_000);
    expect(calls).toHaveLength(1);
  });

  it("of a room with no such tool is left as it comes, and a tool that nobody approves any more is not used", async () => {
    const { live, looks, pass, calls, tools } = setUp();
    live.watch("panel", "default", GLASS);
    looks("lit", "Kitchen");
    await pass(60_000);
    expect(calls).toHaveLength(0);
    looks("lit", "Hall");
    await pass(2_000);
    expect(calls).toHaveLength(1);
    tools.clear();
    await pass(120_000);
    expect(calls).toHaveLength(1);
  });

  it("of a device that does not answer is tried again, and holds up no other", async () => {
    const { live, looks, pass, calls, takes } = setUp();
    live.watch("panel", "default", GLASS);
    takes.outcome = "failed";
    looks("lit", "Balcony", "Hall");
    await pass(32_000);
    expect(calls.map(({ deviceId }) => deviceId).sort()).toEqual(["pot", "pot", "stick", "stick"]);
  });
});

describe("what is looked at while something changes", () => {
  it("is measured by what the device may show then, taken back or given", async () => {
    const { live, looks, pass, calls, may } = setUp();
    live.watch("panel", "default", GLASS);
    looks("lit", "Balcony", "Hall");
    await pass(2_000);
    may.rooms.delete("Balcony");
    await pass(50_000);
    expect(calls.map(({ deviceId }) => deviceId).sort()).toEqual(["pot", "pot", "stick"]);
    may.rooms.add("Balcony");
    await pass(12_000);
    expect(calls.filter(({ deviceId }) => deviceId === "stick")).toHaveLength(2);
  });

  it("is measured once in ten seconds, however often somebody turns to it", async () => {
    const { live, looks, pass, calls, heard, now } = setUp();
    live.watch("panel", "default", GLASS);
    for (let i = 0; i < 9; i += 1) {
      looks("lit", "Balcony");
      await pass(500);
      looks("lit");
      await pass(500);
    }
    expect(calls).toHaveLength(1);
    // Nor where it was only just sent.
    heard.set("device:pot/soil", now());
    looks("lit", "Hall");
    await pass(1_000);
    expect(calls).toHaveLength(1);
  });

  it("leaves the last room, though it is not known what measures the next", async () => {
    const { live, looks, asks, pass, calls, broken, missed } = setUp();
    live.watch("panel", "default", GLASS);
    looks("lit", "Balcony");
    await pass(2_000);
    broken.add("device:pot/soil");
    looks("lit", "Hall");
    await pass(40_000);
    expect(calls).toHaveLength(1);
    expect(missed).toContain("device:pot/soil");
    // And whoever asks is told what there is.
    expect((await asks("Hall")).over()).toBe(true);
    broken.clear();
    await pass(31_000);
    expect(calls.at(-1)?.deviceId).toBe("pot");
  });
});

describe("a board that does one thing at a time", () => {
  it("measures with one tool after another", async () => {
    const { asks, pass, calls, tools, busy } = setUp();
    tools.set("device:stick/damp", { deviceId: "stick", board: null, tool: "stick_damp", maxMs: 5_000 });
    const asked = await asks("Balcony");
    await pass(2_200);
    expect([asked.over(), calls.length, busy.refused]).toEqual([true, 2, 0]);
  });

  it("is asked again where it is busy with something else, and not for ever", async () => {
    const { live, pass, calls, busy, settled } = setUp();
    busy.boards.add("stick");
    const one = { deviceId: "stick", board: null, tool: "stick_now", maxMs: 5_000 };
    const ends: unknown[] = [];
    void live.call(one).then((end) => ends.push(end));
    await pass(900);
    busy.boards.delete("stick");
    await pass(2_000);
    expect([calls.length, ends]).toEqual([1, [{ how: "ended", outcome: "done" }]]);
    busy.boards.add("stick");
    void live.call(one).then((end) => ends.push(end));
    await pass(10_000);
    await settled();
    expect(ends[1]).toEqual({ how: "refused", refused: "busy" });
  });
});

describe("a reading that somebody asks for", () => {
  it("is measured where it is older than a minute, and waited for until it is here", async () => {
    const { asks, pass, calls, heard, now, takes } = setUp();
    takes.lateMs = 300;
    heard.set("device:stick/warm", now());
    heard.set("device:stick/damp", now());
    await pass(60_000);
    expect((await asks("Balcony", "Kitchen")).over()).toBe(true);
    expect(calls).toHaveLength(0);
    await pass(1);
    const asked = await asks("Balcony");
    await pass(1_200);
    expect(asked.over()).toBe(false);
    await pass(200);
    expect([asked.over(), calls.length]).toEqual([true, 1]);
  });

  it("is not waited for longer than somebody waits for an answer", async () => {
    const { asks, pass, takes } = setUp();
    takes.ms = 20_000;
    const asked = await asks("Balcony");
    await pass(7_900);
    expect(asked.over()).toBe(false);
    await pass(200);
    expect(asked.over()).toBe(true);
  });

  it("is told as it was where its device fails, and is one measurement with the page that is open", async () => {
    const { live, looks, asks, pass, calls, takes } = setUp();
    takes.outcome = "failed";
    live.watch("panel", "default", GLASS);
    looks("lit", "Balcony");
    const asked = await asks("Balcony");
    await pass(1_100);
    expect([asked.over(), calls.length]).toEqual([true, 1]);
  });
});
