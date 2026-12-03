import { SENSOR_DEBOUNCE_MS, SENSOR_FLOOD_BURST, SENSOR_FLOOD_PER_SECOND, SENSOR_TURNS_PER_HOUR, sensorLimitsOf } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createSensorState } from "../../../src/features/device/sensors.js";

const DEFAULTS = sensorLimitsOf("presence.entered", undefined, undefined);

describe("a device's sensor events", () => {
  it("start a turn once a minute at most per kind, and a handful an hour", () => {
    const sensors = createSensorState();
    const admit = (kind: "presence.entered" | "gesture.wave", at: number) => {
      const refusal = sensors.refusal(kind, at, DEFAULTS);
      if (refusal === undefined) sensors.started(kind, at);
      return refusal;
    };
    // Only a turn that started counts.
    expect(sensors.refusal("presence.entered", 0, DEFAULTS)).toBeUndefined();
    expect(sensors.refusal("presence.entered", 1, DEFAULTS)).toBeUndefined();
    expect(admit("presence.entered", 0)).toBeUndefined();
    // Someone pacing in the doorway is greeted once; a wave is its own kind.
    expect(admit("presence.entered", SENSOR_DEBOUNCE_MS - 1)).toBe("debounced");
    expect(admit("gesture.wave", 1)).toBeUndefined();
    let at = 0;
    for (let turn = 1; turn < SENSOR_TURNS_PER_HOUR; turn += 1) {
      at += SENSOR_DEBOUNCE_MS;
      expect(admit("presence.entered", at)).toBeUndefined();
    }
    expect(admit("presence.entered", at + SENSOR_DEBOUNCE_MS)).toBe("rate-limited");
    // An hour after the first, it may start one again.
    expect(admit("presence.entered", 3_600_000)).toBeUndefined();
  });

  it("takes each kind's own debounce and cap from the settings", () => {
    const sensors = createSensorState();
    const limits = sensorLimitsOf("gesture.wave", { "gesture.wave": 5_000 }, { "gesture.wave": 2 });
    expect(limits).toEqual({ debounceMs: 5_000, turnsPerHour: 2 });
    sensors.started("gesture.wave", 0);
    expect(sensors.refusal("gesture.wave", 4_999, limits)).toBe("debounced");
    expect(sensors.refusal("gesture.wave", 5_000, limits)).toBeUndefined();
    sensors.started("gesture.wave", 5_000);
    expect(sensors.refusal("gesture.wave", 20_000, limits)).toBe("rate-limited");
  });

  it("drops what one source floods, refills at its sustained rate, and counts each source apart", () => {
    const sensors = createSensorState();
    const at = "2026-12-03T10:00:00.000Z";
    let admitted = 0;
    for (let index = 0; index < SENSOR_FLOOD_BURST + 10; index += 1) if (sensors.admit("device:cam0", 0, at)) admitted += 1;
    expect(admitted).toBe(SENSOR_FLOOD_BURST);
    // Another source has a bucket of its own.
    expect(sensors.admit("device:array", 0, at)).toBe(true);
    // A second later, the sustained rate is back.
    let refilled = 0;
    for (let index = 0; index < SENSOR_FLOOD_PER_SECOND + 5; index += 1) if (sensors.admit("device:cam0", 1_000, at)) refilled += 1;
    expect(refilled).toBe(SENSOR_FLOOD_PER_SECOND);
    sensors.count("device:cam0", "started");
    sensors.count("device:cam0", "quiet");
    expect(sensors.sources()).toEqual([
      expect.objectContaining({
        source: "device:cam0",
        received: SENSOR_FLOOD_BURST + 10 + SENSOR_FLOOD_PER_SECOND + 5,
        flooded: 15,
        started: 1,
        quiet: 1,
        lastSeen: at,
      }),
      expect.objectContaining({ source: "device:array", received: 1, flooded: 0 }),
    ]);
  });

  it("always takes an exempt observation, and spends nothing of the source's allowance on it", () => {
    const sensors = createSensorState();
    const at = "2026-12-03T10:00:00.000Z";
    for (let index = 0; index < SENSOR_FLOOD_BURST; index += 1) sensors.admit("device", 0, at);
    expect(sensors.admit("device", 0, at)).toBe(false);
    expect(sensors.admit("device", 0, at, true)).toBe(true);
    expect(sensors.sources()[0]).toMatchObject({ received: SENSOR_FLOOD_BURST + 2, flooded: 1 });
  });

  it("counts at most 64 sources apart, and any after on one line", () => {
    const sensors = createSensorState();
    for (let index = 0; index < 70; index += 1) sensors.admit(`device:s${String(index)}`, 0, "2026-12-03T10:00:00.000Z");
    const sources = sensors.sources();
    expect(sources).toHaveLength(65);
    expect(sources.at(-1)).toMatchObject({ source: "device:other", received: 6 });
  });
});
