import { SENSOR_DEBOUNCE_MS, SENSOR_TURNS_PER_HOUR, sensorLimitsOf } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createSensorState, loadedSensorHub, sensorHubOf } from "../../../src/features/device/sensors.js";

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

  it("loads the sensor hub only when it is first asked for, once per owner", async () => {
    const owner = {};
    expect(loadedSensorHub(owner)).toBeUndefined();
    const hub = await sensorHubOf(owner);
    expect(loadedSensorHub(owner)).toBe(hub);
    expect(await sensorHubOf(owner)).toBe(hub);
    expect(await sensorHubOf({})).not.toBe(hub);
  });
});
