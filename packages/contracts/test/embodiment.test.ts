import { describe, expect, it } from "vitest";

import { DevicePayloadSchema } from "../src/device-ipc.js";
import {
  EmbodimentCueSchema,
  EmbodimentGazeSchema,
  MeasuredSpeechSchema,
  RESTING_CUE,
  SPEECH_MAX_LEVELS,
  SpeechTrackSchema,
} from "../src/embodiment.js";
import { minimumJerk, type SpringLimits, springStep, type SpringState } from "../src/spring.js";

describe("the agent's cues", () => {
  it("take a lifecycle, a mood and a gesture from their closed sets, and nothing else", () => {
    expect(EmbodimentCueSchema.parse(RESTING_CUE)).toEqual(RESTING_CUE);
    const nod = { lifecycle: "listening", affect: { expression: "happy" }, gesture: { kind: "nod", intensity: 0.5, id: "g1" } };
    expect(EmbodimentCueSchema.parse(nod)).toEqual(nod);
    expect(EmbodimentCueSchema.safeParse({ ...nod, gesture: { kind: "wave", intensity: 1, id: "g2" } }).success).toBe(false);
    expect(EmbodimentCueSchema.safeParse({ ...RESTING_CUE, affect: { expression: "smug" } }).success).toBe(false);
    expect(EmbodimentCueSchema.safeParse({ ...RESTING_CUE, lifecycle: "dancing" }).success).toBe(false);
    expect(EmbodimentGazeSchema.safeParse({ azimuthDeg: 30, weight: 1.5 }).success).toBe(false);
  });

  it("carry a speech track as one digit a frame, within a motion line", () => {
    const track = { chunkId: "c1", frameMs: 50, levels: "0135797531", ageMs: -120 };
    expect(SpeechTrackSchema.parse(track)).toEqual(track);
    expect(SpeechTrackSchema.safeParse({ ...track, levels: "1a" }).success).toBe(false);
    expect(SpeechTrackSchema.safeParse({ ...track, levels: "5".repeat(SPEECH_MAX_LEVELS + 1) }).success).toBe(false);
  });

  it("take the loudness a sidecar measured of a chunk with device spoken, never empty and within a frame", () => {
    const spoken = {
      action: "spoken",
      taskId: "t1",
      chunkIndex: 0,
      chars: 0,
      done: false,
      started: true,
      track: { frameMs: 40, levels: "1357" },
    };
    expect(DevicePayloadSchema.parse(spoken)).toEqual(spoken);
    expect(MeasuredSpeechSchema.safeParse({ frameMs: 40, levels: "" }).success).toBe(false);
    expect(MeasuredSpeechSchema.safeParse({ frameMs: 5, levels: "1" }).success).toBe(false);
    expect(MeasuredSpeechSchema.safeParse({ frameMs: 40, levels: "5".repeat(SPEECH_MAX_LEVELS + 1) }).success).toBe(false);
    expect(MeasuredSpeechSchema.safeParse({ frameMs: 40, levels: "1", ageMs: 0 }).success).toBe(false);
  });
});

describe("the shared spring", () => {
  const run = (from: SpringState, target: number, steps: number, dtMs: number, limits: SpringLimits = { halfLifeMs: 200 }) => {
    let state = from;
    const positions: number[] = [];
    for (let step = 0; step < steps; step += 1) {
      state = springStep(state, target, limits, dtMs);
      positions.push(state.position);
    }
    return { state, positions };
  };

  it("closes about 40% of the gap from rest in its half-life, never overshoots, and is the same at any frame time", () => {
    const at = run({ position: 0, velocity: 0 }, 10, 1, 200).state.position;
    // A critically damped spring at rest closes a little less than half in one half-life of its own kind.
    expect(at).toBeGreaterThan(3);
    expect(at).toBeLessThan(7);
    const fine = run({ position: 0, velocity: 0 }, 10, 100, 10);
    const coarse = run({ position: 0, velocity: 0 }, 10, 10, 100);
    expect(fine.state.position).toBeCloseTo(coarse.state.position, 6);
    expect(Math.max(...fine.positions)).toBeLessThanOrEqual(10);
    expect(run({ position: 0, velocity: 0 }, 10, 200, 20).state.position).toBeCloseTo(10, 3);
  });

  it("keeps to its speed and range", () => {
    const limited = run({ position: 0, velocity: 0 }, 90, 5, 100, { halfLifeMs: 50, maxSpeed: 30 });
    expect(limited.positions.map((position) => Math.round(position))).toEqual([3, 6, 9, 12, 15]);
    // However long the step, never further than the limit allows in it.
    expect(run({ position: 0, velocity: 0 }, 90, 1, 1000, { halfLifeMs: 200, maxSpeed: 60 }).state.position).toBeCloseTo(60, 6);
    const quarters = run({ position: 0, velocity: 0 }, 90, 4, 250, { halfLifeMs: 200, maxSpeed: 60 });
    const steps = quarters.positions.map((position, index) => position - (quarters.positions[index - 1] ?? 0));
    expect(Math.max(...steps)).toBeLessThanOrEqual(15 + 1e-9);
    const held = run({ position: 0, velocity: 0 }, 90, 50, 20, { halfLifeMs: 100, max: 20 });
    expect(held.state.position).toBe(20);
    expect(springStep({ position: 0, velocity: 0 }, 5, { halfLifeMs: 100 }, 0)).toEqual({ position: 0, velocity: 0 });
  });

  it("moves along a minimum-jerk curve: still at both ends, halfway at the middle", () => {
    expect(minimumJerk(0, 10, 0)).toBe(0);
    expect(minimumJerk(0, 10, 0.5)).toBeCloseTo(5, 10);
    expect(minimumJerk(0, 10, 1)).toBe(10);
    expect(minimumJerk(0, 10, 2)).toBe(10);
    expect(minimumJerk(0, 10, 0.01)).toBeLessThan(0.01);
  });
});
