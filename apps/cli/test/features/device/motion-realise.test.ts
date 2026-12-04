import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SIMULATED_LIMITS } from "../../../src/features/device/motion-sim.js";
import {
  initialRealiser,
  type RealiserInput,
  realiseInput,
  realiseRestAt,
  realiseStep,
  realiseTimeline,
} from "../../../src/features/device/motion-realise.js";

/** The envelope the owner sends: the simulated controller's, held within its cap. */
const ENVELOPE = { panDeg: 20, tiltDeg: 10, speedDegS: 30 };
const EXPRESSIVE: RealiserInput = { type: "reflex", faceVoice: false, expressive: true, envelope: ENVELOPE };
const FRAME_MS = 20;

/** The scenarios the checked-in vectors record: what a head is told, and when. */
const SCENARIOS: Record<
  string,
  { readonly untilMs: number; readonly inputs: readonly { readonly atMs: number; readonly input: RealiserInput }[] }
> = {
  "attends within the envelope, at its speed": {
    untilMs: 1200,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 0, input: { type: "attend", azimuthDeg: 40, weight: 1 } },
    ],
  },
  "attends less while speaking": {
    untilMs: 1000,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 0, input: { type: "attend", azimuthDeg: 10, weight: 1 } },
      { atMs: 500, input: { type: "attend", azimuthDeg: 10, weight: 0.3 } },
    ],
  },
  "nods once, and not again for the same id": {
    untilMs: 1000,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 100, input: { type: "cue", lifecycle: "thinking", gesture: { kind: "nod", intensity: 1, id: "g1" } } },
      { atMs: 600, input: { type: "cue", gesture: { kind: "nod", intensity: 1, id: "g1" } } },
    ],
  },
  "holds where it is when expressive motion stops": {
    untilMs: 800,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 0, input: { type: "attend", azimuthDeg: 20, weight: 1 } },
      { atMs: 300, input: { type: "reflex", faceVoice: false, expressive: false, envelope: ENVELOPE } },
      { atMs: 300, input: { type: "attend", azimuthDeg: -20, weight: 1 } },
    ],
  },
  "parks when asleep": {
    untilMs: 1000,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 0, input: { type: "attend", azimuthDeg: 15, weight: 1 } },
      { atMs: 400, input: { type: "cue", lifecycle: "asleep" } },
    ],
  },
  "holds a faceVoice head where it is when attention is withdrawn": {
    untilMs: 800,
    inputs: [
      { atMs: 0, input: { type: "reflex", faceVoice: true, expressive: true, envelope: ENVELOPE } },
      { atMs: 0, input: { type: "attend", azimuthDeg: 40, weight: 1 } },
      { atMs: 300, input: { type: "reflex", faceVoice: true, expressive: false, envelope: ENVELOPE } },
      { atMs: 300, input: { type: "attend", azimuthDeg: 40, weight: 0 } },
    ],
  },
  "stays where it is asleep with no envelope": {
    untilMs: 600,
    inputs: [
      { atMs: 0, input: { type: "reflex", faceVoice: true, expressive: false } },
      { atMs: 0, input: { type: "attend", azimuthDeg: 50, weight: 1 } },
      { atMs: 300, input: { type: "cue", lifecycle: "asleep" } },
    ],
  },
  "sways with the voice from when it begins to sound": {
    untilMs: 900,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 0, input: { type: "speech", chunkId: "t1-0", frameMs: 50, levels: "2588520000258852", ageMs: -100 } },
    ],
  },
  "sways with the next chunk only once the one sounding ends": {
    untilMs: 900,
    inputs: [
      { atMs: 0, input: EXPRESSIVE },
      { atMs: 0, input: { type: "speech", chunkId: "t1-0", frameMs: 50, levels: "25885200", ageMs: 0 } },
      { atMs: 100, input: { type: "speech", chunkId: "t1-1", frameMs: 50, levels: "99990000", ageMs: -50 } },
    ],
  },
  "turns fully toward a voice with faceVoice": {
    untilMs: 800,
    inputs: [
      { atMs: 0, input: { type: "reflex", faceVoice: true, expressive: false, envelope: ENVELOPE } },
      { atMs: 0, input: { type: "attend", azimuthDeg: 60, weight: 1 } },
    ],
  },
};

const VECTORS = join(import.meta.dirname, "../../../../../docs/motion-vectors/cues.json");

function vectors() {
  return {
    about:
      "Test vectors for a version 3 motion controller's head (docs/DEVICE.md, Blending): each scenario's frames as the owner sends them, and the head's pose every frameMs, within toleranceDeg. Generated from the simulated controller (apps/cli/src/features/device/motion-realise.ts); regenerate with UPDATE_MOTION_VECTORS=1.",
    limits: SIMULATED_LIMITS,
    frameMs: FRAME_MS,
    toleranceDeg: 0.5,
    scenarios: Object.entries(SCENARIOS).map(([name, scenario]) => ({
      name,
      inputs: scenario.inputs,
      poses: realiseTimeline(scenario.inputs, SIMULATED_LIMITS, FRAME_MS, scenario.untilMs),
    })),
  };
}

describe("a version 3 head's blending", () => {
  it("matches the checked-in test vectors", () => {
    const made = vectors();
    if (process.env["UPDATE_MOTION_VECTORS"] === "1") writeFileSync(VECTORS, `${JSON.stringify(made, null, 2)}\n`);
    expect(JSON.parse(readFileSync(VECTORS, "utf8"))).toEqual(made);
  });

  it("stays inside the envelope and its speed, whatever it is told", () => {
    let state = realiseInput(initialRealiser(), EXPRESSIVE);
    state = realiseInput(state, { type: "attend", azimuthDeg: 170, elevationDeg: -80, weight: 1 });
    let last = 0;
    for (let step = 0; step < 100; step += 1) {
      state = realiseStep(state, SIMULATED_LIMITS, FRAME_MS);
      expect(Math.abs(state.pan.position)).toBeLessThanOrEqual(ENVELOPE.panDeg + 1e-9);
      expect(Math.abs(state.tilt.position)).toBeLessThanOrEqual(ENVELOPE.tiltDeg + 1e-9);
      expect(Math.abs(state.pan.position - last)).toBeLessThanOrEqual((ENVELOPE.speedDegS * FRAME_MS) / 1000 + 1e-9);
      last = state.pan.position;
    }
    expect(state.pan.position).toBeCloseTo(ENVELOPE.panDeg, 1);
  });

  it("rests where the last goal left it, not at the centre, with no voice to attend to", () => {
    let state = realiseRestAt(realiseInput(initialRealiser(), EXPRESSIVE), { panDeg: 60, tiltDeg: 5 });
    for (let step = 0; step < 50; step += 1) state = realiseStep(state, SIMULATED_LIMITS, FRAME_MS);
    expect(state.pan.position).toBeCloseTo(60, 5);
    expect(state.tilt.position).toBeCloseTo(5, 5);
  });

  it("sways only once the chunk sounds, within the envelope, and not while held", () => {
    const track: RealiserInput = { type: "speech", chunkId: "t1-0", frameMs: 50, levels: "9999", ageMs: -100 };
    let state = realiseInput(realiseInput(initialRealiser(), EXPRESSIVE), track);
    state = realiseStep(state, SIMULATED_LIMITS, 50);
    expect(state.tilt.position).toBe(0);
    for (let step = 0; step < 4; step += 1) state = realiseStep(state, SIMULATED_LIMITS, 50);
    expect(state.tilt.position).toBeGreaterThan(0);
    expect(state.tilt.position).toBeLessThanOrEqual(ENVELOPE.tiltDeg * 0.3 + 1e-9);
    // Past its end, the track is gone.
    for (let step = 0; step < 4; step += 1) state = realiseStep(state, SIMULATED_LIMITS, 50);
    expect(state.speech).toBeUndefined();
    const held = realiseInput(realiseInput(initialRealiser(), { ...EXPRESSIVE, expressive: false }), { ...track, ageMs: 0 });
    expect(realiseStep(held, SIMULATED_LIMITS, 50).tilt.position).toBe(0);
  });

  it("queues the next chunk's track behind the one sounding, and lets one that began take over", () => {
    const next: RealiserInput = { type: "speech", chunkId: "t1-1", frameMs: 50, levels: "99", ageMs: -50 };
    let state = realiseInput(realiseInput(initialRealiser(), EXPRESSIVE), { ...next, chunkId: "t1-0", levels: "1111", ageMs: 0 });
    state = realiseInput(realiseStep(state, SIMULATED_LIMITS, 50), next);
    expect(state.speech?.chunkId).toBe("t1-0");
    expect(state.queued?.chunkId).toBe("t1-1");
    // Its estimated start passes while the first still sounds: it waits, then plays from its start.
    for (let step = 0; step < 3; step += 1) state = realiseStep(state, SIMULATED_LIMITS, 50);
    expect(state.speech).toMatchObject({ chunkId: "t1-1", elapsedMs: 0 });
    expect(state.queued).toBeUndefined();
    // Said to have begun (age 0): it takes over at once, and leaves the queue.
    let told = realiseInput(
      realiseInput(realiseInput(initialRealiser(), EXPRESSIVE), { ...next, chunkId: "t1-0", levels: "1111", ageMs: 0 }),
      next,
    );
    told = realiseInput(told, { ...next, ageMs: 0 });
    expect(told.speech).toMatchObject({ chunkId: "t1-1", elapsedMs: 0 });
    expect(told.queued).toBeUndefined();
  });

  it("does no gesture without an envelope, or while expressive motion is off", () => {
    const none = realiseInput(realiseInput(initialRealiser(), { type: "reflex", faceVoice: false, expressive: true }), {
      type: "cue",
      gesture: { kind: "nod", intensity: 1, id: "g1" },
    });
    expect(none.gesture).toBeUndefined();
    const off = realiseInput(realiseInput(initialRealiser(), { ...EXPRESSIVE, expressive: false }), {
      type: "cue",
      gesture: { kind: "nod", intensity: 1, id: "g1" },
    });
    expect(off.gesture).toBeUndefined();
  });
});
