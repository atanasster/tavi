import { describe, expect, it } from "vitest";

import { EMBODIMENT_EXPRESSIONS, type EmbodimentCue, type EmbodimentExpression } from "../src/embodiment.js";
import {
  FACE_CHANNELS,
  FACE_GESTURES,
  FACE_MIN_BLINK_GAP_MS,
  FACE_MOUTH_SHAPES,
  FACE_PRESETS,
  type FaceInputs,
  type FaceNumbers,
  type FaceState,
  faceMarks,
  faceRange,
  faceStep,
  faceTarget,
  initialFace,
} from "../src/face.js";

const STEP_MS = 20;

/** Runs the face for `ms`, the first step taking `inputs`; returns every frame's numbers and the last state. */
function run(state: FaceState, inputs: FaceInputs, ms: number): { state: FaceState; frames: FaceNumbers[] } {
  const frames: FaceNumbers[] = [];
  let current = state;
  for (let elapsed = 0; elapsed < ms; elapsed += STEP_MS) {
    const step = faceStep(current, elapsed === 0 ? inputs : {}, STEP_MS);
    current = step.state;
    frames.push(step.face);
  }
  return { state: current, frames };
}

const cue = (expression: EmbodimentExpression, lifecycle: EmbodimentCue["lifecycle"] = "idle"): EmbodimentCue => ({
  lifecycle,
  affect: { expression },
});

/** The largest gap between two faces, over every channel. */
const gap = (a: FaceNumbers, b: FaceNumbers) => Math.max(...FACE_CHANNELS.map((channel) => Math.abs(a[channel] - b[channel])));

describe("the face", () => {
  it("has a preset for every mood, each within the channels' ranges", () => {
    for (const mood of EMBODIMENT_EXPRESSIONS) {
      for (const channel of FACE_CHANNELS) {
        const { min, max } = faceRange(channel);
        expect(FACE_PRESETS[mood][channel]).toBeGreaterThanOrEqual(min);
        expect(FACE_PRESETS[mood][channel]).toBeLessThanOrEqual(max);
      }
    }
  });

  it.each(EMBODIMENT_EXPRESSIONS.map((mood) => [mood]))("reaches %s from neutral inside a second", (mood) => {
    // Still, so only the spring moves it: local life would add its own small moves.
    const { frames } = run(initialFace(), { cue: cue(mood), expressive: false }, 1_000);
    expect(gap(frames.at(-1) as FaceNumbers, faceTarget(cue(mood), undefined))).toBeLessThan(2);
  });

  it("holds still with expressive off: once settled, nothing moves on its own", () => {
    const settled = run(initialFace(7), { cue: cue("happy"), expressive: false }, 1_500).state;
    const { frames } = run(settled, {}, 20_000);
    for (const frame of frames) expect(gap(frame, frames[0] as FaceNumbers)).toBeLessThan(0.5);
  });

  it("holds still with reduced motion asked for, though expressive is on", () => {
    const settled = run(initialFace(7), { cue: cue("neutral"), expressive: true, reducedMotion: true }, 1_500).state;
    const { frames } = run(settled, { cue: { ...cue("neutral"), gesture: { kind: "nod", intensity: 1, id: "g1" } } }, 10_000);
    for (const frame of frames) expect(gap(frame, frames[0] as FaceNumbers)).toBeLessThan(0.5);
  });

  it("blinks on its own when expressive, never more than once a second, the same for the same seed", () => {
    const blinks = (seed: number) => {
      const { frames } = run(initialFace(seed), { cue: cue("neutral") }, 30_000);
      const closed = frames.map((frame, index) => (frame.eyeOpen < 20 ? index : -1)).filter((index) => index >= 0);
      // A blink's first closed frame.
      return closed.filter((index, at) => at === 0 || index - (closed[at - 1] as number) > 1).map((index) => index * STEP_MS);
    };
    const times = blinks(3);
    expect(times.length).toBeGreaterThan(2);
    for (let at = 1; at < times.length; at += 1) {
      expect((times[at] as number) - (times[at - 1] as number)).toBeGreaterThanOrEqual(FACE_MIN_BLINK_GAP_MS - STEP_MS);
    }
    expect(blinks(3)).toEqual(times);
    expect(blinks(4)).not.toEqual(times);
  });

  it("closes its eyes asleep, and marks asleep, muted and an error beside the face", () => {
    const { frames } = run(initialFace(), { cue: cue("happy", "asleep") }, 1_500);
    expect((frames.at(-1) as FaceNumbers).eyeOpen).toBeLessThan(2);
    expect(faceMarks("asleep")).toEqual(["asleep"]);
    expect(faceMarks("muted")).toEqual(["muted"]);
    expect(faceMarks("error")).toEqual(["error"]);
    expect(faceMarks("speaking")).toEqual([]);
  });

  it("looks up and away while thinking, and widens its eyes while listening", () => {
    const neutral = faceTarget(cue("neutral"), undefined);
    const thinking = faceTarget(cue("neutral", "thinking"), undefined);
    expect(thinking.gazeY).toBeGreaterThan(neutral.gazeY);
    expect(thinking.gazeX).not.toBe(neutral.gazeX);
    expect(faceTarget(cue("neutral", "listening"), undefined).eyeOpen).toBeGreaterThan(neutral.eyeOpen);
  });

  it("turns its gaze with attention, clamped at 45 degrees and scaled by the weight", () => {
    expect(faceTarget(cue("neutral"), { azimuthDeg: 45, weight: 1 }).gazeX).toBe(100);
    expect(faceTarget(cue("neutral"), { azimuthDeg: 90, weight: 1 }).gazeX).toBe(100);
    expect(faceTarget(cue("neutral"), { azimuthDeg: -45, weight: 0.5 }).gazeX).toBe(-50);
    expect(faceTarget(cue("neutral"), { azimuthDeg: 0, elevationDeg: 45, weight: 1 }).gazeY).toBe(100);
    // At no weight the mood keeps its own look: sad looks down.
    expect(faceTarget(cue("sad"), { azimuthDeg: 30, weight: 0 }).gazeY).toBe(FACE_PRESETS.sad.gazeY);
    expect(faceTarget(cue("sad"), { azimuthDeg: 30, weight: 0 }).gazeX).toBe(FACE_PRESETS.sad.gazeX);
  });

  it("moves its mouth with the speech track while speaking, from when it begins to sound", () => {
    const speaking = cue("neutral", "speaking");
    const track = { chunkId: "c1", frameMs: 50, levels: "0909", ageMs: -100 };
    const { frames } = run(initialFace(), { cue: speaking, speech: track, expressive: false }, 1_200);
    // Each frame is drawn at its step's end. Silent for the first 100 ms; then levels 0, 9, 0, 9 for 50 ms each.
    const mouth = frames.map((frame) => Math.round(frame.mouthOpen));
    expect(mouth.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(mouth[7]).toBe(90);
    expect(mouth[9]).toBe(0);
    expect(mouth[12]).toBe(90);
    // The track ended at 300 ms: the mouth settles closed.
    expect(mouth.at(-1)).toBeLessThan(5);
  });

  it("shapes its mouth with the track's mouth shapes while speaking, and with its levels past their end", () => {
    const speaking = cue("neutral", "speaking");
    const track = { chunkId: "c1", frameMs: 100, levels: "999999", shapes: "ADFX", ageMs: 0 };
    const { frames } = run(initialFace(), { cue: speaking, speech: track, expressive: false }, 1_000);
    const at = (ms: number) => frames[ms / STEP_MS - 1] as FaceNumbers;
    const width = FACE_PRESETS.neutral.mouthWidth;
    // A shape sets how open the mouth is, even under a loud level: A closed, D wide open, F puckered, X at rest.
    expect(Math.round(at(60).mouthOpen)).toBe(FACE_MOUTH_SHAPES.A.open);
    expect(Math.round(at(160).mouthOpen)).toBe(FACE_MOUTH_SHAPES.D.open);
    expect(Math.round(at(160).mouthWidth)).toBe(width + FACE_MOUTH_SHAPES.D.width);
    expect(Math.round(at(260).mouthWidth)).toBe(width + FACE_MOUTH_SHAPES.F.width);
    expect(Math.round(at(360).mouthOpen)).toBe(0);
    // Past the shapes, the levels move it again; past the levels, it settles at the mood's own.
    expect(Math.round(at(460).mouthOpen)).toBe(90);
    expect(Math.round(at(460).mouthWidth)).toBe(width);
    expect(at(980).mouthOpen).toBeLessThan(5);
  });

  it("leaves the mood's own mouth at rest (X), as a silent level does", () => {
    const speaking = cue("surprised", "speaking");
    const shaped = run(
      initialFace(),
      { cue: speaking, speech: { chunkId: "c", frameMs: 100, levels: "0000", shapes: "XXXX", ageMs: 0 } },
      300,
    );
    const levels = run(initialFace(), { cue: speaking, speech: { chunkId: "c", frameMs: 100, levels: "0000", ageMs: 0 } }, 300);
    expect(shaped.frames.at(-1)?.mouthOpen).toBe(levels.frames.at(-1)?.mouthOpen);
    expect(shaped.frames.at(-1)?.mouthWidth).toBe(levels.frames.at(-1)?.mouthWidth);
  });

  it("gives every mouth shape an opening and a width within the mouth's range", () => {
    for (const shape of Object.values(FACE_MOUTH_SHAPES)) {
      expect(shape.open).toBeGreaterThanOrEqual(faceRange("mouthOpen").min);
      expect(shape.open).toBeLessThanOrEqual(faceRange("mouthOpen").max);
      expect(Math.abs(shape.width)).toBeLessThanOrEqual(20);
    }
  });

  it("does a gesture once per id, and only while expressive", () => {
    const settled = run(initialFace(), { cue: cue("neutral"), expressive: false }, 1_000).state;
    const nod = { ...cue("neutral"), gesture: { kind: "nod", intensity: 1, id: "g1" } } as const;
    const moved = (state: FaceState) =>
      Math.max(...run(state, { cue: nod, expressive: true }, FACE_GESTURES.nod.durationMs).frames.map((frame) => Math.abs(frame.gazeY)));
    expect(moved(settled)).toBeGreaterThan(20);
    const done = run(settled, { cue: nod, expressive: true }, 1_000).state;
    expect(moved(done)).toBeLessThan(15);
    const still = run(settled, { cue: nod, expressive: false }, FACE_GESTURES.nod.durationMs).frames;
    expect(Math.max(...still.map((frame) => Math.abs(frame.gazeY)))).toBeLessThan(1);
  });

  it("stops a gesture under way when told to hold still", () => {
    const settled = run(initialFace(), { cue: cue("neutral"), expressive: false }, 1_000).state;
    const nod = { ...cue("neutral"), gesture: { kind: "nod", intensity: 1, id: "g2" } } as const;
    const started = run(settled, { cue: nod, expressive: true }, 100).state;
    const { frames } = run(started, { expressive: false }, FACE_GESTURES.nod.durationMs);
    expect(Math.max(...frames.slice(2).map((frame) => Math.abs(frame.gazeY - (frames[1] as FaceNumbers).gazeY)))).toBeLessThan(1);
  });

  it("keeps a speech track that arrives just before the cue that says it is speaking", () => {
    const track = { chunkId: "c2", frameMs: 50, levels: "9999999999", ageMs: 0 };
    const early = faceStep(initialFace(), { cue: cue("neutral", "thinking"), speech: track, expressive: false }, STEP_MS);
    expect(Math.round(early.face.mouthOpen)).toBeLessThan(5);
    expect(Math.round(faceStep(early.state, { cue: cue("neutral", "speaking") }, STEP_MS).face.mouthOpen)).toBe(90);
  });

  it("is pure: the same state, inputs and time give the same numbers", () => {
    const state = run(initialFace(9), { cue: cue("sad", "thinking") }, 3_000).state;
    expect(faceStep(state, {}, 20)).toEqual(faceStep(state, {}, 20));
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });
});
