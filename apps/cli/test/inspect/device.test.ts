import { InspectEventSchema, type InspectEvent, type InspectEventKind } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createDeviceQos } from "../../src/features/device/qos.js";
import { deviceLine, inspectDeviceLine, inspectDeviceState } from "../../src/features/inspect/device.js";

const CANARY = "sk-ant-api03-canaryDeviceLine0123456789abcdef";

function feed(kinds: readonly InspectEventKind[]) {
  const sent: InspectEvent[] = [];
  return {
    sent,
    port: {
      active: (kind: InspectEventKind) => kinds.includes(kind),
      emit: (event: InspectEvent) => void sent.push(InspectEventSchema.parse(event)),
    },
  };
}

describe("device lines on the inspector feed", () => {
  it("flattens a line to dotted keys, scrubs its text and keeps at most 64 keys", () => {
    const line = deviceLine({
      at: "2026-12-06T10:00:00.000Z",
      kind: "person.appeared",
      p: 0.82,
      skipped: Number.NaN,
      rule: undefined,
      note: `token ${CANARY}`,
      features: { hour: 9, presence: 1 },
      extra: Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`k${String(index)}`, index])),
    });
    expect(line).toMatchObject({
      at: "2026-12-06T10:00:00.000Z",
      kind: "person.appeared",
      p: 0.82,
      "features.hour": 9,
      "features.presence": 1,
    });
    expect(line).not.toHaveProperty("skipped");
    expect(line).not.toHaveProperty("rule");
    expect(JSON.stringify(line)).not.toContain(CANARY);
    expect(Object.keys(line)).toHaveLength(64);
    expect(line).toHaveProperty("extra.k0", 0);
  });

  it("sends a decision and a turn's stages only while someone watches their kind", () => {
    const watched = feed(["stage.timing"]);
    inspectDeviceLine(watched.port, "sensor.decision", { kind: "doorbell" });
    inspectDeviceLine(watched.port, "stage.timing", { at: "2026-12-06T10:00:00.000Z", doneMs: 1200, end: "task.completed" });
    expect(watched.sent).toEqual([{ kind: "stage.timing", line: { at: "2026-12-06T10:00:00.000Z", doneMs: 1200, end: "task.completed" } }]);
  });

  it("tells each change of the board's load once, with the sensors' totals and never a source's name", async () => {
    const watched = feed(["device.state"]);
    let reading = { availableRatio: 1, throttled: true };
    const sources = [
      { source: "ha:kitchen", received: 3, started: 1, debounced: 1, rateLimited: 0, quiet: 1, notWanted: 0, flooded: 0, unknown: 0 },
      { source: "device", received: 2, started: 2, debounced: 0, rateLimited: 0, quiet: 0, notWanted: 0, flooded: 0, unknown: 1 },
    ];
    const qos = createDeviceQos(
      async () => reading,
      undefined,
      undefined,
      undefined,
      (state) => inspectDeviceState(watched.port, state, { sources, muted: false, paused: true }),
    );
    await qos.check();
    await qos.check();
    reading = { availableRatio: 1, throttled: false };
    await qos.check({ immediately: true });
    expect(watched.sent).toEqual([
      {
        kind: "device.state",
        qos: { level: "conserve", reasons: ["throttled"] },
        world: { sources: 2, received: 5, started: 3, heldBack: 2, unknown: 1, muted: false, paused: true },
      },
      { kind: "device.state", qos: { level: "normal", reasons: [] }, world: expect.any(Object) },
    ]);
    expect(JSON.stringify(watched.sent)).not.toContain("kitchen");
    inspectDeviceState(feed([]).port, { level: "minimal", reasons: [] }, undefined);
  });

  it("counts speech not acted on for its direction, and says nothing of it while there was none", () => {
    const watched = feed(["device.state"]);
    const sources = [
      { source: "device", received: 1, started: 1, debounced: 0, rateLimited: 0, quiet: 0, notWanted: 0, flooded: 0, unknown: 0 },
    ];
    const normal = { level: "normal", reasons: [] } as const;
    inspectDeviceState(watched.port, normal, { sources, muted: false, paused: false, ignoredSpeech: 0 });
    inspectDeviceState(watched.port, normal, { sources, muted: false, paused: false, ignoredSpeech: 3 });
    expect(watched.sent.map((event) => (event.kind === "device.state" ? event.world : undefined))).toEqual([
      { sources: 1, received: 1, started: 1, heldBack: 0, unknown: 0, muted: false, paused: false },
      { sources: 1, received: 1, started: 1, heldBack: 0, unknown: 0, muted: false, paused: false, ignoredSpeech: 3 },
    ]);
  });

  it("sends a line of speech not acted on as the stages log keeps it, each of its fields as it is", () => {
    const watched = feed(["stage.timing"]);
    inspectDeviceLine(watched.port, "stage.timing", {
      at: "2026-12-06T10:00:00.000Z",
      key: "device:u1",
      ignored: "direction",
      speech: "utterance",
      azimuthDeg: 145,
      sector: "130..160",
    });
    inspectDeviceLine(watched.port, "stage.timing", { at: "2026-12-06T10:00:01.000Z", ignored: "direction", speech: "wake", beam: 2 });
    expect(watched.sent).toEqual([
      {
        kind: "stage.timing",
        line: {
          at: "2026-12-06T10:00:00.000Z",
          key: "device:u1",
          ignored: "direction",
          speech: "utterance",
          azimuthDeg: 145,
          sector: "130..160",
        },
      },
      { kind: "stage.timing", line: { at: "2026-12-06T10:00:01.000Z", ignored: "direction", speech: "wake", beam: 2 } },
    ]);
  });
});
