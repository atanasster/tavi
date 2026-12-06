import type { EmbodimentGesture, EmbodimentLifecycle } from "./embodiment.js";
import type { MotionEnvelope, MotionLimits } from "./motion-protocol.js";
import { minimumJerk, type SpringState, springStep } from "./spring.js";

/**
 * How a version 3 head shows the agent's cues: the blending model of
 * DEVICE.md, as the simulated controller runs it and as a firmware author
 * can copy it: like `face.ts`, it has no runtime import but the spring, so
 * it can be copied whole. One critically damped spring per joint
 * (`spring.ts`), toward a target built in layers:
 *
 * 1. Safety: asleep, the head parks (tilted down within its envelope) and
 *    nothing else moves it; held (expressive off), it keeps the pose it has.
 * 2. Attention: toward where the voice came from, scaled by its weight, held
 *    within the envelope (or within the head's limits, with `faceVoice`).
 * 3. A gesture on top, a minimum-jerk curve out and back, done once per id;
 *    and a sway with the voice, a small tilt led by the speech track's
 *    loudness, from the moment the chunk began to sound.
 * 4. Breathing: a slow tilt (0.1 Hz) once nothing else has moved the head
 *    for 0.3 s, starting from zero so it never jumps. It is all that remains
 *    while muted, when attention is off.
 *
 * A new target is blended in by the spring itself: with a half-life of
 * 120 ms it settles within about 0.6 s, the blend between moves.
 *
 * Everything is a pure function of the frames and the time: `realiseStep`
 * steps a state by `dtMs`, so the same inputs give the same poses anywhere,
 * which is what the checked-in test vectors rely on
 * (`docs/motion-vectors/cues.json`, written by `scripts/motion-vectors.mjs`).
 * Goals (`look_at`) are not this module's: a head moving to a goal yields
 * nothing to it.
 */
export interface HeadPose {
  readonly panDeg: number;
  readonly tiltDeg: number;
}

/** The limits of the reference head the test vectors are made for: the simulated controller's. */
export const REFERENCE_MOTION_LIMITS: MotionLimits = { panDeg: 90, tiltDeg: 30, turnDeg: 180, moveCm: 100 };

export interface RealiserState {
  readonly pan: SpringState;
  readonly tilt: SpringState;
  readonly lifecycle: EmbodimentLifecycle;
  /** Whether motion nobody asked for may run now (`reflex.expressive`), and within what. */
  readonly expressive: boolean;
  readonly faceVoice: boolean;
  readonly envelope?: MotionEnvelope;
  readonly gaze?: { readonly azimuthDeg: number; readonly elevationDeg: number; readonly weight: number };
  /** The gesture under way and how far through it, and the ids already done (the latest few). */
  readonly gesture?: { readonly kind: EmbodimentGesture["kind"]; readonly intensity: number; readonly elapsedMs: number } | undefined;
  readonly done: readonly string[];
  /** The speech track playing, and how far into it (negative: it has not begun to sound yet). */
  readonly speech?: SpeechPlaying | undefined;
  /** The next chunk's track, sent while this one still sounds: it plays once this one ends, as the voice does. */
  readonly queued?: SpeechPlaying | undefined;
  /** Where the head rests with nothing to attend to: where the last goal left it. */
  readonly rest: HeadPose;
  /** How long nothing (a gesture, the voice) has moved the head: breathing starts `IDLE_AFTER_MS` in. */
  readonly stillMs: number;
}

export interface SpeechPlaying {
  readonly chunkId: string;
  readonly frameMs: number;
  readonly levels: string;
  readonly elapsedMs: number;
}

/** Whether a track still has levels to play. */
const sounding = (speech: SpeechPlaying | undefined): speech is SpeechPlaying =>
  speech !== undefined && speech.elapsedMs < speech.levels.length * speech.frameMs;

/** What the head is told, as the frames of the line carry it. */
export type RealiserInput =
  | {
      readonly type: "reflex";
      readonly faceVoice: boolean;
      readonly expressive?: boolean | undefined;
      readonly envelope?: MotionEnvelope | undefined;
    }
  | { readonly type: "cue"; readonly lifecycle?: EmbodimentLifecycle | undefined; readonly gesture?: EmbodimentGesture | undefined }
  | { readonly type: "attend"; readonly azimuthDeg: number; readonly elevationDeg?: number | undefined; readonly weight: number }
  | { readonly type: "speech"; readonly chunkId: string; readonly frameMs: number; readonly levels: string; readonly ageMs: number };

/** How fast the head settles toward its target: a setting, to be tuned on a real head. */
export const REALISE_HALF_LIFE_MS = 120;
/** How long a gesture takes, out and back. */
export const GESTURE_MS = 400;
/** How far the voice tilts the head at its loudest, as a share of the envelope's tilt. */
export const SPEECH_SWAY = 0.3;
/** How long after the last move breathing begins. */
export const IDLE_AFTER_MS = 300;
/** Breathing's rate, and how far it tilts the head as a share of the envelope's tilt. */
export const BREATHING_HZ = 0.1;
export const BREATHING = 0.15;
/** How many gesture ids are remembered, so one sent twice (a retry) is done once. */
const DONE_KEPT = 16;

export function initialRealiser(): RealiserState {
  return {
    pan: { position: 0, velocity: 0 },
    tilt: { position: 0, velocity: 0 },
    lifecycle: "idle",
    expressive: false,
    faceVoice: false,
    done: [],
    rest: { panDeg: 0, tiltDeg: 0 },
    stillMs: 0,
  };
}

/** The head at rest at `pose`, as a goal left it: the blending takes up from there, and returns there. */
export function realiseRestAt(state: RealiserState, pose: HeadPose): RealiserState {
  return { ...state, pan: { position: pose.panDeg, velocity: 0 }, tilt: { position: pose.tiltDeg, velocity: 0 }, rest: pose, stillMs: 0 };
}

/** One frame taken in. */
export function realiseInput(state: RealiserState, input: RealiserInput): RealiserState {
  if (input.type === "reflex")
    return {
      ...state,
      faceVoice: input.faceVoice,
      expressive: input.expressive === true && input.envelope !== undefined,
      ...(input.envelope === undefined ? {} : { envelope: input.envelope }),
      // Held: a gesture under way stops where it is.
      ...(input.expressive === true ? {} : { gesture: undefined }),
    };
  if (input.type === "speech") {
    const track: SpeechPlaying = { chunkId: input.chunkId, frameMs: input.frameMs, levels: input.levels, elapsedMs: input.ageMs };
    // The same chunk again is only timed anew; another that has begun to sound (an age of 0 or more) takes over.
    if (state.speech?.chunkId === input.chunkId || input.ageMs >= 0 || !sounding(state.speech))
      return { ...state, speech: track, queued: state.queued?.chunkId === input.chunkId ? undefined : state.queued };
    // Another still to come while this one sounds: it waits its turn, as the voice does.
    return { ...state, queued: track };
  }
  if (input.type === "attend")
    return { ...state, gaze: { azimuthDeg: input.azimuthDeg, elevationDeg: input.elevationDeg ?? 0, weight: input.weight } };
  let next: RealiserState = input.lifecycle === undefined ? state : { ...state, lifecycle: input.lifecycle };
  const { gesture } = input;
  if (gesture !== undefined && state.expressive && !state.done.includes(gesture.id) && next.lifecycle !== "asleep")
    next = {
      ...next,
      gesture: { kind: gesture.kind, intensity: gesture.intensity, elapsedMs: 0 },
      done: [...state.done, gesture.id].slice(-DONE_KEPT),
    };
  return next;
}

/** A gesture's offset at `elapsedMs`, out and back on a minimum-jerk curve: pan and tilt, in degrees. */
function gestureOffset(gesture: NonNullable<RealiserState["gesture"]>, envelope: MotionEnvelope): HeadPose {
  const half = GESTURE_MS / 2;
  const t = gesture.elapsedMs;
  const swing = t < half ? minimumJerk(0, 1, t / half) : minimumJerk(1, 0, (t - half) / half);
  const tilt = envelope.tiltDeg * gesture.intensity;
  const pan = envelope.panDeg * gesture.intensity;
  switch (gesture.kind) {
    case "nod":
    case "acknowledge":
      return { panDeg: 0, tiltDeg: -tilt * swing * (gesture.kind === "nod" ? 1 : 0.6) };
    case "glance":
      return { panDeg: pan * 0.5 * swing, tiltDeg: tilt * 0.3 * swing };
    case "tilt":
      return { panDeg: 0, tiltDeg: tilt * swing };
    case "shake":
      // Side to side, twice, inside the same out-and-back envelope.
      return { panDeg: pan * 0.4 * swing * Math.sin((t / GESTURE_MS) * 4 * Math.PI), tiltDeg: 0 };
  }
}

const clamp = (value: number, bound: number) => Math.max(-bound, Math.min(bound, value));

/** How far the voice tilts the head now: up with its loudness, none before the chunk sounds or after it ends. */
function swayOf(state: RealiserState, envelope: MotionEnvelope): number {
  const speech = state.speech;
  if (speech === undefined || speech.elapsedMs < 0) return 0;
  const level = speech.levels[Math.floor(speech.elapsedMs / speech.frameMs)];
  return level === undefined ? 0 : (Number(level) / 9) * SPEECH_SWAY * envelope.tiltDeg;
}

/** How far breathing tilts the head now: none until it has been still `IDLE_AFTER_MS`, then from zero, slowly. */
function breathOf(state: RealiserState, envelope: MotionEnvelope): number {
  const breathingMs = state.stillMs - IDLE_AFTER_MS;
  if (breathingMs <= 0) return 0;
  return Math.sin((2 * Math.PI * BREATHING_HZ * breathingMs) / 1_000) * BREATHING * envelope.tiltDeg;
}

/** Where the head is going now: parked asleep, else attention plus the gesture, within its bounds; undefined, held still. */
export function realiseTarget(state: RealiserState, limits: MotionLimits): HeadPose | undefined {
  const envelope = state.envelope;
  // Asleep, a head with an envelope parks within it; one without moves on its own no more.
  if (state.lifecycle === "asleep") return envelope === undefined ? undefined : { panDeg: 0, tiltDeg: -envelope.tiltDeg };
  const free = state.expressive && envelope !== undefined;
  const gaze = state.gaze === undefined || state.gaze.weight === 0 ? undefined : state.gaze;
  // Held, or no envelope, and no voice to face: no motion of its own; it stays where it is.
  if (!free && (!state.faceVoice || gaze === undefined)) return undefined;
  const reach = state.faceVoice || envelope === undefined ? { panDeg: limits.panDeg, tiltDeg: limits.tiltDeg } : envelope;
  // With no voice to attend to, back to where the last goal left it, within the head's limits.
  const attend =
    gaze === undefined
      ? state.rest
      : { panDeg: clamp(gaze.azimuthDeg, reach.panDeg) * gaze.weight, tiltDeg: clamp(gaze.elevationDeg, reach.tiltDeg) * gaze.weight };
  const bound = gaze === undefined ? { panDeg: limits.panDeg, tiltDeg: limits.tiltDeg } : reach;
  const gestured = free && state.gesture !== undefined ? gestureOffset(state.gesture, envelope) : { panDeg: 0, tiltDeg: 0 };
  const offset = { panDeg: gestured.panDeg, tiltDeg: gestured.tiltDeg + (free ? swayOf(state, envelope) + breathOf(state, envelope) : 0) };
  return { panDeg: clamp(attend.panDeg + offset.panDeg, bound.panDeg), tiltDeg: clamp(attend.tiltDeg + offset.tiltDeg, bound.tiltDeg) };
}

/** `dtMs` later: each joint a spring step toward the target, no faster than the envelope allows (`faceVoice`: the limits). */
export function realiseStep(state: RealiserState, limits: MotionLimits, dtMs: number): RealiserState {
  const target = realiseTarget(state, limits);
  // Held: it stops where it is, at once, with no drift.
  if (target === undefined)
    return {
      ...state,
      pan: { position: state.pan.position, velocity: 0 },
      tilt: { position: state.tilt.position, velocity: 0 },
      gesture: undefined,
      stillMs: 0,
    };
  // Only `faceVoice` turning toward a voice goes at the head's own speed; everything else at the envelope's.
  const facing = state.faceVoice && state.lifecycle !== "asleep" && state.gaze !== undefined && state.gaze.weight > 0;
  const speed = facing ? undefined : state.envelope?.speedDegS;
  const bound = (deg: number) => ({
    halfLifeMs: REALISE_HALF_LIFE_MS,
    min: -deg,
    max: deg,
    ...(speed === undefined ? {} : { maxSpeed: speed }),
  });
  const gesture = state.gesture === undefined ? undefined : { ...state.gesture, elapsedMs: state.gesture.elapsedMs + dtMs };
  const advance = (track: SpeechPlaying | undefined) => (track === undefined ? undefined : { ...track, elapsedMs: track.elapsedMs + dtMs });
  const current = advance(state.speech);
  const waiting = advance(state.queued);
  // The chunk ended: the next one plays now, from its start, unless it is still due later.
  const next = sounding(current) || waiting === undefined ? undefined : { ...waiting, elapsedMs: Math.min(0, waiting.elapsedMs) };
  // A gesture or the voice moving the head now: the idle clock starts again after it.
  const moved = state.gesture !== undefined || (state.speech !== undefined && state.speech.elapsedMs >= 0 && sounding(state.speech));
  return {
    ...state,
    pan: springStep(state.pan, target.panDeg, bound(limits.panDeg), dtMs),
    tilt: springStep(state.tilt, target.tiltDeg, bound(limits.tiltDeg), dtMs),
    gesture: gesture !== undefined && gesture.elapsedMs < GESTURE_MS ? gesture : undefined,
    speech: next ?? (sounding(current) ? current : undefined),
    queued: next === undefined ? waiting : undefined,
    stillMs: moved ? 0 : state.stillMs + dtMs,
  };
}

/** The pose of `state`, rounded to a tenth of a degree, as the vectors give it. */
export function poseOf(state: RealiserState): HeadPose {
  const round = (value: number) => Math.round(value * 10) / 10 || 0;
  return { panDeg: round(state.pan.position), tiltDeg: round(state.tilt.position) };
}

/** Runs timed inputs and samples the pose every `frameMs` until `untilMs`: what a test vector records. */
export function realiseTimeline(
  inputs: readonly { readonly atMs: number; readonly input: RealiserInput }[],
  limits: MotionLimits,
  frameMs: number,
  untilMs: number,
): readonly (HeadPose & { readonly atMs: number })[] {
  let state = initialRealiser();
  const poses: (HeadPose & { readonly atMs: number })[] = [];
  let next = 0;
  for (let atMs = 0; atMs <= untilMs; atMs += frameMs) {
    while (next < inputs.length && (inputs[next]?.atMs ?? Number.POSITIVE_INFINITY) <= atMs) {
      state = realiseInput(state, (inputs[next] as { readonly input: RealiserInput }).input);
      next += 1;
    }
    poses.push({ atMs, ...poseOf(state) });
    state = realiseStep(state, limits, frameMs);
  }
  return poses;
}
