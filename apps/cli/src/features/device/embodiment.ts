import {
  type ClientEvent,
  type EmbodimentCue,
  type EmbodimentExpression,
  type EmbodimentGaze,
  type EmbodimentGestureKind,
  type EmbodimentLifecycle,
  RESTING_CUE,
  type SpeechTrack,
} from "@tavi/contracts";

/**
 * The embodiment arbiter: the one place that turns what happens in a spoken
 * turn, and what the sensors say, into the agent's cues (`embodiment.ts` in
 * `@tavi/contracts`) for every body attached: a head on a motion controller,
 * a face on a screen, a sidecar's light ring. Two bodies each working out
 * "thinking" for themselves would drift apart; here it is worked out once.
 *
 * It is a pure function of the events (`reduceEmbodiment`), with no timer of
 * its own: what needs time (a nod's rate cap) reads the event's own
 * monotonic `atMs`. Nothing from the model's text reaches it, so content
 * from outside can at worst make the head nod.
 *
 * Expressive motion (idle sway, nods, turning toward a voice: motion nobody
 * asked for) is allowed only while nothing says otherwise: not while the
 * device is muted (attention is off with the microphones, though the sway
 * may stay), asleep, picked up, in quiet hours or at `minimal` board
 * pressure, and not after a spoken stop, a barge-in or a pickup until the
 * next turn starts, so the head does not drift a second after it was told to
 * hold still.
 */
export type EmbodimentEvent =
  /** The wake word was heard, or a turn began listening. */
  | { readonly kind: "wake" }
  /** Partial words: someone is speaking to the device. */
  | { readonly kind: "partial" }
  /** Their utterance ended, and a turn starts on it; `atMs` on the owner's monotonic clock. */
  | { readonly kind: "utterance"; readonly atMs: number }
  /** The reply's first words are ready, or a filler. */
  | { readonly kind: "replyStarted" }
  /** A chunk of speech began to play on the device. */
  | { readonly kind: "playbackStarted" }
  /** The chunk's loudness track, for a body to move with the voice. */
  | { readonly kind: "speechTrack"; readonly track: SpeechTrack }
  /** The turn's reply has all been said. */
  | { readonly kind: "spoken" }
  /** The turn ended without a reply: a failure the device says. */
  | { readonly kind: "turnFailed" }
  /** Someone talked over the device and stopped its turn. */
  | { readonly kind: "bargeIn" }
  /** "Stop", the emergency stop, or a spoken stop: hold still. */
  | { readonly kind: "stop" }
  | { readonly kind: "mute"; readonly on: boolean }
  | { readonly kind: "sleep"; readonly on: boolean }
  /** Where the voice came from, as the sidecar's microphone array measured it. */
  | { readonly kind: "voiceDirection"; readonly azimuthDeg: number; readonly elevationDeg?: number }
  /** The device was lifted. */
  | { readonly kind: "pickup" }
  | { readonly kind: "quietHours"; readonly on: boolean }
  /** The board's load (`device.qos`): at `minimal`, nothing expressive. */
  | { readonly kind: "boardPressure"; readonly minimal: boolean };

/** What a body is told: the cue in force, where to attend, whether it may move on its own, and the voice's loudness. */
export type EmbodimentOutput =
  | { readonly kind: "cue"; readonly cue: EmbodimentCue }
  | { readonly kind: "attend"; readonly gaze: EmbodimentGaze }
  | { readonly kind: "expressive"; readonly on: boolean }
  | { readonly kind: "speech"; readonly track: SpeechTrack };

export interface EmbodimentState {
  readonly lifecycle: EmbodimentLifecycle;
  readonly expression: EmbodimentExpression;
  /** Where attention is now; absent until a voice was heard from somewhere. */
  readonly gaze?: EmbodimentGaze;
  readonly muted: boolean;
  readonly asleep: boolean;
  readonly quietHours: boolean;
  readonly pressureMinimal: boolean;
  /** Told to hold still (a stop, a barge-in, a pickup): until the next turn starts. */
  readonly holdStill: boolean;
  /** Gestures made so far, which names the next one. */
  readonly gestures: number;
  /** When the last nod was made, on the events' monotonic clock. */
  readonly lastNodMs?: number;
}

export const INITIAL_EMBODIMENT: EmbodimentState = {
  lifecycle: RESTING_CUE.lifecycle,
  expression: RESTING_CUE.affect.expression,
  muted: false,
  asleep: false,
  quietHours: false,
  pressureMinimal: false,
  holdStill: false,
  gestures: 0,
};

/**
 * Settings, with defaults to be tuned on a real head. The nod is cue-driven, not timer-driven: only as an utterance
 * ends, and no more often than this.
 */
export const NOD_MIN_GAP_MS = 4_000;
/** How much attention stays on the voice while the agent itself speaks: less, as people look away while talking. */
export const SPEAKING_GAZE_WEIGHT = 0.3;
/** A small glance away as the agent starts thinking, as people do (the timing is a setting, not a measured fact). */
const THINKING_GLANCE_INTENSITY = 0.3;
const NOD_INTENSITY = 0.5;

/** Whether motion nobody asked for may run now. */
export function expressiveAllowed(state: EmbodimentState): boolean {
  return !state.asleep && !state.quietHours && !state.pressureMinimal && !state.holdStill;
}

function cueOf(state: EmbodimentState, gesture?: EmbodimentCue["gesture"]): EmbodimentCue {
  return { lifecycle: state.lifecycle, affect: { expression: state.expression }, ...(gesture === undefined ? {} : { gesture }) };
}

/** The weight attention has in `state`: none while muted (the microphones are off) or asleep, less while speaking. */
function gazeWeight(state: EmbodimentState): number {
  if (state.muted || state.asleep || !expressiveAllowed(state)) return 0;
  return state.lifecycle === "speaking" ? SPEAKING_GAZE_WEIGHT : 1;
}

/** Turns one event into the next state and what changed, for every body attached. */
export function reduceEmbodiment(
  state: EmbodimentState,
  event: EmbodimentEvent,
): { readonly state: EmbodimentState; readonly out: readonly EmbodimentOutput[] } {
  let next: EmbodimentState = state;
  let gesture: { readonly kind: EmbodimentGestureKind; readonly intensity: number } | undefined;
  const extra: EmbodimentOutput[] = [];
  const lifecycle = (to: EmbodimentLifecycle) => {
    // Muted or asleep is a state of its own, which only unmuting or waking leaves.
    if (!next.muted && !next.asleep) next = { ...next, lifecycle: to };
  };
  switch (event.kind) {
    case "wake":
      next = { ...next, holdStill: false };
      lifecycle("listening");
      break;
    case "partial":
      // Still held after a stop or a barge-in: the words that follow one are not yet a new turn.
      lifecycle("listening");
      break;
    case "utterance": {
      next = { ...next, holdStill: false };
      const nodded = next.lastNodMs !== undefined && event.atMs - next.lastNodMs < NOD_MIN_GAP_MS;
      if (!nodded && !next.muted && !next.asleep) {
        gesture = { kind: "acknowledge", intensity: NOD_INTENSITY };
        next = { ...next, lastNodMs: event.atMs };
      } else gesture = { kind: "glance", intensity: THINKING_GLANCE_INTENSITY };
      lifecycle("thinking");
      break;
    }
    case "replyStarted":
      lifecycle("speaking");
      break;
    case "playbackStarted":
      // A chunk still queued on the device may begin after the turn's stream ended and the agent went idle: that
      // is not a new reply, so only a turn still under way speaks.
      if (next.lifecycle === "thinking" || next.lifecycle === "speaking") lifecycle("speaking");
      break;
    case "speechTrack":
      extra.push({ kind: "speech", track: event.track });
      break;
    case "spoken":
      lifecycle("idle");
      break;
    case "turnFailed":
      lifecycle("error");
      break;
    case "bargeIn":
      next = { ...next, holdStill: true };
      lifecycle("listening");
      break;
    case "stop":
    case "pickup":
      next = { ...next, holdStill: true };
      lifecycle("idle");
      break;
    case "mute":
      next = { ...next, muted: event.on, lifecycle: event.on ? "muted" : next.asleep ? "asleep" : "idle" };
      break;
    case "sleep":
      next = { ...next, asleep: event.on, lifecycle: event.on ? "asleep" : next.muted ? "muted" : "idle" };
      break;
    case "voiceDirection":
      next = {
        ...next,
        gaze: {
          azimuthDeg: event.azimuthDeg,
          ...(event.elevationDeg === undefined ? {} : { elevationDeg: event.elevationDeg }),
          weight: 1,
        },
      };
      break;
    case "quietHours":
      next = { ...next, quietHours: event.on };
      break;
    case "boardPressure":
      next = { ...next, pressureMinimal: event.minimal };
      break;
  }
  // A gesture is motion nobody asked for: none while expressive motion is held.
  if (gesture !== undefined && !expressiveAllowed(next)) gesture = undefined;
  if (gesture !== undefined) next = { ...next, gestures: next.gestures + 1 };
  const out: EmbodimentOutput[] = [];
  if (next.lifecycle !== state.lifecycle || next.expression !== state.expression || gesture !== undefined)
    out.push({ kind: "cue", cue: cueOf(next, gesture === undefined ? undefined : { ...gesture, id: `g${String(next.gestures)}` }) });
  if (expressiveAllowed(next) !== expressiveAllowed(state)) out.push({ kind: "expressive", on: expressiveAllowed(next) });
  if (next.gaze !== undefined) {
    const gaze = { ...next.gaze, weight: gazeWeight(next) };
    if (state.gaze === undefined || JSON.stringify(gaze) !== JSON.stringify({ ...state.gaze, weight: gazeWeight(state) }))
      out.push({ kind: "attend", gaze });
  }
  return { state: next, out: [...out, ...extra] };
}

/** What a body is given as it attaches: the levels in force now, never a gesture or speech already past. */
export function embodimentLevels(state: EmbodimentState): readonly EmbodimentOutput[] {
  return [
    { kind: "cue", cue: cueOf(state) },
    { kind: "expressive", on: expressiveAllowed(state) },
    ...(state.gaze === undefined ? [] : [{ kind: "attend" as const, gaze: { ...state.gaze, weight: gazeWeight(state) } }]),
  ];
}

/**
 * What a device turn's subscription sending `events` (and ending, when `done`) means for the arbiter: its first words
 * start the agent speaking, and its end leaves it idle, or in error when the turn failed.
 */
export function embodimentOfSpeech(events: readonly ClientEvent[], done: boolean): readonly EmbodimentEvent[] {
  const said: EmbodimentEvent[] = events.some((event) => event.kind === "speech.chunk") ? [{ kind: "replyStarted" }] : [];
  if (!done) return said;
  return [...said, events.some((event) => event.kind === "task.failed") ? { kind: "turnFailed" } : { kind: "spoken" }];
}

type Diagnostic = (message: string, fields?: Record<string, unknown>) => void;

/** Each owner's arbiter, made the first time it is asked for, and where it reports a failing body: the last one given. */
const hubs = new WeakMap<object, EmbodimentHub>();
const diagnostics = new WeakMap<object, Diagnostic>();
export function embodimentOf(runtime: object, onDiagnostic?: Diagnostic): EmbodimentHub {
  if (onDiagnostic !== undefined) diagnostics.set(runtime, onDiagnostic);
  let hub = hubs.get(runtime);
  if (hub === undefined) {
    hub = createEmbodimentHub((message, fields) => diagnostics.get(runtime)?.(message, fields));
    hubs.set(runtime, hub);
  }
  return hub;
}

/** A body: it is told each output as it happens. */
export type EmbodimentBody = (output: EmbodimentOutput) => void;

export interface EmbodimentHub {
  dispatch(event: EmbodimentEvent): void;
  /** Attach a body, which is told the levels in force at once; the answer detaches it. */
  attach(body: EmbodimentBody): () => void;
  readonly state: EmbodimentState;
}

/** The arbiter with its state, fanning each output out to every body attached. A body that throws is detached. */
export function createEmbodimentHub(onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void): EmbodimentHub {
  let state = INITIAL_EMBODIMENT;
  const bodies = new Set<EmbodimentBody>();
  const tell = (body: EmbodimentBody, output: EmbodimentOutput) => {
    try {
      body(output);
    } catch (error) {
      bodies.delete(body);
      onDiagnostic?.("a body of the agent failed and was detached", { error: String(error) });
    }
  };
  return {
    dispatch(event) {
      const reduced = reduceEmbodiment(state, event);
      state = reduced.state;
      for (const output of reduced.out) for (const body of [...bodies]) if (bodies.has(body)) tell(body, output);
    },
    attach(body) {
      bodies.add(body);
      for (const output of embodimentLevels(state)) if (bodies.has(body)) tell(body, output);
      return () => bodies.delete(body);
    },
    get state() {
      return state;
    },
  };
}
