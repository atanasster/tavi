import { z } from "zod";

/**
 * The line protocol between a device's owner and its actuator controller (a
 * microcontroller that runs the motor loops: an ESP32 or an RP2040 on USB
 * serial). Each frame is one line, `<version> <seq> <type> <json>*<crc>\n`:
 * the protocol version, a sequence number the sender counts up, the frame's
 * type, its fields as JSON, and the CRC-16/CCITT-FALSE of everything before
 * the `*`, as four upper-case hex digits. A frame that fails its checksum, or
 * of another version, is refused, never half-read.
 *
 * The owner sends `hello` once, then `beat` every `MOTION_HEARTBEAT_MS`, and
 * `goal` and `stop` as the motion tools call them. The controller answers
 * `hello` with its version and limits, `status` for each goal as it ends, and
 * `error` for a frame it refused. It stops every motor when no frame has come
 * for `MOTION_HEARTBEAT_TIMEOUT_MS`: an owner that hangs or is killed stops
 * the device. Its emergency stop cuts the motors' power in hardware, with no
 * software in the way.
 */
export const MOTION_PROTOCOL_VERSION = 1;
/** How often the owner tells the controller it is alive. */
export const MOTION_HEARTBEAT_MS = 200;
/** How long the controller waits for any frame before it stops every motor. */
export const MOTION_HEARTBEAT_TIMEOUT_MS = 1_000;
/** The longest line either side sends or reads, its newline excluded. */
export const MOTION_MAX_LINE = 512;

/** The goals the motion tools ask for: high-level, the controller works out the motors. */
export const MOTION_GOALS = ["look_at", "turn", "move"] as const;
export type MotionGoalKind = (typeof MOTION_GOALS)[number];

/** How a goal ended: reached, blocked by something in the way, held at a limit, or stopped (a `stop`, the heartbeat, the emergency stop). */
export const MOTION_OUTCOMES = ["done", "blocked", "limit", "stopped"] as const;
export type MotionOutcome = (typeof MOTION_OUTCOMES)[number];

/** Why the controller refused a frame. */
export const MOTION_ERRORS = ["checksum", "version", "malformed", "busy"] as const;

/** The furthest each goal may go, as the controller reports them: it holds a goal past them at the limit. */
export const MotionLimitsSchema = z.strictObject({
  panDeg: z.number().min(0).max(180),
  tiltDeg: z.number().min(0).max(90),
  turnDeg: z.number().min(0).max(180),
  moveCm: z.number().min(0).max(500),
});
export type MotionLimits = z.infer<typeof MotionLimitsSchema>;

const GoalIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);

export const MotionGoalSchema = z.discriminatedUnion("goal", [
  z.strictObject({
    goal: z.literal("look_at"),
    goalId: GoalIdSchema,
    panDeg: z.number().min(-180).max(180),
    tiltDeg: z.number().min(-90).max(90),
  }),
  z.strictObject({ goal: z.literal("turn"), goalId: GoalIdSchema, degrees: z.number().min(-360).max(360) }),
  z.strictObject({ goal: z.literal("move"), goalId: GoalIdSchema, distanceCm: z.number().min(-1000).max(1000) }),
]);
export type MotionGoal = z.infer<typeof MotionGoalSchema>;

/** What the owner sends. */
export const OwnerMotionFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("hello") }),
  z.strictObject({ type: z.literal("beat") }),
  z.strictObject({ type: z.literal("goal"), goal: MotionGoalSchema }),
  z.strictObject({ type: z.literal("stop") }),
]);
export type OwnerMotionFrame = z.infer<typeof OwnerMotionFrameSchema>;

/** What the controller sends. */
export const ControllerMotionFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("hello"), version: z.number().int().min(1), limits: MotionLimitsSchema }),
  z.strictObject({ type: z.literal("status"), goalId: GoalIdSchema, outcome: z.enum(MOTION_OUTCOMES) }),
  z.strictObject({ type: z.literal("error"), error: z.enum(MOTION_ERRORS), seq: z.number().int().min(0).optional() }),
]);
export type ControllerMotionFrame = z.infer<typeof ControllerMotionFrameSchema>;

/** CRC-16/CCITT-FALSE (polynomial 0x1021, initial 0xFFFF) of `text`'s UTF-8 bytes: what a microcontroller computes cheaply. */
export function motionChecksum(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** One frame as its line, without the newline. */
export function encodeMotionFrame(seq: number, frame: OwnerMotionFrame | ControllerMotionFrame): string {
  const { type, ...fields } = frame;
  const body = `${String(MOTION_PROTOCOL_VERSION)} ${String(seq)} ${type} ${JSON.stringify(fields)}`;
  return `${body}*${motionChecksum(body)}`;
}

export type DecodedMotionLine<Frame> =
  | { readonly ok: true; readonly seq: number; readonly frame: Frame }
  | { readonly ok: false; readonly error: (typeof MOTION_ERRORS)[number]; readonly seq?: number };

/** A line read as `schema`'s frame: refused for a wrong checksum, another version, or anything malformed. */
export function decodeMotionLine<Frame>(line: string, schema: z.ZodType<Frame>): DecodedMotionLine<Frame> {
  const star = line.lastIndexOf("*");
  if (line.length > MOTION_MAX_LINE || star < 0) return { ok: false, error: "malformed" };
  const body = line.slice(0, star);
  if (line.slice(star + 1).toUpperCase() !== motionChecksum(body)) return { ok: false, error: "checksum" };
  const match = /^(\d+) (\d+) ([a-z_]+) (\{.*\})$/.exec(body);
  if (match === null) return { ok: false, error: "malformed" };
  const seq = Number(match[2]);
  if (Number(match[1]) !== MOTION_PROTOCOL_VERSION) return { ok: false, error: "version", seq };
  let fields: unknown;
  try {
    fields = JSON.parse(match[4] as string);
  } catch {
    return { ok: false, error: "malformed", seq };
  }
  const parsed = schema.safeParse(typeof fields === "object" && fields !== null ? { ...fields, type: match[3] } : fields);
  return parsed.success ? { ok: true, seq, frame: parsed.data } : { ok: false, error: "malformed", seq };
}

/**
 * Cuts a stream of text into lines, as both ends read the line: each whole
 * line goes to `onLine` without its `\r\n` or `\n`, and a line that grows
 * past `MOTION_MAX_LINE` without ending is dropped rather than held.
 */
export function motionLineReader(onLine: (line: string) => void): (chunk: string) => void {
  let buffered = "";
  return (chunk) => {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    if (buffered.length > MOTION_MAX_LINE) buffered = "";
    for (const line of lines) onLine(line.replace(/\r$/, ""));
  };
}
