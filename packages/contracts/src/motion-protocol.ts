import { z } from "zod";

import { utf8Bytes } from "./content-label.js";
import { DISPLAY_DEFAULT_LINE, DisplayCapabilitiesSchema, DISPLAY_STATE_FRAMES, DisplayInputSchema } from "./display.js";
import {
  EMBODIMENT_EXPRESSIONS,
  EMBODIMENT_LIFECYCLES,
  EmbodimentGazeSchema,
  EmbodimentGestureSchema,
  SpeechTrackSchema,
} from "./embodiment.js";

/**
 * The line protocol between a device's owner and its actuator controller (a
 * microcontroller that runs the motor loops: an ESP32 or an RP2040 on USB
 * serial). Each frame is one line, `<version> <seq> <type> <json>*<crc>\n`:
 * the protocol version, a sequence number the sender counts up, the frame's
 * type, its fields as JSON, and the CRC-16/CCITT-FALSE of everything before
 * the `*`, as four upper-case hex digits. A frame that fails its checksum, or
 * of another version, is refused, never half-read.
 *
 * The owner sends `hello`, framed as version 1 so any controller reads it,
 * again every `MOTION_HELLO_RESEND_MS` until answered (a board that resets
 * as its port opens misses the first while it boots), then `beat` every `MOTION_HEARTBEAT_MS`, and `goal` and `stop` as the
 * motion tools call them. The controller answers `hello` in the version the
 * hello came in, naming the highest version it speaks and its limits, and
 * numbers its frames from 1 again each time it boots, so the owner tells a
 * late answer to a hello said again from a restart; from
 * then on both sides speak the lower of the two versions. It sends `status`
 * for each goal as it ends, and `error` for a frame it refused. It stops every
 * motor when no frame has come for `MOTION_HEARTBEAT_TIMEOUT_MS`: an owner
 * that hangs or is killed stops the device. Its emergency stop cuts the
 * motors' power in hardware, with no software in the way.
 *
 * Version 2 adds `reflex` (owner: which of the controller's own behaviours
 * are on, `MOTION_REFLEXES`) and `telemetry` (controller: its pose, the
 * nearest obstacle, a pickup, tap or tilt, its battery), at most
 * `MOTION_TELEMETRY_PER_SECOND` a second, or sooner on an event. A version 1
 * controller keeps working with neither.
 *
 * Version 3 carries the agent's cues (`embodiment.ts`) to a head, and makes
 * the controller's liveness something the owner can see. Its `hello` adds the
 * controller's own deadman (`deadmanMs`, at most `MOTION_V3_MAX_DEADMAN_MS`
 * while wheels can move), the envelope it keeps motion nobody asked for
 * within (`envelope`), and which cues it shows (`cues`). The owner numbers
 * each `beat` (`n`), beats at a third of the deadman, and the controller
 * answers each with the same number, which gives the owner liveness and a
 * round-trip time: one that answers nothing for `MOTION_V3_LIVENESS_MS` is
 * dropped. The owner sends `cue` (lifecycle and mood, levels sent on
 * change and again after a reconnect; a gesture, an event done once per id),
 * `attend` (where to look and how much, at most
 * `MOTION_ATTEND_PER_SECOND` a second, dropped rather than queued on a busy
 * line) and `speech` (a chunk's loudness track and how long ago it began to
 * play). A `goal` may carry `durationMs`. `telemetry` adds `moving` (whether
 * anything moves, which times the deadman) and `fault` (`stall`, `overheat`,
 * `undervoltage`: a current or torque limit, or a supply, tripped). Versions 1
 * and 2 keep working unchanged.
 *
 * Version 4 carries a screen on the same line (`display.ts`). The controller's `hello` may carry `display`, the
 * screen's capabilities, and in version 4 `limits` is optional: a board with a screen and no motors sends none, and
 * is offered no motion. A board with both sends both. The owner adds `scene`, `caption`, `card`, `status` and
 * `clear`, each the display frame of that name under its own key; `cue`, `attend` and `speech` are version 3's. The
 * controller adds `input`, a touch or a button on the screen. A line is at most the board's `maxLine`
 * (`MOTION_MAX_LINE` unless it says more), counted in UTF-8 bytes. Beats, the resent hello and the checksum are
 * unchanged, and versions 1 to 3 keep working unchanged.
 */
export const MOTION_PROTOCOL_VERSION = 4;
/** The oldest version the owner speaks, and the one every `hello` is framed in. */
export const MOTION_PROTOCOL_MIN_VERSION = 1;
/** How often the owner says `hello` again until the controller answers. */
export const MOTION_HELLO_RESEND_MS = 250;
/** How often the owner tells the controller it is alive. */
export const MOTION_HEARTBEAT_MS = 200;
/** How long the controller waits for any frame before it stops every motor. */
export const MOTION_HEARTBEAT_TIMEOUT_MS = 1_000;
/**
 * How long a version 3 controller may leave the owner's beats unanswered before the owner takes it for gone and drops
 * the line: its goals fail at once instead of at their timeout, and the line is opened again.
 */
export const MOTION_V3_LIVENESS_MS = 1_000;

/** How often the owner beats: at a third of a version 3 controller's own deadman, else every `MOTION_HEARTBEAT_MS`. */
export function motionBeatMs(deadmanMs: number | undefined): number {
  return deadmanMs === undefined ? MOTION_HEARTBEAT_MS : Math.max(1, Math.floor(deadmanMs / 3));
}
/** The longest line either side sends or reads, its newline excluded, unless a version 4 screen says it reads more. */
export const MOTION_MAX_LINE = DISPLAY_DEFAULT_LINE;

/** The goals the motion tools ask for: high-level, the controller works out the motors. */
export const MOTION_GOALS = ["look_at", "turn", "move"] as const;
export type MotionGoalKind = (typeof MOTION_GOALS)[number];

/** How a goal ended: reached, blocked by something in the way, held at a limit, or stopped (a `stop`, the heartbeat, the emergency stop). */
export const MOTION_OUTCOMES = ["done", "blocked", "limit", "stopped"] as const;
export type MotionOutcome = (typeof MOTION_OUTCOMES)[number];

/** Why the controller refused a frame. */
export const MOTION_ERRORS = ["checksum", "version", "malformed", "busy"] as const;

/**
 * The controller's own behaviours, which run with no owner in the loop (version 2): `faceVoice` turns the head
 * toward the direction a voice came from, within its pan and tilt limits (never a turn or a move); `stopOnPickup`
 * stops every motor when the device is lifted. Version 3 adds `expressive`: motion nobody asked for (idle sway, a
 * nod, turning toward a voice), head only and inside the smaller of the controller's envelope and the owner's
 * (`MOTION_EXPRESSIVE_CAP`); only for a controller that declares an envelope. The owner only turns them on or off
 * (`reflex`).
 */
export const MOTION_REFLEXES = ["faceVoice", "stopOnPickup", "expressive"] as const;
export type MotionReflex = (typeof MOTION_REFLEXES)[number];
/** `motion.reflexes`: the reflexes a workspace turns on; the rest are off. */
export const MotionReflexesSchema = z.array(z.enum(MOTION_REFLEXES)).max(MOTION_REFLEXES.length);
/**
 * With a controller attached, a lifted device stops, and a version 3 head moves a little on its own inside its
 * envelope; it turns fully toward a voice only when asked to (`faceVoice`).
 */
export const DEFAULT_MOTION_REFLEXES: readonly MotionReflex[] = ["stopOnPickup", "expressive"];

/** What a controller's telemetry may say happened to it (version 2). */
export const MOTION_TELEMETRY_EVENTS = ["pickup", "tap", "tilt"] as const;
export type MotionTelemetryEvent = (typeof MOTION_TELEMETRY_EVENTS)[number];
/** The most telemetry frames a controller sends a second, an event aside. */
export const MOTION_TELEMETRY_PER_SECOND = 5;
/** The frames version 1 does not have: on a version 1 line they are malformed. */
const VERSION_2_FRAMES: readonly string[] = ["reflex", "telemetry"];
/** The frames versions 1 and 2 do not have. */
const VERSION_3_FRAMES: readonly string[] = ["cue", "attend", "speech"];
/**
 * The frames versions 1 to 3 do not have: a screen's. The owner's `status` (the screen's marks) shares its name with
 * the controller's (a goal's outcome), so it is told apart by its `status` field once read.
 */
const VERSION_4_FRAMES: readonly string[] = ["scene", "caption", "card", "clear", "input"];

/** The longest deadman a version 3 controller may name while its wheels can move. */
export const MOTION_V3_MAX_DEADMAN_MS = 500;
/** The most `attend` frames the owner sends a second. */
export const MOTION_ATTEND_PER_SECOND = 10;
/** What a version 3 controller's telemetry may say tripped. */
export const MOTION_FAULTS = ["stall", "overheat", "undervoltage"] as const;
export type MotionFault = (typeof MOTION_FAULTS)[number];
/** The cues a version 3 controller may say it shows. */
export const MOTION_CUE_KINDS = ["lifecycle", "expression", "gesture", "attend", "speech"] as const;
export type MotionCueKind = (typeof MOTION_CUE_KINDS)[number];

/** The room a version 3 controller gives motion nobody asked for (idle sway, nods, turning toward a voice): head only. */
export const MotionEnvelopeSchema = z.strictObject({
  panDeg: z.number().min(0).max(90),
  tiltDeg: z.number().min(0).max(45),
  speedDegS: z.number().positive().max(360),
});
export type MotionEnvelope = z.infer<typeof MotionEnvelopeSchema>;

/** The owner's own cap on expressive motion, a setting to tune on a real head: the controller's envelope is held within it. */
export const MOTION_EXPRESSIVE_CAP: MotionEnvelope = { panDeg: 20, tiltDeg: 10, speedDegS: 30 };

/** The smaller of the controller's envelope and the owner's cap, each bound on its own. */
export function expressiveEnvelope(declared: MotionEnvelope, cap: MotionEnvelope = MOTION_EXPRESSIVE_CAP): MotionEnvelope {
  return {
    panDeg: Math.min(declared.panDeg, cap.panDeg),
    tiltDeg: Math.min(declared.tiltDeg, cap.tiltDeg),
    speedDegS: Math.min(declared.speedDegS, cap.speedDegS),
  };
}

/** The furthest each goal may go, as the controller reports them: it holds a goal past them at the limit. */
export const MotionLimitsSchema = z.strictObject({
  panDeg: z.number().min(0).max(180),
  tiltDeg: z.number().min(0).max(90),
  turnDeg: z.number().min(0).max(180),
  moveCm: z.number().min(0).max(500),
});
export type MotionLimits = z.infer<typeof MotionLimitsSchema>;
/** The limits of a version 4 board that names none, a screen with no motors: it moves nothing. */
export const MOTION_NO_LIMITS: MotionLimits = { panDeg: 0, tiltDeg: 0, turnDeg: 0, moveCm: 0 };

const GoalIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
/** Version 3: arrive this long after the goal starts, on a minimum-jerk curve, rather than as fast as it can. */
const DurationSchema = z.number().int().min(50).max(60_000).optional();

export const MotionGoalSchema = z.discriminatedUnion("goal", [
  z.strictObject({
    goal: z.literal("look_at"),
    goalId: GoalIdSchema,
    panDeg: z.number().min(-180).max(180),
    tiltDeg: z.number().min(-90).max(90),
    durationMs: DurationSchema,
  }),
  z.strictObject({ goal: z.literal("turn"), goalId: GoalIdSchema, degrees: z.number().min(-360).max(360), durationMs: DurationSchema }),
  z.strictObject({
    goal: z.literal("move"),
    goalId: GoalIdSchema,
    distanceCm: z.number().min(-1000).max(1000),
    durationMs: DurationSchema,
  }),
]);
export type MotionGoal = z.infer<typeof MotionGoalSchema>;

/** What the owner sends. */
export const OwnerMotionFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("hello") }),
  /** `n` (version 3): the beat's number, which the controller answers with. */
  z.strictObject({ type: z.literal("beat"), n: z.number().int().min(0).optional() }),
  z.strictObject({ type: z.literal("goal"), goal: MotionGoalSchema }),
  z.strictObject({ type: z.literal("stop") }),
  /**
   * Version 3 adds `expressive` (whether motion nobody asked for may run now: the reflex on, and nothing holding it,
   * such as a stop, quiet hours or sleep) and the `envelope` it keeps within; a version 2 line carries neither.
   */
  z.strictObject({
    type: z.literal("reflex"),
    faceVoice: z.boolean(),
    stopOnPickup: z.boolean(),
    expressive: z.boolean().optional(),
    envelope: MotionEnvelopeSchema.optional(),
  }),
  /** Version 3: the levels in force, and a gesture when one is asked for; each part absent is unchanged. */
  z.strictObject({
    type: z.literal("cue"),
    lifecycle: z.enum(EMBODIMENT_LIFECYCLES).optional(),
    expression: z.enum(EMBODIMENT_EXPRESSIONS).optional(),
    gesture: EmbodimentGestureSchema.optional(),
  }),
  z.strictObject({ type: z.literal("attend"), ...EmbodimentGazeSchema.shape }),
  z.strictObject({ type: z.literal("speech"), ...SpeechTrackSchema.shape }),
  /** Version 4: a screen's scene, caption, card, status and clear. */
  ...DISPLAY_STATE_FRAMES,
]);
export type OwnerMotionFrame = z.infer<typeof OwnerMotionFrameSchema>;

/** What the controller sends. */
export const ControllerMotionFrameSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("hello"),
      version: z.number().int().min(1),
      /** Required before version 4; from version 4, absent for a board with no motors. */
      limits: MotionLimitsSchema.optional(),
      /** Version 3: how long it waits for a frame before it stops every motor. */
      deadmanMs: z.number().int().min(100).max(1_000).optional(),
      /** Version 3: the room it gives motion nobody asked for; absent, it makes none. */
      envelope: MotionEnvelopeSchema.optional(),
      /** Version 3: the cues it shows. */
      cues: z.array(z.enum(MOTION_CUE_KINDS)).max(MOTION_CUE_KINDS.length).optional(),
      /** Version 4: the screen it drives, which makes it a display. */
      display: DisplayCapabilitiesSchema.optional(),
    })
    .refine((hello) => hello.version >= 4 || hello.limits !== undefined, "a controller before version 4 names its limits")
    .refine((hello) => hello.version >= 4 || hello.display === undefined, "only a version 4 controller has a screen"),
  /** Version 3: a beat answered, with its number. */
  z.strictObject({ type: z.literal("beat"), n: z.number().int().min(0) }),
  z.strictObject({ type: z.literal("status"), goalId: GoalIdSchema, outcome: z.enum(MOTION_OUTCOMES) }),
  z.strictObject({ type: z.literal("error"), error: z.enum(MOTION_ERRORS), seq: z.number().int().min(0).optional() }),
  z.strictObject({
    type: z.literal("telemetry"),
    panDeg: z.number().min(-180).max(180).optional(),
    tiltDeg: z.number().min(-90).max(90).optional(),
    obstacleCm: z.number().min(0).max(10_000).optional(),
    event: z.enum(MOTION_TELEMETRY_EVENTS).optional(),
    batteryPct: z.number().min(0).max(100).optional(),
    charging: z.boolean().optional(),
    /** Version 3: whether any motor is moving now. */
    moving: z.boolean().optional(),
    /** Version 3: a limit that tripped, said once as it trips. */
    fault: z.enum(MOTION_FAULTS).optional(),
  }),
  /** Version 4: what a person did on the screen. */
  z.strictObject({ type: z.literal("input"), input: DisplayInputSchema }),
]);
export type ControllerMotionFrame = z.infer<typeof ControllerMotionFrameSchema>;

/** CRC-16/CCITT-FALSE's step for each byte, worked out once: a frame costs one lookup a byte. */
const CRC_TABLE = Uint16Array.from({ length: 256 }, (_, byte) => {
  let crc = byte << 8;
  for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  return crc;
});
const UTF8 = new TextEncoder();

/** CRC-16/CCITT-FALSE (polynomial 0x1021, initial 0xFFFF) of `text`'s UTF-8 bytes: what a microcontroller computes cheaply. */
export function motionChecksum(text: string): string {
  let crc = 0xffff;
  for (const byte of UTF8.encode(text)) crc = ((crc << 8) & 0xffff) ^ (CRC_TABLE[((crc >> 8) ^ byte) & 0xff] as number);
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** One frame as its line in `version` (this owner's own by default), without the newline. */
export function encodeMotionFrame(
  seq: number,
  frame: OwnerMotionFrame | ControllerMotionFrame,
  version: number = MOTION_PROTOCOL_VERSION,
): string {
  const { type, ...fields } = frame;
  const body = `${String(version)} ${String(seq)} ${type} ${JSON.stringify(fields)}`;
  return `${body}*${motionChecksum(body)}`;
}

export type DecodedMotionLine<Frame> =
  | { readonly ok: true; readonly seq: number; readonly version: number; readonly frame: Frame }
  | { readonly ok: false; readonly error: (typeof MOTION_ERRORS)[number]; readonly seq?: number };

/** A line's parts, its checksum held; or why it could not be read, with its number where it had one. */
export type SplitLine =
  | {
      readonly ok: true;
      readonly version: number;
      readonly seq: number;
      readonly type: string;
      /** The fields' JSON, not read yet: a version's say comes before what its fields hold. */
      readonly json: string;
    }
  | { readonly ok: false; readonly error: "malformed" | "checksum" };

/**
 * A line of this framing, `<version> <seq> <type> <fields as JSON>*<checksum>`, cut into its parts: refused when it is
 * over `maxLine` UTF-8 bytes, when its checksum is wrong and when it has not that form. What the version and the type may
 * be is the protocol's to say, and then whether the fields are JSON (`lineFields`).
 */
export function splitLine(line: string, maxLine: number): SplitLine {
  const star = line.lastIndexOf("*");
  if (line.length > maxLine || star < 0 || utf8Bytes(line) > maxLine) return { ok: false, error: "malformed" };
  const body = line.slice(0, star);
  if (line.slice(star + 1).toUpperCase() !== motionChecksum(body)) return { ok: false, error: "checksum" };
  const match = /^(\d+) (\d+) ([a-z_]+) (\{.*\})$/.exec(body);
  if (match === null) return { ok: false, error: "malformed" };
  const [, version, seq, type, json] = match as unknown as [string, string, string, string, string];
  return { ok: true, version: Number(version), seq: Number(seq), type, json };
}

/** The fields of a line `splitLine` cut, or `undefined` when they are no JSON. */
export function lineFields(json: string): Readonly<Record<string, unknown>> | undefined {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * A line read as `schema`'s frame: refused for a wrong checksum, a version outside `MOTION_PROTOCOL_MIN_VERSION` to
 * `maxVersion`, a frame its version does not have, a line longer than `maxLine` UTF-8 bytes, or anything malformed.
 */
export function decodeMotionLine<Frame>(
  line: string,
  schema: z.ZodType<Frame>,
  maxVersion: number = MOTION_PROTOCOL_VERSION,
  maxLine: number = MOTION_MAX_LINE,
): DecodedMotionLine<Frame> {
  const split = splitLine(line, maxLine);
  if (!split.ok) return split;
  const { seq, version, type, json } = split;
  if (version < MOTION_PROTOCOL_MIN_VERSION || version > maxVersion) return { ok: false, error: "version", seq };
  if (version < 2 && VERSION_2_FRAMES.includes(type)) return { ok: false, error: "malformed", seq };
  if (version < 3 && VERSION_3_FRAMES.includes(type)) return { ok: false, error: "malformed", seq };
  if (version < 4 && VERSION_4_FRAMES.includes(type)) return { ok: false, error: "malformed", seq };
  const fields = lineFields(json);
  if (fields === undefined) return { ok: false, error: "malformed", seq };
  const parsed = schema.safeParse({ ...fields, type });
  if (parsed.success && version < 4 && type === "status" && typeof (parsed.data as { status?: unknown }).status === "object")
    return { ok: false, error: "malformed", seq };
  return parsed.success ? { ok: true, seq, version, frame: parsed.data } : { ok: false, error: "malformed", seq };
}

/**
 * Cuts a stream of text into lines, as both ends read the line: each whole
 * line goes to `onLine` without its `\r\n` or `\n`. A line that grows past
 * `maxLine` characters is dropped whole, up to its newline, and never held: at
 * most one line's worth is ever buffered, whatever size the chunks come in.
 * (Its bytes are counted as it is decoded.)
 */
export function motionLineReader(onLine: (line: string) => void, maxLine: number = MOTION_MAX_LINE): (chunk: string) => void {
  /** The longest line the reader holds: a frame, and the `\r` a CRLF line ends in before its newline. */
  const LONGEST_READ = maxLine + 1;
  let buffered = "";
  /** The line now arriving is already too long: the rest of it, to its newline, is dropped. */
  let discarding = false;
  return (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf("\n"); end >= 0; end = chunk.indexOf("\n", start)) {
      const piece = chunk.slice(start, end);
      start = end + 1;
      if (!discarding && buffered.length + piece.length <= LONGEST_READ) onLine((buffered + piece).replace(/\r$/, ""));
      buffered = "";
      discarding = false;
    }
    if (discarding) return;
    const rest = chunk.length - start;
    if (buffered.length + rest > LONGEST_READ) {
      buffered = "";
      discarding = true;
    } else buffered += chunk.slice(start);
  };
}
