import { canonicalJson, type AsyncPersistenceRepositories } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import type { LastReport } from "@tavi/sensors";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { approvedOf } from "../../../src/features/device/declared.js";
import { lastValues } from "../../../src/features/device/last-values.js";
import type { DeviceRegistry } from "../../../src/features/device/registry.js";
import { withDevices } from "../../support/named-devices.js";

/** What a device that comes and goes last measured, kept in the database of a home. */

const directories = temporaryDirectories({ prefix: "tavi-last-" });
afterEach(() => directories.cleanup());

const NOON = Date.parse("2126-12-25T12:00:00.000Z");
const at = (ms: number): string => new Date(NOON + ms).toISOString();
const FUEL = { id: "car.fuel", quantity: "fuelPct", unit: "%" };
const car = (more: object = {}, mode = "comes"): string =>
  canonicalJson({
    manifest: 1,
    device: { model: "car-reader" },
    capabilities: { reach: { mode } },
    readings: [FUEL, { id: "cabin", quantity: "temperatureC", unit: "Cel" }],
    ...more,
  });
const said = (kind: string, data: Record<string, unknown>, ageMs = 0, source = "device:car"): LastReport => ({
  source,
  kind,
  data,
  ageMs,
  holds: ageMs < 60_000,
});
const fuel = (value: number, ageMs = 0): LastReport => said("device.reading", { reading: "car.fuel", value }, ageMs);
const KEPT_FUEL = { board: null, kind: "device.reading", name: "car.fuel", quantity: "fuelPct", unit: "%", value: 41 };
const TOKEN = "3f".repeat(32);

async function approve(registry: DeviceRegistry, text: string, board: string | null = null): Promise<void> {
  await registry.describe("car", board, text);
  await registry.approve("car", board, sha256Hex(text));
}
/** An owner's keeper over the devices of a home, whose clock and timers the test moves. */
function keeper(registry: DeviceRegistry, repositories: AsyncPersistenceRepositories) {
  const state = { nowMs: 0, heard: [] as LastReport[], timers: [] as (() => void)[], warned: [] as string[] };
  const keeps = lastValues({
    registry,
    kept: repositories.deviceLast,
    heard: () => state.heard,
    now: () => at(state.nowMs),
    warn: (message) => void state.warned.push(message),
    time: { setTimeout: (run) => ({ unref: () => state.timers.push(run) }), clearTimeout: () => void state.timers.splice(0) },
  });
  const read = async () => {
    const device = registry.get("car");
    if (device === undefined) throw new Error("no car");
    return await keeps.withKept({ device, last: state.heard, approved: await approvedOf(registry, device) });
  };
  return { state, keeps, read, stored: async () => await repositories.deviceLast.list("car") };
}
const withCar = async (
  text: string,
  work: (
    one: ReturnType<typeof keeper> & { readonly registry: DeviceRegistry; readonly restarted: () => ReturnType<typeof keeper> },
  ) => Promise<void>,
  /** The one that joined over the network, or none: the device is one thing. */
  board: string | null = null,
): Promise<void> =>
  await withDevices(directories.create(), async (registry, repositories) => {
    await registry.add("car");
    if (board !== null) await registry.admit("car", board, TOKEN);
    await approve(registry, text, board);
    await work({ ...keeper(registry, repositories), registry, restarted: () => keeper(registry, repositories) });
  });

describe.each([
  ["a device that is one thing", null, "device:car"],
  ["a board that joined over the network", "reader", "device:car/reader"],
])("what %s last measured", (_what, board, source) => {
  const from = (kind: string, data: Record<string, unknown>, ageMs = 0): LastReport => said(kind, data, ageMs, source);
  const cabinAt = (value: number): LastReport => from("env.reading", { quantity: "temperatureC", value });
  const kept = { ...KEPT_FUEL, board };

  it("is written once a minute at the most, and read after a restart with how old it is by then", async () => {
    await withCar(
      car(),
      async ({ state, keeps, stored, restarted }) => {
        state.heard = [from("device.reading", { reading: "car.fuel", value: 41 }, 5_000), cabinAt(21), from("presence.entered", {})];
        keeps.said("car");
        keeps.said("car");
        expect(state.timers).toHaveLength(1);
        expect(await stored()).toEqual([]);
        state.timers[0]?.();
        await expect.poll(stored).toHaveLength(2);
        const cabin = { board, kind: "env.reading", name: "temperatureC", quantity: null, unit: null, value: 21 };
        expect(await stored()).toEqual(
          expect.arrayContaining([
            { ...kept, at: at(-5_000) },
            { ...cabin, at: at(0) },
          ]),
        );
        await keeps.stop();

        const next = restarted();
        next.state.nowMs = 86_400_000;
        next.state.heard = [cabinAt(3)];
        // What it says now goes before what is kept.
        expect(await next.read()).toEqual([
          ...next.state.heard,
          { ...from("device.reading", { reading: "car.fuel", value: 41 }, 86_405_000), holds: false },
        ]);
        next.keeps.said("car");
        await next.keeps.stop();
        expect(await stored()).toEqual(
          expect.arrayContaining([
            { ...kept, at: at(-5_000) },
            { ...cabin, value: 3, at: at(86_400_000) },
          ]),
        );
      },
      board,
    );
  });

  it("is written as the device goes and as the owner stops", async () => {
    await withCar(
      car(),
      async ({ state, keeps, stored }) => {
        state.heard = [from("device.reading", { reading: "car.fuel", value: 41 })];
        keeps.said("car");
        keeps.went("car");
        await expect.poll(stored).toEqual([{ ...kept, at: at(0) }]);
        state.nowMs = 60_000;
        state.heard = [from("device.reading", { reading: "car.fuel", value: 40 })];
        keeps.said("car");
        await keeps.stop();
        expect(await stored()).toEqual([{ ...kept, value: 40, at: at(60_000) }]);
      },
      board,
    );
  });
});

describe("what a device that comes and goes last measured", () => {
  it("is not kept of a board whose place another took before it was written", async () => {
    await withCar(
      car(),
      async ({ registry, state, keeps, stored }) => {
        // By the real clock, as the board's place is.
        state.nowMs = Date.now() - NOON;
        state.heard = [said("device.reading", { reading: "car.fuel", value: 41 }, 0, "device:car/reader")];
        keeps.said("car");
        await expect.poll(() => Date.now() - NOON).toBeGreaterThan(state.nowMs);
        await registry.admit("car", "reader", "4e".repeat(32));
        await keeps.stop();
        expect(await stored()).toEqual([]);
      },
      "reader",
    );
  });

  it("is told by nobody where the clock was ahead as it was written: when it was so is not known", async () => {
    await withCar(car(), async ({ state, keeps, stored, restarted }) => {
      state.nowMs = 2 * 86_400_000;
      state.heard = [fuel(41)];
      keeps.said("car");
      await keeps.stop();
      const late = restarted();
      expect(await stored()).toHaveLength(1);
      expect(await late.read()).toEqual([]);
      // A clock is put back by a moment each time it is set, and that is no reason to lose it.
      late.state.nowMs = state.nowMs - 30_000;
      expect(await late.read()).toMatchObject([{ data: { value: 41 }, ageMs: 0 }]);
      late.state.nowMs = 0;
      late.state.heard = [said("env.reading", { quantity: "temperatureC", value: 3 })];
      late.keeps.said("car");
      await late.keeps.stop();
      expect(await stored()).toMatchObject([{ name: "temperatureC", value: 3, at: at(0) }]);
    });
  });

  it("goes with the unit it was in, though nobody ran as the device was described anew", async () => {
    await withCar(car(), async ({ registry, state, keeps, stored, restarted }) => {
      state.heard = [fuel(41)];
      keeps.said("car");
      await keeps.stop();
      expect(await stored()).toHaveLength(1);
      const litres = { ...FUEL, unit: "L" };
      await approve(registry, car({ readings: [litres] }));
      const next = restarted();
      expect(await next.read()).toEqual([]);
      next.state.heard = [fuel(41)];
      next.keeps.said("car");
      await next.keeps.stop();
      expect(await stored()).toEqual([{ ...KEPT_FUEL, unit: "L", at: at(0) }]);
      await approve(registry, car({ readings: [{ ...litres, quantity: "adblueL" }] }));
      expect(await restarted().read()).toEqual([]);
    });
  });

  it("is of no other device, nor of one whose person wants nothing kept", async () => {
    await withCar(car({}, "always"), async ({ state, keeps, stored, read }) => {
      state.heard = [fuel(41)];
      keeps.said("car");
      await keeps.stop();
      expect(await stored()).toEqual([]);
      expect(await read()).toBe(state.heard);
    });
    await withCar(car(), async ({ registry, state, keeps, stored, restarted }) => {
      state.heard = [fuel(41)];
      keeps.said("car");
      keeps.went("car");
      await expect.poll(stored).toHaveLength(1);
      await registry.away("car", { keepsSaid: false });
      expect(await stored()).toEqual([]);
      keeps.said("car");
      await keeps.stop();
      expect(await stored()).toEqual([]);
      expect(await restarted().read()).toEqual([]);
    });
  });

  it("goes once new firmware makes something else of the reading, or the device stays", async () => {
    await withCar(car(), async ({ registry, state, keeps, stored }) => {
      state.heard = [fuel(41)];
      keeps.said("car");
      keeps.went("car");
      await expect.poll(stored).toHaveLength(1);
      await approve(registry, car({ readings: [{ ...FUEL, id: "car.tank" }] }));
      await expect.poll(stored).toEqual([]);
      await approve(registry, car());
      state.heard = [fuel(39)];
      keeps.said("car");
      keeps.went("car");
      await expect.poll(stored).toHaveLength(1);
      await approve(registry, car({}, "always"));
      await expect.poll(stored).toEqual([]);
      await keeps.stop();
    });
  });

  it("is tried again when it could not be written, and what the device says is read all the same", async () => {
    await withCar(car(), async ({ registry }) => {
      const written: unknown[] = [];
      const timers: (() => void)[] = [];
      let isBroken = true;
      const warned: string[] = [];
      const keeps = lastValues({
        registry,
        kept: {
          list: async () => {
            if (isBroken) throw new Error("the disk is full");
            return [];
          },
          put: async (_device, values) => void written.push(...values),
        },
        heard: () => [fuel(41)],
        now: () => at(0),
        warn: (message) => void warned.push(message),
        time: { setTimeout: (run) => ({ unref: () => timers.push(run) }), clearTimeout: () => void timers.splice(0) },
      });
      const device = registry.get("car");
      if (device === undefined) throw new Error("no car");
      keeps.said("car");
      keeps.went("car");
      const last = [fuel(41)];
      expect(await keeps.withKept({ device, last, approved: await approvedOf(registry, device) })).toBe(last);
      await expect.poll(() => warned).toHaveLength(2);
      // It went and says nothing more, so only the time has it tried again.
      expect(timers).toHaveLength(1);
      timers[0]?.();
      await expect.poll(() => warned).toHaveLength(3);
      isBroken = false;
      expect(timers).toHaveLength(1);
      timers[0]?.();
      await expect.poll(() => written).toEqual([{ ...KEPT_FUEL, at: at(0) }]);
      // One that fails as the owner stops is tried no more.
      isBroken = true;
      keeps.said("car");
      await keeps.stop();
      expect(warned.at(-1)).toBe("what a device last measured could not be kept");
      expect(timers).toEqual([]);
    });
  });
});
