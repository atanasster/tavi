import { describe, expect, it } from "vitest";

import {
  BREATHING,
  GESTURE_MS,
  IDLE_AFTER_MS,
  initialRealiser,
  type RealiserInput,
  realiseInput,
  realiseRestAt,
  realiseStep,
  REFERENCE_MOTION_LIMITS,
} from "../src/motion-realise.js";

/** The envelope the owner sends: the simulated controller's, held within its cap. */
const ENVELOPE = { panDeg: 20, tiltDeg: 10, speedDegS: 30 };
const EXPRESSIVE: RealiserInput = { type: "reflex", faceVoice: false, expressive: true, envelope: ENVELOPE };
const FRAME_MS = 20;

describe("a version 3 head's blending", () => {
  it("stays inside the envelope and its speed, whatever it is told", () => {
    let state = realiseInput(initialRealiser(), EXPRESSIVE);
    state = realiseInput(state, { type: "attend", azimuthDeg: 170, elevationDeg: -80, weight: 1 });
    let last = 0;
    for (let step = 0; step < 100; step += 1) {
      state = realiseStep(state, REFERENCE_MOTION_LIMITS, FRAME_MS);
      expect(Math.abs(state.pan.position)).toBeLessThanOrEqual(ENVELOPE.panDeg + 1e-9);
      expect(Math.abs(state.tilt.position)).toBeLessThanOrEqual(ENVELOPE.tiltDeg + 1e-9);
      expect(Math.abs(state.pan.position - last)).toBeLessThanOrEqual((ENVELOPE.speedDegS * FRAME_MS) / 1000 + 1e-9);
      last = state.pan.position;
    }
    expect(state.pan.position).toBeCloseTo(ENVELOPE.panDeg, 1);
  });

  it("rests where the last goal left it, not at the centre, with no voice to attend to", () => {
    let state = realiseRestAt(realiseInput(initialRealiser(), EXPRESSIVE), { panDeg: 60, tiltDeg: 5 });
    for (let step = 0; step < 50; step += 1) state = realiseStep(state, REFERENCE_MOTION_LIMITS, FRAME_MS);
    expect(state.pan.position).toBeCloseTo(60, 5);
    // There, it breathes: a slow tilt within its share of the envelope.
    expect(Math.abs(state.tilt.position - 5)).toBeLessThanOrEqual(ENVELOPE.tiltDeg * BREATHING + 1e-9);
  });

  it("breathes once nothing has moved the head for a while, from zero, and again only after the next move", () => {
    let state = realiseInput(initialRealiser(), EXPRESSIVE);
    const tilts: number[] = [];
    for (let atMs = 0; atMs < 10_000; atMs += FRAME_MS) {
      state = realiseStep(state, REFERENCE_MOTION_LIMITS, FRAME_MS);
      tilts.push(state.tilt.position);
    }
    // Still for the first IDLE_AFTER_MS, then up and down, slowly, within its share of the envelope.
    expect(tilts.slice(0, IDLE_AFTER_MS / FRAME_MS).every((tilt) => tilt === 0)).toBe(true);
    expect(Math.max(...tilts)).toBeGreaterThan(ENVELOPE.tiltDeg * BREATHING * 0.8);
    expect(Math.min(...tilts)).toBeLessThan(-ENVELOPE.tiltDeg * BREATHING * 0.8);
    expect(Math.max(...tilts.map(Math.abs))).toBeLessThanOrEqual(ENVELOPE.tiltDeg * BREATHING + 1e-9);
    // A gesture starts the idle clock again.
    state = realiseInput(state, { type: "cue", gesture: { kind: "nod", id: "g1", intensity: 0.5 } });
    for (let atMs = 0; atMs < GESTURE_MS; atMs += FRAME_MS) state = realiseStep(state, REFERENCE_MOTION_LIMITS, FRAME_MS);
    expect(state.stillMs).toBeLessThanOrEqual(FRAME_MS);
    // Muted, attention is off and breathing is all that remains; held, it does not breathe at all.
    let muted = realiseInput(realiseInput(initialRealiser(), EXPRESSIVE), { type: "attend", azimuthDeg: 40, weight: 0 });
    for (let atMs = 0; atMs < 3_000; atMs += FRAME_MS) muted = realiseStep(muted, REFERENCE_MOTION_LIMITS, FRAME_MS);
    expect(muted.tilt.position).toBeGreaterThan(0);
    let held = realiseInput(initialRealiser(), { ...EXPRESSIVE, expressive: false });
    for (let atMs = 0; atMs < 3_000; atMs += FRAME_MS) held = realiseStep(held, REFERENCE_MOTION_LIMITS, FRAME_MS);
    expect(held.tilt.position).toBe(0);
  });

  it("sways only once the chunk sounds, within the envelope, and not while held", () => {
    const track: RealiserInput = { type: "speech", chunkId: "t1-0", frameMs: 50, levels: "9999", ageMs: -100 };
    let state = realiseInput(realiseInput(initialRealiser(), EXPRESSIVE), track);
    state = realiseStep(state, REFERENCE_MOTION_LIMITS, 50);
    expect(state.tilt.position).toBe(0);
    for (let step = 0; step < 4; step += 1) state = realiseStep(state, REFERENCE_MOTION_LIMITS, 50);
    expect(state.tilt.position).toBeGreaterThan(0);
    expect(state.tilt.position).toBeLessThanOrEqual(ENVELOPE.tiltDeg * 0.3 + 1e-9);
    // Past its end, the track is gone.
    for (let step = 0; step < 4; step += 1) state = realiseStep(state, REFERENCE_MOTION_LIMITS, 50);
    expect(state.speech).toBeUndefined();
    const held = realiseInput(realiseInput(initialRealiser(), { ...EXPRESSIVE, expressive: false }), { ...track, ageMs: 0 });
    expect(realiseStep(held, REFERENCE_MOTION_LIMITS, 50).tilt.position).toBe(0);
  });

  it("queues the next chunk's track behind the one sounding, and lets one that began take over", () => {
    const next: RealiserInput = { type: "speech", chunkId: "t1-1", frameMs: 50, levels: "99", ageMs: -50 };
    let state = realiseInput(realiseInput(initialRealiser(), EXPRESSIVE), { ...next, chunkId: "t1-0", levels: "1111", ageMs: 0 });
    state = realiseInput(realiseStep(state, REFERENCE_MOTION_LIMITS, 50), next);
    expect(state.speech?.chunkId).toBe("t1-0");
    expect(state.queued?.chunkId).toBe("t1-1");
    // Its estimated start passes while the first still sounds: it waits, then plays from its start.
    for (let step = 0; step < 3; step += 1) state = realiseStep(state, REFERENCE_MOTION_LIMITS, 50);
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
