import { createSensorHub } from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import { ToolRegistry } from "@tavi/runtime";

import {
  worldPortOf,
  registerSensorsSnapshotTool,
  SENSORS_SNAPSHOT_TOOL_ID,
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

describe("what the sensors say beside the device", () => {
  it("reads presence and the digest for the device's workspace alone, and nothing before a sensor spoke", () => {
    const { hub, observe } = hubAt();
    let loaded: typeof hub | undefined;
    const port = worldPortOf(
      () => "default",
      () => loaded,
    );
    expect(port.reading("default")).toBeUndefined();
    loaded = hub;
    expect(port.reading("default")).toEqual({ presence: "unknown" });
    observe("presence.entered");
    observe("os.mic", { inUse: true }, "os");
    expect(port.reading("default")).toEqual({ presence: "present", micInUse: true });
    expect(port.digest("default")).toBe("Someone is here. They are on a call.");
    expect(port.reading("other")).toBeUndefined();
    expect(port.digest("other")).toBeUndefined();
  });

  it("reads presence from this computer's idle time when no presence sensor says, and a Focus as busy", () => {
    const { hub, observe } = hubAt();
    const port = worldPortOf(
      () => "default",
      () => hub,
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
    expect(signals).toEqual([
      { key: "sensor:alarm:safety.smoke", hash: "sounding", title: "The smoke alarm is sounding", at: AT, source: "Sensors" },
    ]);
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
