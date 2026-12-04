import { describe, expect, it } from "vitest";

import {
  DevicePayloadSchema,
  REPORTABLE_SENSOR_KINDS,
  SENSOR_DATA_MAX_KEYS,
  SENSOR_EVENT_KINDS,
  SENSOR_EVENTS,
  SENSOR_KINDS,
  SENSOR_KIND_PATTERN,
  isSafetyKind,
  isSensorKind,
  sensorDataProblem,
  SensorDebounceSchema,
  VISUAL_OBJECT_LABELS,
} from "../src/index.js";

describe("the sensor kind registry", () => {
  it("names every kind as the wire does, and makes each of the five events an alias of one", () => {
    for (const kind of Object.keys(SENSOR_KINDS)) expect(kind, kind).toMatch(SENSOR_KIND_PATTERN);
    for (const event of SENSOR_EVENTS) expect(isSensorKind(SENSOR_EVENT_KINDS[event]), event).toBe(true);
    expect(SENSOR_EVENT_KINDS["person.appeared"]).toBe("presence.entered");
  });

  it("checks each kind's data, and knows the safety and reportable kinds", () => {
    expect(sensorDataProblem("audio.direction", { azimuthDeg: 45 })).toBeUndefined();
    expect(sensorDataProblem("audio.direction", {})).toContain("azimuthDeg");
    expect(sensorDataProblem("audio.direction", { azimuthDeg: 45, extra: 1 })).toBeDefined();
    expect(sensorDataProblem("env.reading", { quantity: "temperatureC", value: 21.5 })).toBeUndefined();
    expect(sensorDataProblem("env.reading", { quantity: "mood", value: 1 })).toBeDefined();
    expect(sensorDataProblem("presence.entered", undefined)).toBeUndefined();
    expect(sensorDataProblem("presence.entered", { count: 2 })).toBeUndefined();
    expect(isSafetyKind("safety.smoke")).toBe(true);
    expect(isSafetyKind("presence.entered")).toBe(false);
    expect(isSafetyKind("safety.unknown")).toBe(false);
    expect(REPORTABLE_SENSOR_KINDS).toContain("os.focus");
    expect(REPORTABLE_SENSOR_KINDS).not.toContain("safety.smoke");
    expect(isSensorKind("toString")).toBe(false);
  });
});

describe("what the camera sees", () => {
  it("names objects from the fixed list, with a count and a zone, at most eight, never a person", () => {
    expect(sensorDataProblem("visual.objects", { cup: 2, cupZone: "left", keys: 1 })).toBeUndefined();
    expect(sensorDataProblem("visual.objects", {})).toBeUndefined();
    expect(sensorDataProblem("visual.objects", { person: 1 })).toBeDefined();
    expect(sensorDataProblem("visual.objects", { cup: 0 })).toBeDefined();
    expect(sensorDataProblem("visual.objects", { cupZone: "left" })).toContain("cupZone");
    expect(sensorDataProblem("visual.objects", { cup: 1, cupZone: "behind" })).toBeDefined();
    const nine = Object.fromEntries(VISUAL_OBJECT_LABELS.slice(0, 9).map((label) => [label, 1]));
    expect(sensorDataProblem("visual.objects", nine)).toContain("at most 8");
    expect(VISUAL_OBJECT_LABELS).not.toContain("person");
  });

  it("says a pointing hand's zone, not an angle, and a scene change with or without one", () => {
    expect(sensorDataProblem("gesture.point", { zone: "right" })).toBeUndefined();
    expect(sensorDataProblem("gesture.point", { azimuthDeg: 30 })).toBeDefined();
    expect(sensorDataProblem("visual.scene_changed", undefined)).toBeUndefined();
    expect(sensorDataProblem("visual.scene_changed", { zone: "top" })).toBeUndefined();
    expect("visual.scene_changed").toMatch(SENSOR_KIND_PATTERN);
  });

  it("starts no turn, so no turn limit may name it", () => {
    expect(SensorDebounceSchema.safeParse({ "visual.objects": 1000 }).success).toBe(false);
    expect(SensorDebounceSchema.safeParse({ "presence.entered": 1000 }).success).toBe(true);
  });
});

describe("a device's sensor payload", () => {
  const base = { action: "sensor", eventId: "e1" } as const;

  it("takes one of the five events, or a kind with its details, never both or neither", () => {
    expect(DevicePayloadSchema.safeParse({ ...base, event: "person.appeared" }).success).toBe(true);
    const direction = {
      ...base,
      kind: "audio.direction",
      source: "array",
      data: { azimuthDeg: 45 },
      confidence: 0.9,
      ageMs: 20,
      ttlMs: 5_000,
    };
    expect(DevicePayloadSchema.safeParse(direction).success).toBe(true);
    // An unknown kind is the owner's to count: the wire takes any name shaped as a kind.
    expect(DevicePayloadSchema.safeParse({ ...base, kind: "radar.blip" }).success).toBe(true);
    expect(DevicePayloadSchema.safeParse({ ...base, event: "person.appeared", kind: "presence.entered" }).success).toBe(false);
    expect(DevicePayloadSchema.safeParse(base).success).toBe(false);
    expect(DevicePayloadSchema.safeParse({ ...base, kind: "Not A Kind" }).success).toBe(false);
  });

  it("bounds its data: flat, a few keys, no blobs", () => {
    const tooMany = Object.fromEntries(Array.from({ length: SENSOR_DATA_MAX_KEYS + 1 }, (_, index) => [`k${String(index)}`, index]));
    expect(DevicePayloadSchema.safeParse({ ...base, kind: "env.reading", data: tooMany }).success).toBe(false);
    expect(DevicePayloadSchema.safeParse({ ...base, kind: "audio.event", data: { label: "x".repeat(129) } }).success).toBe(false);
    expect(DevicePayloadSchema.safeParse({ ...base, kind: "audio.event", data: { label: { nested: true } } }).success).toBe(false);
    expect(DevicePayloadSchema.safeParse({ ...base, kind: "audio.event", confidence: 1.5 }).success).toBe(false);
  });

  it("lets a sidecar say which kinds it can report when it asks for its settings", () => {
    expect(
      DevicePayloadSchema.safeParse({ action: "settings", capabilities: { kinds: ["presence.entered", "audio.direction"] } }).success,
    ).toBe(true);
    expect(DevicePayloadSchema.safeParse({ action: "settings", capabilities: { kinds: ["NOPE"] } }).success).toBe(false);
  });
});
