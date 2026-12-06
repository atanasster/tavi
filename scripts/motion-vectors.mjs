import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { REFERENCE_MOTION_LIMITS, realiseTimeline } from "@tavi/contracts";

/**
 * The motion test vectors (`docs/motion-vectors/cues.json`): each scenario's frames as the owner sends them to a
 * version 3 head, and the pose `realiseTimeline` (`motion-realise.ts` in `@tavi/contracts`) gives every `frameMs`. A
 * firmware in any language replays the same frames and is checked against them within `toleranceDeg`.
 *
 *     pnpm --filter @tavi/contracts run build && node scripts/motion-vectors.mjs
 *
 * `tests/motion-vectors.test.ts` fails when the file is not what the realiser gives now.
 */

export const MOTION_VECTORS_PATH = resolve(fileURLToPath(new URL("..", import.meta.url)), "docs", "motion-vectors", "cues.json");

/** The envelope the owner sends: the simulated controller's, held within its cap. */
const ENVELOPE = { panDeg: 20, tiltDeg: 10, speedDegS: 30 };
const EXPRESSIVE = { type: "reflex", faceVoice: false, expressive: true, envelope: ENVELOPE };
const FRAME_MS = 20;

/** What a head is told, and when. */
const SCENARIOS = {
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
export function motionVectors() {
  return {
    about:
      "Test vectors for a version 3 motion controller's head (docs/DEVICE.md, Blending): each scenario's frames as the owner sends them, and the head's pose every frameMs, within toleranceDeg. Made by realiseTimeline (motion-realise.ts in @tavi/contracts); regenerate with pnpm --filter @tavi/contracts run build, then node scripts/motion-vectors.mjs.",
    limits: REFERENCE_MOTION_LIMITS,
    frameMs: FRAME_MS,
    toleranceDeg: 0.5,
    scenarios: Object.entries(SCENARIOS).map(([name, { untilMs, inputs }]) => ({
      name,
      inputs,
      poses: realiseTimeline(inputs, REFERENCE_MOTION_LIMITS, FRAME_MS, untilMs),
    })),
  };
}

export function serializeMotionVectors(vectors) {
  return `${JSON.stringify(vectors, null, 2)}\n`;
}

function main() {
  writeFileSync(MOTION_VECTORS_PATH, serializeMotionVectors(motionVectors()));
  process.stdout.write(`wrote ${join("docs", "motion-vectors", "cues.json")}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
