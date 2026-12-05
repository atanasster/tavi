import { z } from "zod";

/**
 * The cues that say what the agent is doing and attending to, the same for
 * every body it has: a head on a motion controller, a face on a screen, a
 * light ring on the sidecar. A cue says what is meant; each body decides how
 * to show it (a head tilts, eyes move, a ring changes colour). The owner's
 * embodiment arbiter is the one place cues are made, from a turn's lifecycle
 * and the sensors, never from the model's text; the names are the display's
 * own (`lifecycle`, `affect`, `gaze`), so its state frame carries a cue
 * untranslated.
 *
 * - `lifecycle`: the state voice agents settle on, plus what a device needs
 *   (`muted`, `asleep`, `error`). A level: said again to a body that attaches.
 * - `affect.expression`: a mood, the VRM 1.0 expression presets. A level.
 * - `gesture`: one of a closed set, with an intensity and an id. An event:
 *   never replayed, and one sent twice (a retry) is done once.
 * - `gaze`: where to attend (azimuth, optionally elevation) and how much (a
 *   weight from 0 to 1, lowered while the agent speaks).
 * - `speech`: a loudness track for one chunk of speech and how long ago it
 *   began to play, so a body can move with the voice. An age, not a clock
 *   time: the owner's and the body's clocks never need to agree.
 */
export const EMBODIMENT_LIFECYCLES = ["idle", "listening", "thinking", "speaking", "muted", "asleep", "error"] as const;
export type EmbodimentLifecycle = (typeof EMBODIMENT_LIFECYCLES)[number];

export const EMBODIMENT_GESTURES = ["nod", "shake", "tilt", "glance", "acknowledge"] as const;
export type EmbodimentGestureKind = (typeof EMBODIMENT_GESTURES)[number];

/** VRM 1.0's expression presets: a public vocabulary a face renders as it is. */
export const EMBODIMENT_EXPRESSIONS = ["neutral", "happy", "sad", "angry", "relaxed", "surprised"] as const;
export type EmbodimentExpression = (typeof EMBODIMENT_EXPRESSIONS)[number];

/**
 * The line a spoken turn's prompt gains under `voice.moodTag`: its reply begins with a tag naming one of
 * `EMBODIMENT_EXPRESSIONS`, which the device's speech takes off (`MoodTagReader` in `@tavi/plugin-device/speech`).
 */
export const MOOD_TAG_INSTRUCTION =
  "Begin every reply with one tag for the mood of your answer, exactly one of [neutral], [happy], [sad], [angry], [relaxed] or [surprised], in English and lower case whatever language you answer in. Write it once, first, and never anywhere else; never mention it, explain it or put any other word in square brackets.";

const CueIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);

export const EmbodimentGestureSchema = z.strictObject({
  kind: z.enum(EMBODIMENT_GESTURES),
  /** How much of it: 0 barely, 1 fully. */
  intensity: z.number().min(0).max(1),
  /** Once per gesture: a body does a gesture whose id it has done already no more. */
  id: CueIdSchema,
});
export type EmbodimentGesture = z.infer<typeof EmbodimentGestureSchema>;

export const EmbodimentAffectSchema = z.strictObject({
  expression: z.enum(EMBODIMENT_EXPRESSIONS),
});
export type EmbodimentAffect = z.infer<typeof EmbodimentAffectSchema>;

export const EmbodimentGazeSchema = z.strictObject({
  /** Left (negative) or right of straight ahead, in degrees. */
  azimuthDeg: z.number().min(-180).max(180),
  /** Below (negative) or above the horizon, in degrees; absent, level. */
  elevationDeg: z.number().min(-90).max(90).optional(),
  /** How strongly to attend: 0 not at all, 1 fully. */
  weight: z.number().min(0).max(1),
});
export type EmbodimentGaze = z.infer<typeof EmbodimentGazeSchema>;

/** One cue: the levels in force now, and a gesture when one is asked for. */
export const EmbodimentCueSchema = z.strictObject({
  lifecycle: z.enum(EMBODIMENT_LIFECYCLES),
  affect: EmbodimentAffectSchema,
  gesture: EmbodimentGestureSchema.optional(),
});
export type EmbodimentCue = z.infer<typeof EmbodimentCueSchema>;

/** How long each of a speech track's levels lasts. */
export const SPEECH_FRAME_MS = 50;
/** The most levels one speech frame carries: 20 s at `SPEECH_FRAME_MS`, inside a motion line. A longer chunk is sent in parts. */
export const SPEECH_MAX_LEVELS = 400;

/**
 * The mouth's shapes, Rhubarb's seven, which VRM's five visemes and Azure's 22 fold into: `A` closed (m, b, p), `B`
 * slightly open on clenched teeth (most consonants), `C` open (eh, ae), `D` wide open (aa), `E` slightly rounded (ao,
 * er), `F` puckered (uw, ow, w), `X` at rest (a pause).
 */
export const MOUTH_SHAPES = ["A", "B", "C", "D", "E", "F", "X"] as const;
export type MouthShape = (typeof MOUTH_SHAPES)[number];
const SHAPES_PATTERN = (min: number) => new RegExp(`^[${MOUTH_SHAPES.join("")}]{${String(min)},${String(SPEECH_MAX_LEVELS)}}$`);

export const SpeechTrackSchema = z.strictObject({
  /** Which chunk of speech: the parts of one chunk share it. */
  chunkId: CueIdSchema,
  frameMs: z.number().int().min(10).max(200),
  /** One digit a frame, 0 (silent) to 9 (loudest): compact enough for a line a microcontroller reads. */
  levels: z.string().regex(new RegExp(`^[0-9]{0,${String(SPEECH_MAX_LEVELS)}}$`)),
  /**
   * The mouth's shape each frame (`MOUTH_SHAPES`), one letter a frame beside `levels`, when the voice engine gave its
   * timings. Past its last letter the levels alone move the mouth. Sent only to a screen that reads it.
   */
  shapes: z.string().regex(SHAPES_PATTERN(0)).optional(),
  /** How long ago the first level began to play, in ms; negative when it will begin that much later. */
  ageMs: z.number().int().min(-60_000).max(60_000),
});
export type SpeechTrack = z.infer<typeof SpeechTrackSchema>;

/**
 * A chunk's loudness as the sidecar measured it of the audio it synthesised (`device spoken`'s `track`): its frames
 * and their levels, from the chunk's first sample, with no id or age, which the owner adds. It wins over the track
 * the owner derives from the chunk's words.
 */
export const MeasuredSpeechSchema = z.strictObject({
  frameMs: SpeechTrackSchema.shape.frameMs,
  levels: z.string().regex(new RegExp(`^[0-9]{1,${String(SPEECH_MAX_LEVELS)}}$`)),
  /** The mouth's shape each frame, as the voice engine timed them (`SpeechTrack`'s `shapes`). */
  shapes: z.string().regex(SHAPES_PATTERN(1)).optional(),
});
export type MeasuredSpeech = z.infer<typeof MeasuredSpeechSchema>;

/** The cue every body starts from: nothing going on, nothing felt. */
export const RESTING_CUE: EmbodimentCue = { lifecycle: "idle", affect: { expression: "neutral" } };
