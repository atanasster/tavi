import type { InvocationContext } from "@tavi/contracts";
import { createSensorHub } from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import { ToolRegistry } from "@tavi/runtime";

import {
  worldPortOf,
  othersPresent,
  registerSensorsSnapshotTool,
  SENSORS_SNAPSHOT_TOOL_ID,
  seenLine,
  sensorSignalsSource,
  snapshotForModel,
} from "../../../src/features/device/world.js";

const AT = "2026-12-03T10:00:00.000Z";

function hubAt(start = 1_000) {
  let now = start;
  const hub = createSensorHub({ monotonicMs: () => now });
  const observe = (kind: string, data?: Record<string, string | number | boolean>, source = "device:cam0") => {
    const accepted = hub.ingress.accept(
      { eventId: `e${String(now)}${kind}`, source, kind, trust: "device", ...(data === undefined ? {} : { data }) },
      AT,
    );
    if (accepted.ok) hub.world.observe(accepted.observation);
  };
  return { hub, observe, advance: (ms: number) => (now += ms), now: () => now };
}

const settled = async (): Promise<void> => {};

describe("what the sensors say beside the device", () => {
  it("reads presence and the digest for the device's workspace alone, and nothing before a sensor spoke", async () => {
    const { hub, observe } = hubAt();
    let loaded: typeof hub | undefined;
    const port = worldPortOf(
      () => "default",
      () => loaded,
      { any: () => true, told: async () => ({ devices: '"Hall": 21 °C, now.' }), settled },
    );
    expect(port.reading("default")).toBeUndefined();
    // Another workspace has nothing to ask, nor has one with neither a sensor nor a device.
    expect([port.senses("default"), port.senses("other")]).toEqual([true, false]);
    const bare = worldPortOf(
      () => "default",
      () => undefined,
      { any: () => false, told: async () => ({}), settled },
    );
    expect(bare.senses("default")).toBe(false);
    loaded = hub;
    expect(port.reading("default")).toEqual({ presence: "unknown" });
    observe("presence.entered");
    observe("os.mic", { inUse: true }, "os");
    expect(port.reading("default")).toEqual({ presence: "present", micInUse: true });
    expect(port.digest("default")).toBe("Someone is here. They are on a call.");
    expect(port.reading("other")).toBeUndefined();
    expect(port.digest("other")).toBeUndefined();
    const asks = (workspaceId: string) => ({ workspaceId, principalId: "operator", runId: "home" }) as InvocationContext;
    expect(await port.told(asks("default"), true)).toEqual({ devices: '"Hall": 21 °C, now.' });
    expect(await port.told(asks("other"), true)).toEqual({});
  });

  it("reads presence from this computer's idle time when no presence sensor says, and a Focus as busy", () => {
    const { hub, observe } = hubAt();
    const port = worldPortOf(
      () => "default",
      () => hub,
      { any: () => false, told: async () => ({}), settled },
    );
    observe("os.idle", { seconds: 900 }, "os");
    expect(port.reading("default")).toEqual({ presence: "away" });
    observe("os.idle", { seconds: 5 }, "os");
    observe("os.focus", { on: true }, "report");
    expect(port.reading("default")).toEqual({ presence: "present", busy: true });
    // A presence sensor, once it speaks, is believed over the keyboard.
    observe("os.idle", { seconds: 900 }, "os");
    observe("presence.entered");
    expect(port.reading("default")?.presence).toBe("present");
  });

  it("says of which sensors an alarm or an open door that was told may stand still, and of no other", async () => {
    const { hub } = hubAt();
    const source = sensorSignalsSource(() => hub);
    const collected = async () =>
      await source.collect({ workspaceId: "default", principalId: "p", now: AT, timezone: "UTC", signal: new AbortController().signal });
    hub.home.expect([
      { sensor: "device:cellar/floor", is: "water" },
      { sensor: "device:cellar/hatch", is: "contact" },
    ]);
    // Asked before it is known what the home's devices watch, it waits for that.
    let isKnown = (): void => undefined;
    const known = new Promise<void>((resolve) => void (isKnown = resolve));
    const early = sensorSignalsSource(async () => {
      await known;
      return hub;
    }).collect({ workspaceId: "default", principalId: "p", now: AT, timezone: "UTC", signal: new AbortController().signal });
    hub.home.expect([{ sensor: "device:attic/roof", is: "water" }]);
    isKnown();
    expect(await early).toMatchObject({ incomplete: expect.arrayContaining(["sensor:alarm:safety.water:device:attic/roof:"]) as string[] });
    hub.home.forget((sensor) => sensor === "device:attic/roof");
    const alarm = "sensor:alarm:safety.water:device:cellar/floor:";
    const open = "sensor:open:device:cellar/hatch";
    expect(await collected()).toEqual({ signals: [], incomplete: [alarm, open] });
    hub.home.heard({ sensor: "device:cellar/hatch", fact: { is: "contact", open: false }, ageMs: 0 });
    // It sounds, as it did before the owner started again: that one is told, and none that began before is over.
    hub.home.heard({ sensor: "device:cellar/floor", fact: { is: "water", on: true }, ageMs: 0 });
    expect(await collected()).toMatchObject({ signals: [{ key: expect.stringContaining(alarm) as string }], incomplete: [alarm] });
    hub.home.heard({ sensor: "device:cellar/floor", fact: { is: "water", on: false }, ageMs: 0 });
    expect(await collected()).toEqual([]);
  });

  it("raises the world's signals for the heartbeat, and gives the model times as seconds ago", async () => {
    const { hub, observe, advance, now } = hubAt();
    observe("safety.smoke", undefined, "ha:binary_sensor.smoke");
    observe("presence.entered");
    const source = sensorSignalsSource(() => hub);
    const signals = await source.collect({
      workspaceId: "default",
      principalId: "p",
      now: AT,
      timezone: "UTC",
      signal: new AbortController().signal,
    });
    expect(signals).toEqual({
      signals: [
        {
          key: expect.stringMatching(/^sensor:alarm:safety\.smoke:/u) as string,
          hash: "sounding",
          title: "The smoke alarm is sounding",
          at: AT,
          source: "Sensors",
          data: { source: expect.any(String) as string },
        },
      ],
      incomplete: ["sensor:alarm:safety.smoke:ha:binary_sensor.smoke:"],
    });
    expect(
      await sensorSignalsSource(() => undefined).collect({
        workspaceId: "default",
        principalId: "p",
        now: AT,
        timezone: "UTC",
        signal: new AbortController().signal,
      }),
    ).toEqual([]);
    advance(30_000);
    expect(snapshotForModel(hub.world.snapshot(), now())).toMatchObject({
      presence: { state: "present", forSeconds: 30 },
      ambient: { alarms: ["safety.smoke"] },
    });
    expect(JSON.stringify(snapshotForModel(hub.world.snapshot(), now()))).not.toContain("notHeard");
    hub.home.expect([{ sensor: "device:cellar/floor", is: "water" }]);
    expect(snapshotForModel(hub.world.snapshot(), now())).toMatchObject({
      ambient: {
        notHeard: [{ source: "device:cellar/floor", is: "leak sensor" }],
        note: expect.stringContaining("do not say that all is closed") as string,
      },
    });
  });

  it("gives the model what the camera sees, and a look its detector's line", () => {
    const { hub, observe, advance, now } = hubAt();
    expect(seenLine(hub.world.visual())).toBeUndefined();
    observe("visual.objects", { cup: 2, cupZone: "left", keys: 1 });
    observe("gesture.point", { zone: "right" });
    observe("visual.scene_changed");
    observe("contact.closed", undefined, "ha:binary_sensor.door");
    advance(4_000);
    expect(snapshotForModel(hub.world.snapshot(), now())).toMatchObject({
      ambient: { open: [], closed: ["ha:binary_sensor.door"] },
      camera: {
        objects: [
          { label: "cup", count: 2, zone: "left" },
          { label: "keys", count: 1 },
        ],
        pointedZone: "right",
        secondsSinceSceneChanged: 4,
      },
    });
    expect(seenLine(hub.world.visual())).toBe("The camera's detector sees: cup (2, left), keys.");
    // One camera's own, and in a zone only what is there or has none.
    expect(seenLine(hub.world.visual("device:cam0"), "right")).toBe("The camera's detector sees: keys.");
    expect(seenLine(hub.world.visual("device:cam1"))).toBeUndefined();
  });

  it("offers the snapshot as a read-only tool that says so when no sensor has reported", async () => {
    const tools = new ToolRegistry();
    let loaded: ReturnType<typeof hubAt>["hub"] | undefined;
    registerSensorsSnapshotTool(tools, { hub: () => loaded, monotonicMs: () => 1_000 });
    const tool = tools.get(SENSORS_SNAPSHOT_TOOL_ID);
    expect(tool?.effect).toBe("read-only");
    const context = { workspaceId: "default", principalId: "operator", runId: "task-1", caller: "test" };
    const run = async () => await tool?.handler({ input: {}, context, signal: new AbortController().signal });
    expect(await run()).toEqual({ note: "No sensor has reported yet." });
    loaded = hubAt().hub;
    expect(await run()).toMatchObject({ world: { presence: { state: "unknown" } } });
  });
});

describe("whether others may read the device's screen", () => {
  it("is so only while presence counts more than one", () => {
    const { hub, observe, advance } = hubAt();
    expect(othersPresent(undefined)).toBe(false);
    expect(othersPresent(hub)).toBe(false);
    observe("presence.entered");
    expect(othersPresent(hub)).toBe(false);
    advance(1);
    observe("presence.entered", { count: 2 });
    expect(othersPresent(hub)).toBe(true);
  });
});
