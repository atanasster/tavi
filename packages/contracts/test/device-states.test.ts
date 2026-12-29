import { describe, expect, it } from "vitest";

import {
  alarmOfState,
  DEVICE_ALARM_AGAIN_MS,
  DEVICE_STATE_AGAIN_MS,
  DEVICE_STATE_KINDS,
  DeviceStateDataSchema,
  HOME_ALARM_KINDS,
  HOME_SENSOR_KINDS,
  homeKindOfState,
  homeStatesOf,
  isDeviceStateKind,
  LinkClientMessageSchema,
  sensorDataProblem,
  stateSensorsOf,
  stateSilence,
} from "../src/index.js";

describe("a device's sensors that say a state", () => {
  it("are each one of a home's kinds, and each kind of alarm is raised by one", () => {
    const kinds = DEVICE_STATE_KINDS.map(homeKindOfState);
    for (const kind of kinds) expect(HOME_SENSOR_KINDS).toContain(kind);
    expect(new Set(kinds).size).toBe(DEVICE_STATE_KINDS.length);
    expect(new Set(DEVICE_STATE_KINDS.flatMap((kind) => alarmOfState(kind) ?? []))).toEqual(new Set(HOME_ALARM_KINDS));
    expect(alarmOfState("contact.door")).toBeUndefined();
    expect(["presence.entered", "contact.opened", "button.pressed", "toString"].filter(isDeviceStateKind)).toEqual([]);
  });

  it("say that it is so or that it is not, on the link and to the owner, and never neither", () => {
    expect(DeviceStateDataSchema.safeParse({ on: false }).success).toBe(true);
    for (const data of [{}, { on: 1 }, { on: true, since: 4 }]) expect(DeviceStateDataSchema.safeParse(data).success).toBe(false);
    expect(LinkClientMessageSchema.safeParse({ type: "event", id: "sink", ageMs: 0, data: { on: true } }).success).toBe(true);
    expect(sensorDataProblem("device.state", { state: "sink", on: true })).toBeUndefined();
    expect(sensorDataProblem("device.state", { state: "sink" })).toContain("on");
  });
});

describe("when such a sensor is not heard any more", () => {
  const HOUR = 60 * 60_000;

  it("goes by its own last word, and by its device's going away where the device can always be reached", () => {
    expect(stateSilence(undefined)).toEqual({ silentMs: 30 * 60_000, awayMs: 2 * 60_000 });
    expect(stateSilence({ mode: "always", wakes: { everyS: 60 } })).toEqual(stateSilence(undefined));
    // One that sleeps and does not say how often is told of as soon as one that never does.
    expect(stateSilence({ mode: "sleeps" })).toEqual(stateSilence(undefined));
  });

  it("allows one that sleeps a missed wake, and never more than six hours", () => {
    expect(stateSilence({ mode: "sleeps", wakes: { everyS: 3_600 } })).toEqual({ silentMs: 2 * HOUR + 5 * 60_000 });
    expect(stateSilence({ mode: "sleeps", wakes: { everyS: 86_400 } })).toEqual({ silentMs: 6 * HOUR });
  });

  it("goes by how a part is reached where the part says so, and else by how its device is", () => {
    const reach = { mode: "sleeps", wakes: { everyS: 600 } } as const;
    const sensors = stateSensorsOf({
      manifest: 1,
      device: { model: "x" },
      capabilities: { reach },
      events: [{ id: "sink", kind: "safety.water" }],
      parts: [
        { id: "a", events: [{ id: "hatch", kind: "contact.door" }] },
        {
          id: "b",
          capabilities: { reach: { mode: "always" } },
          events: [
            { id: "hall", kind: "presence.room" },
            { id: "b1", kind: "button.pressed" },
          ],
        },
      ],
    });
    expect(sensors.map(({ id, reach: how }) => [id, how?.mode])).toEqual([
      ["sink", "sleeps"],
      ["hatch", "sleeps"],
      ["hall", "always"],
    ]);
  });

  it("is longer than a device takes to say it again", () => {
    expect(stateSilence(undefined).silentMs).toBeGreaterThan(2 * DEVICE_STATE_AGAIN_MS);
    expect(stateSilence({ mode: "sleeps", wakes: { everyS: 60 } }).silentMs).toBeGreaterThan(DEVICE_STATE_AGAIN_MS);
    expect(DEVICE_ALARM_AGAIN_MS).toBeLessThan(DEVICE_STATE_AGAIN_MS);
  });

  it("are the home's with whoever comes and goes, which is one sensor by the event of who came", () => {
    const manifest = { manifest: 1, device: { model: "x" } } as const;
    expect(
      homeStatesOf({
        ...manifest,
        events: [
          { id: "left", kind: "presence.left" },
          { id: "came", kind: "presence.entered" },
          { id: "sink", kind: "safety.water" },
          { id: "b1", kind: "button.pressed" },
        ],
      }),
    ).toEqual([
      { id: "sink", is: "water", silence: stateSilence(undefined) },
      { id: "came", is: "presence" },
    ]);
    expect(homeStatesOf(manifest)).toEqual([]);
  });
});
