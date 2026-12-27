import type { DeviceHome, DeviceRecord, HomeSensors, HomeShow } from "@tavi/contracts";
import { createHomeLedger, homeOf } from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import { createHomeScreens } from "../../../src/features/device/home-screens.js";

const HOME: HomeSensors = {
  rooms: [{ name: "Kitchen" }],
  sensors: [
    { sensor: "ha:sensor.kitchen", is: "temperature", room: "Kitchen" },
    { sensor: "ha:binary_sensor.kitchen", is: "presence", room: "Kitchen" },
    { sensor: "ha:binary_sensor.sink", is: "water", name: "Sink" },
  ],
};
const NOTHING: DeviceHome = { rooms: [], doors: [], alarms: [] };

function setUp(shows: Record<string, HomeShow[]>) {
  const clock = { ms: 1_000_000, wall: Date.parse("2026-12-06T08:00:00.000Z") };
  const ledger = createHomeLedger({ monotonicMs: () => clock.ms, wallMs: () => clock.wall });
  const waits = new Set<{ readonly at: number; readonly act: () => void }>();
  const warned: string[] = [];
  const changed: ((event: { readonly kind: "changed"; readonly device: DeviceRecord }) => void)[] = [];
  const record = (id: string) => (shows[id] === undefined ? undefined : ({ id, shows: shows[id] } as unknown as DeviceRecord));
  const reads = { count: 0, fails: false };
  const screens = createHomeScreens({
    devices: {
      get: record,
      onChange: (listener) => {
        changed.push(listener as never);
        return () => {};
      },
    },
    sensors: async () => {
      reads.count++;
      if (reads.fails) throw new Error("not installed");
      return { ledger, homeOf };
    },
    warn: (message) => void warned.push(message),
    after: (ms, act) => {
      const wait = { at: clock.ms + ms, act };
      waits.add(wait);
      return () => void waits.delete(wait);
    },
  });
  const pass = (ms: number): void => {
    const until = clock.ms + ms;
    for (;;) {
      const next = [...waits].filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      waits.delete(next);
      clock.wall += next.at - clock.ms;
      clock.ms = next.at;
      next.act();
    }
    clock.wall += until - clock.ms;
    clock.ms = until;
  };
  const watch = (id: string, workspaceId = "default") => {
    const got: DeviceHome[] = [];
    return { got, stop: screens.watch(id, workspaceId, (home) => got.push(home)) };
  };
  const show = (id: string, next: HomeShow[]): void => {
    shows[id] = next;
    const device = record(id);
    if (device !== undefined) for (const listener of changed) listener({ kind: "changed", device });
  };
  const loaded = async (): Promise<void> => await new Promise((resolve) => void setImmediate(resolve));
  return { ledger, screens, pass, watch, show, loaded, waits, warned, reads };
}

const wet = (on: boolean) => ({ sensor: "ha:binary_sensor.sink", fact: { is: "water", on }, ageMs: 0 }) as const;

describe("what a device's screen shows of the home", () => {
  it("is what a person turned on for it, and a wet sensor is there within a second", async () => {
    const { ledger, screens, pass, watch, loaded } = setUp({ hall: ["alarms"], desk: [] });
    ledger.heard(wet(false));
    ledger.heard({ sensor: "ha:sensor.kitchen", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    screens.named("default", HOME);
    const [hall, desk] = [watch("hall"), watch("desk")];
    await loaded();
    expect(hall.got).toMatchObject([{ rooms: [], doors: [], alarms: [{ name: "Sink", state: "fine" }] }]);
    expect(desk.got).toEqual([NOTHING]);
    ledger.heard(wet(true));
    // Several sensors that speak at once are one message.
    ledger.heard({ sensor: "ha:sensor.kitchen", fact: { is: "temperature", value: 22 }, ageMs: 0 });
    pass(999);
    expect(hall.got).toHaveLength(2);
    expect(hall.got.at(-1)).toMatchObject({ alarms: [{ state: "alarm" }] });
    expect(JSON.stringify(hall.got)).not.toContain("Kitchen");
    expect(desk.got).toEqual([NOTHING]);
  });

  it("goes at once with the kind that is turned off", async () => {
    const { ledger, screens, watch, show, loaded } = setUp({ hall: ["alarms", "presence"] });
    ledger.heard({ sensor: "ha:binary_sensor.kitchen", fact: { is: "presence", there: true }, ageMs: 0 });
    screens.named("default", HOME);
    const { got } = watch("hall");
    await loaded();
    expect(got.at(-1)?.rooms).toEqual([{ name: "Kitchen", picture: "room", who: "somebody" }]);
    show("hall", ["alarms"]);
    expect(got.at(-1)?.rooms).toEqual([]);
    show("hall", []);
    expect(got.at(-1)).toEqual(NOTHING);
  });

  it("is said to be unheard as time goes by, with nothing said by anyone", async () => {
    const { ledger, screens, pass, watch, loaded } = setUp({ hall: ["alarms"] });
    ledger.heard(wet(false));
    screens.named("default", HOME);
    const { got, stop } = watch("hall");
    await loaded();
    pass(5 * 60 * 60_000);
    expect(got).toHaveLength(1);
    pass(61 * 60_000);
    expect(got).toHaveLength(2);
    expect(got.at(-1)).toMatchObject({ alarms: [{ state: "lost" }] });
    stop();
    pass(60 * 60_000);
    expect(got).toHaveLength(2);
  });

  it("is of the workspace whose home systems are read, and no other's", async () => {
    const { ledger, screens, watch, loaded } = setUp({ hall: ["alarms"] });
    ledger.heard(wet(true));
    screens.named("default", HOME);
    const other = watch("hall", "other");
    await loaded();
    expect(other.got).toEqual([NOTHING]);
  });

  it("reads no sensors while no screen shows any, and tries again where they could not be", async () => {
    const { screens, watch, show, loaded, reads, waits, warned } = setUp({ hall: [] });
    screens.named("default", HOME);
    const { got } = watch("hall");
    await loaded();
    expect(reads.count).toBe(0);
    expect(waits.size).toBe(0);
    reads.fails = true;
    show("hall", ["alarms"]);
    await loaded();
    expect(warned).toEqual(["the home's sensors could not be read for a screen"]);
    reads.fails = false;
    show("hall", ["alarms"]);
    await loaded();
    // Nobody heard it yet: that is not dry.
    expect(got.at(-1)).toEqual({ ...NOTHING, alarms: [{ name: "Sink", is: "water", state: "lost", heard: 0 }] });
  });
});
