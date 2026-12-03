import { SENSOR_DEBOUNCE_MS, SENSOR_TURNS_PER_HOUR } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createSensorState } from "../../../src/features/device/sensors.js";

describe("a device's sensor events", () => {
  it("start a turn once a minute at most per event, and a handful an hour", () => {
    const sensors = createSensorState();
    const admit = (event: "person.appeared" | "gesture.wave", at: number) => {
      const refusal = sensors.refusal(event, at);
      if (refusal === undefined) sensors.started(event, at);
      return refusal;
    };
    // Only a turn that started counts.
    expect(sensors.refusal("person.appeared", 0)).toBeUndefined();
    expect(sensors.refusal("person.appeared", 1)).toBeUndefined();
    expect(admit("person.appeared", 0)).toBeUndefined();
    // Someone pacing in the doorway is greeted once; a wave is its own event.
    expect(admit("person.appeared", SENSOR_DEBOUNCE_MS - 1)).toBe("debounced");
    expect(admit("gesture.wave", 1)).toBeUndefined();
    let at = 0;
    for (let turn = 1; turn < SENSOR_TURNS_PER_HOUR; turn += 1) {
      at += SENSOR_DEBOUNCE_MS;
      expect(admit("person.appeared", at)).toBeUndefined();
    }
    expect(admit("person.appeared", at + SENSOR_DEBOUNCE_MS)).toBe("rate-limited");
    // An hour after the first, it may start one again.
    expect(admit("person.appeared", 3_600_000)).toBeUndefined();
  });
});
