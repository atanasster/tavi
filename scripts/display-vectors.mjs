import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FACE_CHANNELS, faceStep, initialFace } from "@tavi/contracts";

/**
 * The display's test vectors (`docs/display-vectors/face.json`): each scenario's frames as a screen is sent them, and
 * the sixteen numbers `faceStep` (`face.ts` in `@tavi/contracts`) gives every `frameMs`. A renderer in any language
 * replays the same frames from the same seed and is checked against them within `tolerance`.
 *
 *     pnpm --filter @tavi/contracts run build && node scripts/display-vectors.mjs
 *
 * `tests/display-vectors.test.ts` fails when the file is not what `faceStep` gives now.
 */

export const DISPLAY_VECTORS_PATH = resolve(fileURLToPath(new URL("..", import.meta.url)), "docs", "display-vectors", "face.json");

const FRAME_MS = 20;
const SEED = 1;

const cue = (lifecycle, expression = "neutral", gesture) => ({
  cue: { lifecycle, affect: { expression }, ...(gesture === undefined ? {} : { gesture }) },
});

/** What a screen is told, and when. */
const SCENARIOS = [
  {
    name: "a turn: listening, an acknowledgement, thinking, speaking with the voice, idle",
    untilMs: 2_400,
    inputs: [
      { atMs: 0, frame: { ...cue("listening"), gaze: { azimuthDeg: 30, weight: 1 } } },
      { atMs: 400, frame: cue("thinking", "neutral", { kind: "acknowledge", intensity: 0.5, id: "g1" }) },
      { atMs: 900, frame: { speech: { chunkId: "t1-0", frameMs: 50, levels: "2468975310246897531", ageMs: 0 } } },
      { atMs: 900, frame: { ...cue("speaking"), gaze: { azimuthDeg: 30, weight: 0.3 } } },
      { atMs: 2_000, frame: cue("idle") },
    ],
  },
  {
    name: "speaking with mouth shapes, then the levels alone past their end",
    untilMs: 1_400,
    inputs: [
      {
        atMs: 0,
        frame: {
          ...cue("speaking", "happy"),
          speech: { chunkId: "t2-0", frameMs: 80, levels: "4688642468864", shapes: "XBCDCAEFBDX", ageMs: 0 },
        },
      },
      { atMs: 1_200, frame: cue("idle", "happy") },
    ],
  },
  {
    name: "sad after a failed turn, then neutral again",
    untilMs: 1_600,
    inputs: [
      { atMs: 0, frame: cue("error", "sad") },
      { atMs: 800, frame: cue("idle", "neutral") },
    ],
  },
  {
    name: "each mood from rest",
    untilMs: 2_400,
    inputs: [
      { atMs: 0, frame: cue("idle", "happy") },
      { atMs: 400, frame: cue("idle", "surprised") },
      { atMs: 800, frame: cue("idle", "angry") },
      { atMs: 1_200, frame: cue("idle", "relaxed") },
      { atMs: 1_600, frame: cue("idle", "sad") },
      { atMs: 2_000, frame: cue("idle", "neutral") },
    ],
  },
  {
    name: "attends to a voice to each side and above, clamped",
    untilMs: 1_200,
    inputs: [
      { atMs: 0, frame: { gaze: { azimuthDeg: -60, elevationDeg: 20, weight: 1 } } },
      { atMs: 600, frame: { gaze: { azimuthDeg: 20, weight: 0.5 } } },
    ],
  },
  {
    name: "a gesture sent again is done once",
    untilMs: 1_400,
    inputs: [
      { atMs: 0, frame: cue("idle", "neutral", { kind: "nod", intensity: 1, id: "g7" }) },
      { atMs: 300, frame: cue("idle", "neutral", { kind: "nod", intensity: 1, id: "g7" }) },
      { atMs: 800, frame: cue("idle", "neutral", { kind: "shake", intensity: 0.6, id: "g8" }) },
    ],
  },
  {
    name: "holds still with expressive off, and with reduced motion: no blink, no dart, no gesture",
    untilMs: 3_000,
    inputs: [
      { atMs: 0, frame: { expressive: false } },
      { atMs: 200, frame: cue("listening", "neutral", { kind: "tilt", intensity: 1, id: "g2" }) },
      { atMs: 1_500, frame: { expressive: true, reducedMotion: true } },
      { atMs: 1_700, frame: cue("idle", "happy", { kind: "glance", intensity: 1, id: "g3" }) },
    ],
  },
  {
    name: "local life at rest: blinks at least a second apart, small darts, breath",
    untilMs: 6_000,
    inputs: [],
  },
  {
    name: "asleep closes the eyes, muted is a state of its own",
    untilMs: 1_600,
    inputs: [
      { atMs: 0, frame: cue("asleep") },
      { atMs: 800, frame: cue("muted") },
    ],
  },
];

/** Rounded as the file keeps it: far finer than the tolerance. */
const round = (value) => Math.round(value * 1_000) / 1_000;

/** The faces of a scenario: the frames sent in each `frameMs` are given to the step that ends it. */
function faceTimeline(inputs, untilMs) {
  let state = initialFace(SEED);
  const faces = [];
  for (let startMs = 0; startMs < untilMs; startMs += FRAME_MS) {
    const frame = {};
    for (const input of inputs) if (input.atMs >= startMs && input.atMs < startMs + FRAME_MS) Object.assign(frame, input.frame);
    const stepped = faceStep(state, frame, FRAME_MS);
    state = stepped.state;
    faces.push(FACE_CHANNELS.map((channel) => round(stepped.face[channel])));
  }
  return faces;
}

export function displayVectors() {
  return {
    about:
      "Test vectors for a procedural screen's face, as face.ts in @tavi/contracts specifies it: each scenario's frames as a screen is sent them, from initialFace(seed), and the sixteen numbers (in the order of channels) after each frameMs; the frames sent within a frameMs are given to the step that ends it. Made by faceStep; regenerate with pnpm --filter @tavi/contracts run build, then node scripts/display-vectors.mjs.",
    seed: SEED,
    frameMs: FRAME_MS,
    tolerance: 0.5,
    channels: [...FACE_CHANNELS],
    scenarios: SCENARIOS.map(({ name, untilMs, inputs }) => ({ name, inputs, faces: faceTimeline(inputs, untilMs) })),
  };
}

/** Marks a face row while the file is written, so only rows are put on one line. */
const ROW = "face-row:";

export function serializeDisplayVectors(vectors) {
  const text = JSON.stringify(vectors, (key, value) => (key === "faces" ? value.map((face) => `${ROW}${JSON.stringify(face)}`) : value), 2);
  return `${text.replace(/"face-row:(\[[^"\]]*\])"/g, "$1")}\n`;
}

function main() {
  writeFileSync(DISPLAY_VECTORS_PATH, serializeDisplayVectors(displayVectors()));
  process.stdout.write(`wrote ${join("docs", "display-vectors", "face.json")}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
