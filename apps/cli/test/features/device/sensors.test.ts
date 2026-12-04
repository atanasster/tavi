import { describe, expect, it } from "vitest";

import { loadedSensorHub, sensorEffectOf, sensorHubOf } from "../../../src/features/device/sensors.js";

describe("a device's sensor events", () => {
  it("loads the sensor hub only when it is first asked for, once per owner", async () => {
    const owner = {};
    expect(loadedSensorHub(owner)).toBeUndefined();
    const hub = await sensorHubOf(owner);
    expect(loadedSensorHub(owner)).toBe(hub);
    expect(await sensorHubOf(owner)).toBe(hub);
    expect(await sensorHubOf({})).not.toBe(hub);
  });

  it("answer an alarm or the doorbell with a chime and words, and nothing else", () => {
    expect(sensorEffectOf("safety.smoke", undefined, "en")).toEqual({
      kind: "effect",
      text: "The smoke alarm is going off.",
      lang: "en",
      effects: [{ kind: "chime", name: "alarm" }],
    });
    expect(sensorEffectOf("audio.event", { label: "knock" }, "bg")).toEqual({
      kind: "effect",
      text: "Някой е на вратата.",
      lang: "bg",
      effects: [{ kind: "chime", name: "doorbell" }],
    });
    expect(sensorEffectOf("audio.event", { label: "dog" }, "en")).toBeUndefined();
    expect(sensorEffectOf("presence.entered", undefined, "en")).toBeUndefined();
  });
});
