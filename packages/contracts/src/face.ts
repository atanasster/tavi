import type {
  EmbodimentCue,
  EmbodimentExpression,
  EmbodimentGaze,
  EmbodimentGestureKind,
  EmbodimentLifecycle,
  MouthShape,
  SpeechTrack,
} from "./embodiment.js";
import { type SpringLimits, springStep, type SpringState } from "./spring.js";

/**
 * The agent's face, specified once: what every `procedural` screen draws, so the face is the same everywhere. The wire
 * says what is meant (a cue, where to attend, the speech track); this table says what it looks like, as sixteen
 * numbers a renderer draws however it draws (rounded rectangles on a mono panel, curves on a tablet).
 *
 * `faceStep` is the reference: a pure function from the frames a screen was sent and the time that passed to the
 * sixteen numbers, with no dependency, as `spring.ts` is, so a renderer in any language can be checked against the
 * numbers it gives within a tolerance: `docs/display-vectors/face.json` holds them, made from it by
 * `scripts/display-vectors.mjs`. A screen may draw its own art from the same cues; the table is the reference, not a
 * requirement.
 *
 * - A **preset** per mood, reached through the shared spring.
 * - An **overlay** per lifecycle, over the mood: listening widens the eyes and holds the gaze; thinking looks up and
 *   away and blinks slower; speaking opens the mouth with the track's levels, or shapes it with the track's mouth
 *   shapes when it has them (`FACE_MOUTH_SHAPES`); asleep closes the eyes; muted and
 *   error each add a mark (`faceMarks`) that does not rely on colour.
 * - **Gestures** as short moves of the same numbers, once per id.
 * - **Gaze** from `attend`: the azimuth and elevation, clamped to ±45° and scaled, times the weight.
 * - **Local life**: blinks, small darts and breath, the screen's own, seeded so they can be tested, never sent. With
 *   `expressive` off or reduced motion asked for, the face holds still and only changes state. Nothing flashes more
 *   than three times a second: blinks are at least a second apart.
 */

/** The sixteen numbers, in a fixed order. */
export const FACE_CHANNELS = [
  "eyeOpen",
  "eyeWidth",
  "eyeHeight",
  "eyeRound",
  "lidSlope",
  "lidRaise",
  "gazeX",
  "gazeY",
  "browHeight",
  "browAngle",
  "mouthCurve",
  "mouthWidth",
  "mouthOpen",
  "tilt",
  "squash",
  "energy",
] as const;
export type FaceChannel = (typeof FACE_CHANNELS)[number];
export type FaceNumbers = { readonly [Channel in FaceChannel]: number };

/** The channels that run from 0 to 100; the rest run from −100 to 100. */
const UNSIGNED: ReadonlySet<FaceChannel> = new Set(["eyeOpen", "eyeWidth", "eyeHeight", "eyeRound", "mouthWidth", "mouthOpen", "energy"]);

/** The range a channel is held in. */
export function faceRange(channel: FaceChannel): { readonly min: number; readonly max: number } {
  return UNSIGNED.has(channel) ? { min: 0, max: 100 } : { min: -100, max: 100 };
}

const NEUTRAL: FaceNumbers = {
  eyeOpen: 80,
  eyeWidth: 50,
  eyeHeight: 60,
  eyeRound: 60,
  lidSlope: 0,
  lidRaise: 0,
  gazeX: 0,
  gazeY: 0,
  browHeight: 0,
  browAngle: 0,
  mouthCurve: 10,
  mouthWidth: 40,
  mouthOpen: 0,
  tilt: 0,
  squash: 0,
  energy: 50,
};

/** The face for each mood, the VRM presets the cue names. */
export const FACE_PRESETS: { readonly [Mood in EmbodimentExpression]: FaceNumbers } = {
  neutral: NEUTRAL,
  happy: { ...NEUTRAL, eyeOpen: 70, eyeRound: 80, lidRaise: 30, browHeight: 20, mouthCurve: 70, mouthWidth: 55, energy: 70 },
  sad: { ...NEUTRAL, eyeOpen: 60, lidSlope: -40, browHeight: -10, browAngle: -50, mouthCurve: -60, mouthWidth: 35, gazeY: -20, energy: 20 },
  angry: {
    ...NEUTRAL,
    eyeOpen: 65,
    eyeHeight: 50,
    lidSlope: 45,
    browHeight: -30,
    browAngle: 60,
    mouthCurve: -40,
    mouthWidth: 45,
    energy: 80,
  },
  relaxed: { ...NEUTRAL, eyeOpen: 55, eyeRound: 75, lidRaise: 10, mouthCurve: 35, energy: 25 },
  surprised: {
    ...NEUTRAL,
    eyeOpen: 100,
    eyeWidth: 60,
    eyeHeight: 75,
    eyeRound: 90,
    browHeight: 60,
    mouthOpen: 45,
    mouthWidth: 30,
    energy: 85,
  },
};

/** What each lifecycle does over the mood: a channel set (`=`) or moved by (`+`). */
type Overlay = { readonly [Channel in FaceChannel]?: { readonly set: number } | { readonly add: number } };

export const FACE_OVERLAYS: { readonly [State in EmbodimentLifecycle]: Overlay } = {
  idle: {},
  listening: { eyeOpen: { add: 15 }, eyeHeight: { add: 8 }, browHeight: { add: 15 } },
  thinking: { gazeX: { set: 35 }, gazeY: { set: 40 }, browAngle: { add: -15 }, mouthWidth: { add: -10 } },
  speaking: {},
  muted: { mouthOpen: { set: 0 }, mouthWidth: { add: -15 } },
  asleep: { eyeOpen: { set: 0 }, gazeX: { set: 0 }, gazeY: { set: -20 }, mouthOpen: { set: 0 }, energy: { set: 0 } },
  error: { eyeOpen: { set: 50 }, lidSlope: { set: -30 }, browAngle: { set: -40 }, mouthCurve: { set: -30 } },
};

/** The marks a lifecycle adds beside the face, which do not rely on colour. */
export function faceMarks(lifecycle: EmbodimentLifecycle): readonly ("muted" | "error" | "asleep")[] {
  return lifecycle === "muted" || lifecycle === "error" || lifecycle === "asleep" ? [lifecycle] : [];
}

/** How long each gesture lasts, and its move at `t` (0 to 1) at full intensity, added to the face. */
export const FACE_GESTURES: {
  readonly [Gesture in EmbodimentGestureKind]: { readonly durationMs: number; readonly at: (t: number) => Partial<FaceNumbers> };
} = {
  nod: { durationMs: 600, at: (t) => ({ gazeY: -30 * Math.sin(t * 2 * Math.PI), squash: 10 * Math.sin(t * 2 * Math.PI) }) },
  shake: { durationMs: 700, at: (t) => ({ gazeX: 35 * Math.sin(t * 4 * Math.PI) }) },
  tilt: { durationMs: 900, at: (t) => ({ tilt: 30 * Math.sin(t * Math.PI) }) },
  glance: { durationMs: 800, at: (t) => ({ gazeX: 50 * Math.sin(t * Math.PI) }) },
  acknowledge: { durationMs: 500, at: (t) => ({ eyeOpen: -25 * Math.sin(t * Math.PI), mouthCurve: 25 * Math.sin(t * Math.PI) }) },
};

/** How quickly a channel settles: a lively face (high `energy`) is stiffer. */
function limitsFor(channel: FaceChannel, energy: number): SpringLimits {
  const halfLifeMs = (channel === "gazeX" || channel === "gazeY" ? 90 : 140) - energy * 0.5;
  return { halfLifeMs, ...faceRange(channel) };
}

/** The most degrees of attention the gaze follows; further is held there. */
export const FACE_GAZE_MAX_DEG = 45;
/** The shortest time between two blinks: never more than one a second. */
export const FACE_MIN_BLINK_GAP_MS = 1_000;
const BLINK_MS = 160;
const BREATH_MS = 4_000;
/** How many gesture ids a face remembers, so a gesture sent again is not done again. */
const GESTURE_MEMORY = 16;

/** The frames a screen was sent since its last step: only what changed. */
export interface FaceInputs {
  readonly cue?: EmbodimentCue;
  readonly expressive?: boolean;
  readonly gaze?: EmbodimentGaze;
  readonly speech?: SpeechTrack;
  /** The screen asks for stillness. */
  readonly reducedMotion?: boolean;
}

/** Everything a face carries from one step to the next: plain data, so a step is reproducible. */
export interface FaceState {
  readonly cue: EmbodimentCue;
  readonly expressive: boolean;
  readonly reducedMotion: boolean;
  readonly gaze?: EmbodimentGaze;
  /** The speech track playing, and how long since its first level began (may be negative: it begins later). */
  readonly speech?: { readonly track: SpeechTrack; readonly playedMs: number };
  /** A gesture under way, and how far into it. */
  readonly gesture?: { readonly kind: EmbodimentGestureKind; readonly intensity: number; readonly elapsedMs: number };
  readonly gesturesDone: readonly string[];
  readonly springs: { readonly [Channel in FaceChannel]: SpringState };
  /** Local life: the random state, the time to the next blink and dart, how far into a blink, the dart, the breath. */
  readonly life: {
    readonly seed: number;
    readonly untilBlinkMs: number;
    readonly blinkMs: number;
    readonly untilDartMs: number;
    readonly dartX: number;
    readonly breathMs: number;
  };
}

/** mulberry32: a small seeded generator any language can copy. Returns the next seed and a number in [0, 1). */
function nextRandom(seed: number): { readonly seed: number; readonly value: number } {
  const next = (seed + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { seed: next, value: ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296 };
}

/** A resting face, as a screen starts: neutral, idle, its springs at rest. */
export function initialFace(seed = 1): FaceState {
  const springs = Object.fromEntries(FACE_CHANNELS.map((channel) => [channel, { position: NEUTRAL[channel], velocity: 0 }])) as {
    [Channel in FaceChannel]: SpringState;
  };
  return {
    cue: { lifecycle: "idle", affect: { expression: "neutral" } },
    expressive: true,
    reducedMotion: false,
    gesturesDone: [],
    springs,
    life: { seed: seed >>> 0, untilBlinkMs: 2_000, blinkMs: -1, untilDartMs: 2_500, dartX: 0, breathMs: 0 },
  };
}

/** The face a cue and a gaze ask for, before gestures, speech and local life. */
export function faceTarget(cue: EmbodimentCue, gaze: EmbodimentGaze | undefined): FaceNumbers {
  const target: Record<FaceChannel, number> = { ...FACE_PRESETS[cue.affect.expression] };
  if (gaze !== undefined) {
    // From the mood's own gaze toward the attention, as far as its weight: at 0 the mood keeps its look.
    const toward = (own: number, deg: number) =>
      own + ((Math.max(-FACE_GAZE_MAX_DEG, Math.min(FACE_GAZE_MAX_DEG, deg)) / FACE_GAZE_MAX_DEG) * 100 - own) * gaze.weight;
    target.gazeX = toward(target.gazeX, gaze.azimuthDeg);
    target.gazeY = toward(target.gazeY, gaze.elevationDeg ?? 0);
  }
  for (const [channel, change] of Object.entries(FACE_OVERLAYS[cue.lifecycle]) as [FaceChannel, Overlay[FaceChannel]][]) {
    if (change === undefined) continue;
    target[channel] = "set" in change ? change.set : target[channel] + change.add;
  }
  return clampFace(target);
}

function clampFace(face: Record<FaceChannel, number>): FaceNumbers {
  for (const channel of FACE_CHANNELS) {
    const { min, max } = faceRange(channel);
    face[channel] = Math.max(min, Math.min(max, face[channel]));
  }
  return face;
}

/**
 * Each mouth shape as the face draws it: how open the mouth is, set, and how much wider (or, rounded and puckered,
 * narrower) than the mood's own.
 */
export const FACE_MOUTH_SHAPES: { readonly [Shape in MouthShape]: { readonly open: number; readonly width: number } } = {
  A: { open: 0, width: 0 },
  B: { open: 15, width: 5 },
  C: { open: 45, width: 10 },
  D: { open: 80, width: 15 },
  E: { open: 35, width: -10 },
  F: { open: 20, width: -20 },
  /** At rest: the mood's own mouth, as a silent level leaves it. */
  X: { open: 0, width: 0 },
};

/**
 * The mouth at `playedMs` into a track: its shape then, when the track has one for that frame, else its level, 0 to 9,
 * as 0 to 90 open and the mood's own width.
 */
function mouthAt(speech: NonNullable<FaceState["speech"]>): { readonly open: number; readonly width: number; readonly shaped: boolean } {
  if (speech.playedMs < 0) return { open: 0, width: 0, shaped: false };
  const frame = Math.floor(speech.playedMs / speech.track.frameMs);
  const shape = speech.track.shapes?.[frame];
  // At rest (`X`) the mouth is the mood's own, as a silent level leaves it.
  if (shape === "X") return { open: 0, width: 0, shaped: false };
  if (shape !== undefined && Object.hasOwn(FACE_MOUTH_SHAPES, shape)) return { ...FACE_MOUTH_SHAPES[shape as MouthShape], shaped: true };
  const level = speech.track.levels.charCodeAt(frame) - 48;
  return { open: Number.isInteger(level) && level >= 0 && level <= 9 ? level * 10 : 0, width: 0, shaped: false };
}

/**
 * One step of the face: the frames sent since the last step, then `dtMs` of time. Returns the next state and the
 * sixteen numbers to draw. Pure: the same state, inputs and time give the same numbers.
 */
export function faceStep(state: FaceState, inputs: FaceInputs, dtMs: number): { readonly state: FaceState; readonly face: FaceNumbers } {
  const dt = Math.max(0, dtMs);
  let { gesture, gesturesDone, speech } = state;
  const cue = inputs.cue ?? state.cue;
  const expressive = inputs.expressive ?? state.expressive;
  const reducedMotion = inputs.reducedMotion ?? state.reducedMotion;
  const gaze = inputs.gaze ?? state.gaze;
  const still = !expressive || reducedMotion;
  if (inputs.cue?.gesture !== undefined && !gesturesDone.includes(inputs.cue.gesture.id)) {
    gesturesDone = [...gesturesDone, inputs.cue.gesture.id].slice(-GESTURE_MEMORY);
    // A gesture is motion of its own: still, the face only changes state.
    if (!still) gesture = { kind: inputs.cue.gesture.kind, intensity: inputs.cue.gesture.intensity, elapsedMs: 0 };
  }
  // Told to hold still, a gesture under way stops with the rest.
  if (still) gesture = undefined;
  if (inputs.speech !== undefined) speech = { track: inputs.speech, playedMs: inputs.speech.ageMs + dt };
  else if (speech !== undefined) speech = { ...speech, playedMs: speech.playedMs + dt };
  if (speech !== undefined && speech.playedMs >= speech.track.levels.length * speech.track.frameMs) speech = undefined;
  // A track may arrive just before the cue that says it is speaking: it is kept, and moves the mouth only while speaking.
  const voiced = cue.lifecycle === "speaking" ? speech : undefined;

  const target: Record<FaceChannel, number> = { ...faceTarget(cue, gaze) };
  const mouth = voiced === undefined ? undefined : mouthAt(voiced);
  // A shape sets how open the mouth is; a level opens it at least that far.
  if (mouth !== undefined) target.mouthOpen = mouth.shaped ? mouth.open : Math.max(target.mouthOpen, mouth.open);

  // Local life, the screen's own: blinks, darts and breath. Held still, none of it runs and its clocks stop.
  let life = state.life;
  let blink = 0;
  if (!still && cue.lifecycle !== "asleep") {
    let { seed, untilBlinkMs, blinkMs, untilDartMs, dartX, breathMs } = life;
    const energy = state.springs.energy.position;
    breathMs = (breathMs + dt) % BREATH_MS;
    if (blinkMs >= 0) {
      blinkMs += dt;
      if (blinkMs >= BLINK_MS) blinkMs = -1;
    }
    untilBlinkMs -= dt;
    if (untilBlinkMs <= 0 && blinkMs < 0) {
      const roll = nextRandom(seed);
      seed = roll.seed;
      blinkMs = 0;
      // A lively face blinks more often, a thinking one less; never twice within a second.
      const gap = (2_000 + roll.value * 4_000) * (1.5 - energy / 100) * (cue.lifecycle === "thinking" ? 2 : 1);
      untilBlinkMs = Math.max(FACE_MIN_BLINK_GAP_MS, gap);
    }
    // Listening holds the gaze; elsewhere the eyes dart a little, further with energy.
    untilDartMs -= dt;
    if (untilDartMs <= 0) {
      const roll = nextRandom(seed);
      const span = nextRandom(roll.seed);
      seed = span.seed;
      dartX = cue.lifecycle === "listening" ? 0 : (roll.value * 2 - 1) * (4 + energy / 10);
      untilDartMs = 1_500 + span.value * 2_500;
    }
    if (cue.lifecycle === "listening") dartX = 0;
    life = { seed, untilBlinkMs, blinkMs, untilDartMs, dartX, breathMs };
    if (blinkMs >= 0) blink = Math.sin((blinkMs / BLINK_MS) * Math.PI);
    target.gazeX += dartX;
    target.squash += 3 * Math.sin((breathMs / BREATH_MS) * 2 * Math.PI);
  }

  const springs = {} as Record<FaceChannel, SpringState>;
  for (const channel of FACE_CHANNELS) {
    springs[channel] = springStep(state.springs[channel], target[channel], limitsFor(channel, state.springs.energy.position), dt);
  }

  const face: Record<FaceChannel, number> = Object.fromEntries(
    FACE_CHANNELS.map((channel) => [channel, springs[channel].position]),
  ) as Record<FaceChannel, number>;
  if (gesture !== undefined) {
    gesture = { ...gesture, elapsedMs: gesture.elapsedMs + dt };
    const shape = FACE_GESTURES[gesture.kind];
    if (gesture.elapsedMs >= shape.durationMs) gesture = undefined;
    else {
      const intensity = gesture.intensity;
      for (const [channel, move] of Object.entries(shape.at(gesture.elapsedMs / shape.durationMs)) as [FaceChannel, number][]) {
        face[channel] += move * intensity;
      }
    }
  }
  // The mouth follows the voice at once; a spring would lag a syllable behind. Its shape widens or narrows it from
  // the mood's width, which keeps its spring.
  if (mouth !== undefined) {
    face.mouthOpen = target.mouthOpen;
    face.mouthWidth += mouth.width;
  }
  face.eyeOpen *= 1 - blink;

  const next: FaceState = {
    cue: { lifecycle: cue.lifecycle, affect: cue.affect },
    expressive,
    reducedMotion,
    gesturesDone,
    springs,
    life,
    ...(gaze === undefined ? {} : { gaze }),
    ...(speech === undefined ? {} : { speech }),
    ...(gesture === undefined ? {} : { gesture }),
  };
  return { state: next, face: clampFace(face) };
}
