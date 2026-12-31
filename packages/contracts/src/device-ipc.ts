import { sinceDeviceProtocol } from "./device-since.js";
import { z } from "zod";

import { callAccept, callProgress, callResult, catalogPiece } from "./device-calls.js";
import { faultPiece } from "./device-faults.js";
import { settingApplied } from "./device-settings.js";
import { HOME_CHART_ASK, HomeChartSchema } from "./home-charts.js";
import { DEVICE_SWITCH, HOME_THINGS_SINCE } from "./home-sensors.js";
import { DeviceVoiceSchema } from "./device-voice.js";
import { utf8Bytes } from "./content-label.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
import { IdSchema } from "./ids.js";
import { ApprovalRowIdSchema } from "./ipc-limits.js";
import {
  CAMERA_ZONES,
  DEVICE_CHIME_NAMES,
  REPORTABLE_SENSOR_KINDS,
  SENSOR_KIND_PATTERN,
  SensorDetailsShape,
  type SensorKind,
} from "./sensor-kinds.js";
import { DisplayCapabilitiesSchema, DisplayInputSchema } from "./display.js";
import { arranges, DEVICE_ARRANGE, DEVICE_ARRANGE_MESSAGE, DEVICE_PAGE_HOLDS_MAX, DEVICE_SEEN } from "./device-pages.js";
import { MeasuredSpeechSchema } from "./embodiment.js";
import { LinkNameSchema, MANIFEST_MAX_BYTES, manifestClaim, ManifestDigestSchema } from "./link-manifest.js";
import { MOTION_TELEMETRY_EVENTS } from "./motion-protocol.js";
import { DEVICE_FILLER_NAMES } from "./voice-fillers.js";
import { RecognitionHintsSchema } from "./recognition-hints.js";

/**
 * The `device` command: what a spoken device's sidecar (`tavi-device`) sends the
 * owner, on the device endpoint. The sidecar hears, the owner thinks: each final
 * transcript is an `utterance`, answered at once when it is a fast intent and
 * otherwise admitted as a turn in the person's Home, whose reply arrives as
 * `speech.chunk` events (`docs/DEVICE.md`).
 *
 * The device endpoint is a socket and a cookie of its own, in a folder the
 * sidecar's system user can read (`DEVICE_*` below), and a connection on it may
 * send `device` and `unsubscribe`, nothing else: no settings, no other chats,
 * and no approval but one the device itself was asked (`decide`).
 */

/*
 * The answers (`…ResultSchema`) are what the owner sends back, so they are plain objects: a sidecar keeps working when
 * a later owner adds a field. What a sidecar sends (`DevicePayloadSchema`) is strict.
 */

/** The payload fields a later device protocol version added, by action and the version: refused from a connection below it. */
export const DEVICE_PAYLOAD_FIELDS_SINCE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  settings: {
    "capabilities.hints": 10,
    "capabilities.cards": 13,
    "capabilities.manifests": 14,
    "capabilities.pages": 17,
    "capabilities.things": HOME_THINGS_SINCE,
  },
  wake: { source: 10 },
  utterance: { source: 10, typed: 15 },
  partial: { source: 10 },
  interrupt: { source: 10 },
  // The whole action is 11's: its one field stands for it.
  brief: { taskId: 11 },
  notice: { noticeId: 12 },
  accept: { id: 15 },
  progress: { id: 15 },
  catalog: { id: 15 },
  faults: { list: 20 },
  applied: { id: 15 },
  result: { id: 15 },
  card: { cardId: 13 },
  manifest: { text: 14 },
  chart: { reading: 16 },
  switch: { light: HOME_THINGS_SINCE },
  seen: { light: 17 },
  arrange: { do: 17 },
  watch: { "cameras.source": 14 },
  display: { part: 15, pages: 17 },
};

/** A payload field a later device protocol added: its name and the version. */
export interface NewerDeviceField {
  readonly field: string;
  readonly since: number;
}

/** The first field of a device payload that a device protocol after `version` added, if any. */
export function newerDeviceFieldOf(payload: { readonly action: string }, version: number): NewerDeviceField | undefined {
  for (const [field, since] of Object.entries(DEVICE_PAYLOAD_FIELDS_SINCE[payload.action] ?? {})) {
    // A dotted field is one inside another (`capabilities.hints`), or inside any of a list (`cameras.source`).
    const value = field.split(".").reduce<unknown>((at, key) => {
      const inside = (Array.isArray(at) ? at : [at]).find((one) => typeof one === "object" && one !== null && one[key] !== undefined);
      return (inside as Record<string, unknown> | undefined)?.[key];
    }, payload);
    if (since > version && value !== undefined) return { field, since };
  }
  return undefined;
}

/** How the owner refuses a newer field from an older connection (`INVALID_INPUT`). */
export const newerDeviceFieldMessage = (newer: NewerDeviceField, version: number): string =>
  `${newer.field} is device protocol ${String(newer.since)}; this connection agreed ${String(version)}`;

/** The most beams a microphone array may name (`SpeechSource.beam`, `voice.ignoreBeams`). */
export const DEVICE_MAX_BEAMS = 16;
export const SPEECH_SOURCE_MESSAGE = "a source names a direction or a beam";

/**
 * Where speech came from, as the device's microphone array measured it over the words' voiced span (device protocol
 * 10): a direction (as `audio.direction`: 0 ahead, positive to the device's right), the array's beam that carried it,
 * or both, and how sure the array is. The owner does not act on speech from a sector the person marked
 * (`voice.ignoreDirections`, `voice.ignoreBeams`), and turns toward speech it acts on.
 */
export const SpeechSourceSchema = z
  .strictObject({
    azimuthDeg: z.number().min(-180).max(180).optional(),
    elevationDeg: z.number().min(-90).max(90).optional(),
    /** The array's beam, 0-based, when it names beams. */
    beam: z
      .number()
      .int()
      .min(0)
      .max(DEVICE_MAX_BEAMS - 1)
      .optional(),
    /** How sure the array is of the source, 0..1; under `voice.directionMinConfidence` it counts as no source. */
    confidence: z.number().min(0).max(1).optional(),
  })
  .refine((source) => source.azimuthDeg !== undefined || source.beam !== undefined, SPEECH_SOURCE_MESSAGE);
export type SpeechSource = z.infer<typeof SpeechSourceSchema>;

/** Why the owner acted on nothing of an utterance (device protocol 15): another device had heard the same words first. */
export const HEARD_ELSEWHERE = "elsewhere";
export const HEARD_ELSEWHERE_SINCE = 15;
/** Why the owner did not act on speech (device protocol 10): `direction`, it came from a sector or beam the person marked. */
export const DEVICE_IGNORED_SPEECH_REASONS = ["direction"] as const;
export type DeviceIgnoredSpeechReason = (typeof DEVICE_IGNORED_SPEECH_REASONS)[number];

/** What `device decide` answers once the decision is taken: the turn goes on, or ends, on the device's subscription. */
export const DeviceDecideResultSchema = z.object({
  decided: z.literal(true),
  approved: z.boolean(),
});
export type DeviceDecideResult = z.infer<typeof DeviceDecideResultSchema>;

/**
 * How hard the board is pressed, as the owner tells the sidecar (`device.qos`): `normal`; `conserve`, the board
 * throttled or short of memory, when the sidecar runs its detector less often and drops sound events; `minimal`, very
 * short of memory, when it keeps only the wake word and the safety kinds.
 */
export const DEVICE_QOS_LEVELS = ["normal", "conserve", "minimal"] as const;
export type DeviceQosLevel = (typeof DEVICE_QOS_LEVELS)[number];

/** What the controller reported of itself being touched (`tap`, `tilt`, `pickup`) since the owner started: how often, and when last. */
const MotionEventCountsSchema = z
  .array(z.object({ event: z.enum(MOTION_TELEMETRY_EVENTS), count: z.number().int().positive(), last: z.string() }))
  .readonly();

/** How the owner's line to its motion controller is: attached or not, and on a version 3 line its liveness. */
export const DeviceMotionStatusSchema = z.discriminatedUnion("attached", [
  z.object({
    attached: z.literal(true),
    /** The protocol version agreed. */
    version: z.number().int().positive(),
    /** The last answered beat's round trip, in ms (version 3). */
    roundTripMs: z.number().nonnegative().optional(),
    /** The deadman the controller named (version 3); older ones stop after `MOTION_HEARTBEAT_TIMEOUT_MS`. */
    deadmanMs: z.number().nonnegative().optional(),
    /** The controller's frames that never arrived, since the owner started. */
    lostFrames: z.number().int().nonnegative(),
    events: MotionEventCountsSchema.optional(),
  }),
  z.object({ attached: z.literal(false), lostFrames: z.number().int().nonnegative(), events: MotionEventCountsSchema.optional() }),
]);
export type DeviceMotionStatus = z.infer<typeof DeviceMotionStatusSchema>;

/**
 * How the observations of one of the device's sensors went since the owner started: received, and of those, how many started
 * something, and how many were held back by each rule. `lastSeen` is when the last one arrived (ISO).
 */
const count = z.number().int().nonnegative();
export const SensorSourceCountsSchema = z.object({
  source: z.string(),
  received: count,
  started: count,
  debounced: count,
  rateLimited: count,
  quiet: count,
  notWanted: count,
  flooded: count,
  unknown: count,
  /** A known kind with data it does not carry (`bad-data`), apart from an unknown kind; absent from an older owner. */
  badData: count.optional(),
  lastSeen: z.string().optional(),
});
export type SensorSourceCounts = z.infer<typeof SensorSourceCountsSchema>;

/** What `tavi device status` and `tavi doctor` show of a device's sensors. */
export const DeviceSensorStatusSchema = z.object({
  sources: z.array(SensorSourceCountsSchema).readonly(),
  /** The quiet hours in force (`sensorQuietHoursOf`); absent when there are none. */
  quietHours: z.object({ start: z.string(), end: z.string() }).optional(),
  /** The kinds the sidecar said it can report, when it said. */
  capabilities: z.array(z.string()).readonly().optional(),
  /** The person paused the sensors ("pause the sensors"): only an alarm starts anything until they resume them. */
  paused: z.literal(true).optional(),
  /** The mute switch is on (or the person said "mute yourself"): the owner hears nothing until it is off (SER8 DEV-10). */
  muted: z.literal(true).optional(),
  /**
   * Speech not acted on since the owner started, for coming from a sector the person marked: in all, and per sector
   * and beam set (`voice.ignoreDirections`, `voice.ignoreBeams`). Absent while there is none.
   */
  ignoredSpeech: z
    .object({
      total: count,
      sectors: z.array(z.object({ fromDeg: z.number(), toDeg: z.number(), label: z.string().optional(), count })).readonly(),
      beams: count,
    })
    .optional(),
});
export type DeviceSensorStatus = z.infer<typeof DeviceSensorStatusSchema>;

/**
 * The phrases a device says without the model, so a headless device is never
 * silent about what it is doing: `startingUp` when its sidecar starts, `back`
 * when it reconnects after the owner restarted, `confirmOnDevice` when an
 * approval needs the confirm button, `muted` and `unmuted` when its
 * microphone is turned off and on, and `timerDone` when a timer runs out.
 * The spoken errors: `turnFailed` and `modelUnavailable` when a turn fails
 * (sent as a `speech.chunk`'s `phrase`), `didNotCatch` when nothing was made
 * of what was heard, and `stillWorking` when a turn has said nothing for a
 * while after its filler (`STILL_WORKING_AFTER_MS`).
 */
export const DEVICE_PHRASE_NAMES = [
  "startingUp",
  "back",
  "confirmOnDevice",
  "muted",
  "unmuted",
  "timerDone",
  "turnFailed",
  "modelUnavailable",
  "didNotCatch",
  "stillWorking",
] as const;
export type DevicePhraseName = (typeof DEVICE_PHRASE_NAMES)[number];
export type DevicePhrases = { readonly [Name in DevicePhraseName]: string };

/** The most boards one device is made of. */
export const DEVICE_PARTS_MAX = 8;
/** A manifest a device has: which, and of which of its boards. A device that is one thing names no part. */
export const DeviceManifestClaimSchema = z.strictObject({ part: LinkNameSchema.optional(), ...manifestClaim });
export type DeviceManifestClaim = z.infer<typeof DeviceManifestClaimSchema>;
/**
 * How a manifest stands with the person who runs the server: `pending`, none of this device's was ever approved;
 * `changed`, it is another than the approved one, which stays in force; `approved`.
 */
export const DEVICE_MANIFEST_STATES = ["pending", "changed", "approved"] as const;
const DeviceManifestStateSchema = z.enum(DEVICE_MANIFEST_STATES);
export type DeviceManifestState = z.infer<typeof DeviceManifestStateSchema>;
/** The most buttons of one device that say yes to a card. */
export const DEVICE_CONFIRMS_MAX = 16;
/** The most buttons of one device that ask something. */
export const DEVICE_BUTTONS_MAX = 16;
/** The longest a button's question is, in bytes: what a person may type into a board. */
const BUTTON_WORDS_MAX_BYTES = 512;
/** Which press of a button asks, once it is let go: one held for 0.3 s or more, or one shorter than a second. */
export const DEVICE_BUTTON_GESTURES = ["hold", "tap"] as const;
/** A question the household gave a button: asked in the device's chat as if the person had typed it. */
export const DeviceButtonSchema = z.object({
  button: LinkNameSchema,
  say: z
    .string()
    // Words on one line.
    .regex(/^[^\u0000-\u001f\u007f-\u009f]*[^\s\u0000-\u001f\u007f-\u009f][^\u0000-\u001f\u007f-\u009f]*$/)
    .refine((text) => utf8Bytes(text) <= BUTTON_WORDS_MAX_BYTES, `at most ${String(BUTTON_WORDS_MAX_BYTES)} bytes`),
  lang: z.enum(SUPPORTED_LOCALES).nullable(),
  on: z.enum(DEVICE_BUTTON_GESTURES),
});
export type DeviceButton = Readonly<z.infer<typeof DeviceButtonSchema>>;

/** What the household calls a device: the handle it is reached by, its name, and where it stands. */
export const DeviceNamedSchema = z.object({
  handle: z.string().min(1).max(24),
  name: z.string().min(1).max(40),
  area: z.string().min(1).max(40).nullable(),
  /** The buttons that ask something, and what: any other only says that it was pressed. */
  buttons: z.array(DeviceButtonSchema).max(DEVICE_BUTTONS_MAX).readonly(),
  /** The language and the voice it was given for itself, null for the household's: with another of either, ask for the settings again. */
  language: z.enum(SUPPORTED_LOCALES).nullable().optional(),
  voice: DeviceVoiceSchema.nullable().optional(),
  /**
   * The buttons whose press says yes to a card of the device's: each declared so in the approved manifest of a board
   * that is plugged into the server's own computer.
   */
  confirms: z
    .array(z.object({ part: LinkNameSchema, button: LinkNameSchema }))
    .max(DEVICE_CONFIRMS_MAX)
    .readonly()
    .optional(),
});
export type DeviceNamed = z.infer<typeof DeviceNamedSchema>;

/**
 * What `device settings` answers: the language the device speaks and hears,
 * and its turn-taking (`voice.followUpMs`, `voice.endpointMs`): after it has
 * spoken it listens `followUpMs` without the wake word, and an utterance ends
 * after `endpointMs` of silence, `questionEndpointMs` when what it said last
 * asked a question.
 */
export const DeviceSettingsResultSchema = z.object({
  language: z.enum(SUPPORTED_LOCALES),
  /** Device protocol 14: the voice the household gave it, by name. Whoever has none of that name, or is to say something in another language, uses the language's own. */
  voice: sinceDeviceProtocol(14, DeviceVoiceSchema.optional()),
  /** `VoiceTurnTaking`: how long it listens after speaking, and the silence that ends an utterance. */
  followUpMs: z.number().int().nonnegative(),
  endpointMs: z.number().int().nonnegative(),
  questionEndpointMs: z.number().int().nonnegative(),
  /** What the device says on its own, with no turn behind it, in `language` (`DevicePhrases`). */
  // Loose: every phrase is there, and a sidecar takes one a later owner adds.
  phrases: z.looseRecord(z.enum(DEVICE_PHRASE_NAMES), z.string()),
  /** The fillers it may be sent by name (`speech.chunk`'s `filler`), in every language it may speak, to synthesise once. */
  fillers: z.looseRecord(z.enum(SUPPORTED_LOCALES), z.looseRecord(z.enum(DEVICE_FILLER_NAMES), z.string())),
  /**
   * The longest the device holds its speech paused while it asks whether speech over it is an interruption
   * (`BARGE_IN_RESUME_MAX_MS`): with no verdict by then, it goes on from where it paused.
   */
  resumeWithinMs: z.number().int().nonnegative(),
  /**
   * The model-call scheduler's state, when `--background-model-idle` runs it: background calls waiting, those a
   * chat took the model back from, and those run past their longest wait. For `tavi device status`; a sidecar ignores it.
   */
  scheduler: z.object({ idleMs: count, maxDeferMs: count, waiting: count, preempted: count, forced: count }).optional(),
  /** What the device's sensors have sent, per source, and the quiet hours in force. For `tavi device status`; a sidecar ignores it. */
  sensors: DeviceSensorStatusSchema.optional(),
  /**
   * The reflexes in force (`motion.reflexes`, `faceVoice` off while muted): what a motion controller is told too
   * (`reflex`). A sidecar that points a head of its own follows `faceVoice`, and `expressive` (motion nobody asked
   * for, inside a small envelope), held further as `device.cue`'s `expressive` says.
   */
  reflexes: z.object({ faceVoice: z.boolean(), stopOnPickup: z.boolean(), expressive: z.boolean() }).optional(),
  /** Present, and true, when the owner was started with `--simulate`: a test may force the board's load (`device simulate`). */
  simulated: z.literal(true).optional(),
  /**
   * How long a reply's first words may take: the chat model's first-byte timeout when it runs on a local connection
   * (which may load the model first). `tavi device simulate` waits that long by default; a sidecar ignores it.
   */
  replyWithinMs: z.number().int().positive().optional(),
  /**
   * The board's load in force, as the watching sidecar is told it (`device.qos`), and whether a test forced it
   * (`tavi device simulate-qos`). For `tavi device status`; a sidecar ignores it.
   */
  qos: z.object({ level: z.enum(DEVICE_QOS_LEVELS), forced: z.literal(true).optional() }).optional(),
  /** The motion controller, when the owner was started with one. For `tavi device status`; a sidecar ignores it. */
  motion: DeviceMotionStatusSchema.optional(),
  /**
   * Words the recogniser should expect (`RecognitionHints`), at every version: kept in memory only, replaced by a list
   * with a higher `revision`. At device protocol 10 a change comes on the watch as `device.hints` too.
   */
  hints: RecognitionHintsSchema.optional(),
  /**
   * For `tavi device status`; a sidecar ignores them: whether the device's sidecar said it takes hints
   * (`capabilities.hints`), how many hints were left out for the bounds, and how many were refused as not names (one
   * that reads as an instruction, or lists another hint's phrase as a mishearing).
   */
  hintsTaken: z.boolean().optional(),
  hintsCut: count.optional(),
  hintsRefused: count.optional(),
  /** Device protocol 14, and only to a device served by name: what the household calls it, the time zone it keeps, and how each manifest it named stands. */
  device: sinceDeviceProtocol(
    14,
    DeviceNamedSchema.extend({
      timezone: z.string().min(1).max(64),
      manifests: z
        .array(
          z.object({
            part: LinkNameSchema.optional(),
            digest: ManifestDigestSchema,
            /** `want`: the owner has not seen it, and asks for it (`device manifest`). */
            state: z.enum(["want", ...DEVICE_MANIFEST_STATES]),
          }),
        )
        .readonly(),
    }).optional(),
  ),
});
export type DeviceSettingsResult = z.infer<typeof DeviceSettingsResultSchema>;

/** What `device manifest` answers: how the manifest it sent stands. */
export const DeviceManifestResultSchema = z.object({ state: DeviceManifestStateSchema });
export type DeviceManifestResult = z.infer<typeof DeviceManifestResultSchema>;

/** Where the device endpoint lives, relative to the data directory, when `TAVI_DEVICE_DIR` does not say. */
export const DEVICE_DIRECTORY = "device";
/**
 * What `device interrupt` answers: whether Home's running turn was stopped,
 * and when it was not, why — `backchannel` and `short` tell the sidecar to
 * go on from where it paused (`BARGE_IN_RESUME_MAX_MS`), `idle` that nothing
 * was running: the person spoke over a reply already written, which the
 * sidecar flushes.
 */
export const DeviceInterruptResultSchema = z.object({
  interrupted: z.boolean(),
  /** `direction` (device protocol 10): the speech came from a sector the person marked, and is no barge-in. */
  reason: z.enum(["backchannel", "short", "idle", "direction"]).optional(),
});
export type DeviceInterruptResult = z.infer<typeof DeviceInterruptResultSchema>;

/** The device endpoint's discovery record (`DeviceDiscoverySchema`), mode `0640`. */
export const DEVICE_DISCOVERY_FILE = "device.json";
/** The device cookie, mode `0640`: readable by the folder's group, which the sidecar's user is in. */
export const DEVICE_TOKEN_FILE = "device.token";
/** The device socket, mode `0660`. */
export const DEVICE_SOCKET_FILE = "device.sock";
/** The commands a device connection may send. */
export const DEVICE_COMMANDS = ["device", "unsubscribe"] as const;

/**
 * A false interruption: the device pauses its speech the moment it hears the person, and asks the owner at once
 * (`interrupt`), again as the speech lasts and its words come. On `backchannel` or `short` it goes on from the very
 * sample it paused at; on `interrupted`, or `idle` (nothing runs on the owner, but the person spoke words), it
 * flushes. It never holds the pause longer than this: with no verdict by then, it goes on, and a later verdict
 * that stops the turn or says `idle` still flushes what is left.
 */
export const BARGE_IN_RESUME_MAX_MS = 2_000;

/** Speech this short, with no transcript yet, is a cough or a click, not someone talking over the device. */
export const BARGE_IN_MIN_SPEECH_MS = 400;
/** The longest partial transcript an `interrupt` carries: a backchannel is a word or two. */
export const DEVICE_MAX_BACKCHANNEL_CHARS = 200;

/** The longest utterance a device sends: a minute of speech is far less. */
export const DEVICE_MAX_UTTERANCE_CHARS = 4_000;

/**
 * What a device's sensors report, never what they saw: presence, a gesture,
 * and its physical mute switch. No frame, no face and no identity reaches the
 * owner this way. These five came before kinds (`SENSOR_KINDS`) and stay valid:
 * each is an alias of one (`SENSOR_EVENT_KINDS`).
 */
export const SENSOR_EVENTS = ["person.appeared", "person.left", "gesture.wave", "mute.on", "mute.off"] as const;
export type SensorEvent = (typeof SENSOR_EVENTS)[number];
/** The kind each of the five events is: `person.appeared` is `presence.entered`. */
export const SENSOR_EVENT_KINDS = {
  "person.appeared": "presence.entered",
  "person.left": "presence.left",
  "gesture.wave": "gesture.wave",
  "mute.on": "mute.on",
  "mute.off": "mute.off",
} as const satisfies Readonly<Record<SensorEvent, SensorKind>>;
/** The event a turn kind was sent as before kinds, for its phrase and its `sensor.on*` setting. */
export const SENSOR_KIND_EVENTS = {
  "presence.entered": "person.appeared",
  "presence.left": "person.left",
  "gesture.wave": "gesture.wave",
} as const satisfies Readonly<Partial<Record<SensorKind, SensorEvent>>>;
/**
 * The kinds a workspace may answer with a turn (`sensor.on*`), each by the name its phrase and its setting go by: the
 * three that were events keep their event's name, and a tap, which came after kinds, is its kind.
 */
export const SENSOR_TURN_KINDS = { ...SENSOR_KIND_EVENTS, "motion.tap": "motion.tap" } as const satisfies Readonly<
  Partial<Record<SensorKind, string>>
>;
export type SensorTurnName = (typeof SENSOR_TURN_KINDS)[keyof typeof SENSOR_TURN_KINDS];
/** The most kinds a sidecar says it can report (`settings`' `capabilities`). */
export const SENSOR_MAX_CAPABILITIES = 64;
/** The sensor events a workspace may answer with a turn (`sensor.on*`); the mute switch is only noted. */
export const SENSOR_TURN_EVENTS = ["person.appeared", "person.left", "gesture.wave"] as const satisfies readonly SensorEvent[];
export type SensorTurnEvent = (typeof SENSOR_TURN_EVENTS)[number];
/** The least time between two turns one sensor event starts: someone pacing in a doorway is greeted once. */
export const SENSOR_DEBOUNCE_MS = 60_000;
/** The most turns one sensor event starts in an hour. */
export const SENSOR_TURNS_PER_HOUR = 6;

/**
 * Why a sensor's observation started nothing: `no-rule` (the workspace answers it with nothing), `debounced` and
 * `rate-limited` (too soon, too often), `busy` (Home is in a turn: a sensor never talks over the person), `muted`
 * (the device's switch is off), `paused` (the person said to pause the sensors; alarms still pass), `quiet-hours` (`sensor.quietHours`), `not-wanted` (the decision model judged it
 * not worth an interruption), `deferred` (held until the person is free), `flooded` (its source sent more than the
 * owner takes in a second), `unknown-kind` (a kind not in `SENSOR_KINDS`), `bad-data` (a known kind whose `data` it
 * does not carry: `env.reading` takes `{"quantity": "pressureHpa", "value": 1013}`, not `{"pressureHpa": 1013}`).
 */
export const SENSOR_IGNORED_REASONS = [
  "no-rule",
  "debounced",
  "rate-limited",
  "busy",
  "muted",
  "paused",
  "quiet-hours",
  "not-wanted",
  "deferred",
  "flooded",
  "unknown-kind",
  "bad-data",
] as const;
export type SensorIgnoredReason = (typeof SENSOR_IGNORED_REASONS)[number];

/** The largest frame a device sends (`device frame`), in bytes: a small vision model's 768-pixel JPEG is far less, and it fits one IPC frame. */
export const DEVICE_MAX_FRAME_BYTES = 512 * 1024;

/** Why the board is pressed: its CPU throttled or capped, or too little memory available. */
export const DEVICE_QOS_REASONS = ["throttled", "memory"] as const;
export type DeviceQosReason = (typeof DEVICE_QOS_REASONS)[number];

/** The most cameras one `device watch` may name. */
export const DEVICE_MAX_CAMERAS = 4;
/** The camera a watch holds when it names none: the one camera a sidecar had before cameras were named. */
export const DEFAULT_CAMERA_ID = "cam0";
/** A frame older than this when it was sent is not shown: the camera was slow, and the picture is not of now. */
export const CAMERA_STALE_MS = 2_000;

/** A camera's id on its device: lower-case letters, digits, `_` and `-`, at most 32. */
export const CameraIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);

/** The longest text one code a camera read may carry. */
export const CAMERA_CODE_TEXT_MAX = 512;
/** The most codes one read answers with. */
export const CAMERA_CODES_MAX = 8;

/** A code the sidecar decoded where the pixels are: its symbology (`qr_code`, `ean_13`, …) and its text, untrusted. */
export const CameraCodeSchema = z.strictObject({
  format: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/i),
  text: z.string().max(CAMERA_CODE_TEXT_MAX),
});
export type CameraCode = z.infer<typeof CameraCodeSchema>;

/** One camera a sidecar holds, as `device watch` names it. Everything but its id is optional. */
export const DeviceCameraSpecSchema = z.strictObject({
  id: CameraIdSchema,
  /** Which way it points on the device. */
  facing: z.enum(["front", "back", "up", "down"]).optional(),
  /** Its horizontal field of view, in degrees. */
  fovDeg: z.number().min(1).max(360).optional(),
  /** How its picture is turned before it is sent, in degrees clockwise. */
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  /** The longest side it can send: a capture never asks for more. */
  maxEdge: z.number().int().min(64).max(4096).optional(),
  /** The zones it crops (`CAMERA_ZONES`); none: a zone is not cropped, and the whole picture is taken. */
  zones: z.array(z.enum(CAMERA_ZONES)).max(CAMERA_ZONES.length).optional(),
  /** Whether it has a shutter the person closes by hand: a closed one answers no frame. */
  privacyShutter: z.boolean().optional(),
});
export type DeviceCameraSpec = z.infer<typeof DeviceCameraSpecSchema>;

/** A camera as `device watch` names it: `source` is the board that has it, of a device made of boards. */
export const DeviceWatchedCameraSchema = DeviceCameraSpecSchema.extend({
  source: sinceDeviceProtocol(14, LinkNameSchema.optional()),
});
export type DeviceWatchedCamera = z.infer<typeof DeviceWatchedCameraSchema>;

/** What `device watch` answers: the subscription `camera.capture` and `device.qos` events arrive on. */
export const DeviceWatchResultSchema = z.object({ subscriptionId: z.string().min(1) });
export type DeviceWatchResult = z.infer<typeof DeviceWatchResultSchema>;

/** What `device display` answers: the subscription the screen's `display.*` events, and `device.cue`, arrive on. */
export const DeviceDisplayResultSchema = z.object({ subscriptionId: z.string().min(1) });
export type DeviceDisplayResult = z.infer<typeof DeviceDisplayResultSchema>;

/**
 * Why the owner refused a screen's input: the screen may only show (`readonly`), or may not do that (`not-allowed`:
 * a screen on the LAN answering an approval); the card it answered is gone or was replaced (`stale`); an approval
 * the device was not asked (`not-asked`); a card that cannot be tapped yet (`unarmed`); a hold card let go too soon
 * (`too-short`).
 */
export const DISPLAY_INPUT_REFUSALS = ["readonly", "not-allowed", "stale", "not-asked", "unarmed", "too-short"] as const;
export type DisplayInputRefusal = (typeof DISPLAY_INPUT_REFUSALS)[number];

/** What `device input` answers: done, or refused and why. An input sent again (the same `inputId`) answers alike. */
export const DeviceInputResultSchema = z.discriminatedUnion("accepted", [
  z.object({ accepted: z.literal(true) }),
  z.object({ accepted: z.literal(false), reason: z.enum(DISPLAY_INPUT_REFUSALS) }),
]);
export type DeviceInputResult = z.infer<typeof DeviceInputResultSchema>;

/** What `device frame` answers: whether a `camera.look` was waiting for it. */
export const DeviceFrameResultSchema = z.object({ accepted: z.boolean() });
export type DeviceFrameResult = z.infer<typeof DeviceFrameResultSchema>;

/** A place in a turn's speech: its task, a chunk (`speech.chunk`'s `chunkIndex`) and how many of its characters were said. */
const SpokenPositionShape = {
  taskId: z.string().min(1).max(128),
  chunkIndex: z.number().int().nonnegative().max(100_000),
  chars: z
    .number()
    .int()
    .nonnegative()
    .max(64 * 1024)
    .optional(),
};

/**
 * What `device partial` answers: whether the words so far are only a backchannel ("mm-hm", „аха“), so an
 * interruption they belong to will not stop the turn, and whether the model began reading the prompt they
 * would make (`voice.speculativePrefill`).
 */
export const DevicePartialResultSchema = z.object({
  backchannel: z.boolean(),
  prefilling: z.boolean(),
  /** Device protocol 10: the words came from a sector the person marked, and nothing was made of them. */
  ignored: sinceDeviceProtocol(10, z.enum(DEVICE_IGNORED_SPEECH_REASONS).optional()),
});
export type DevicePartialResult = z.infer<typeof DevicePartialResultSchema>;

/**
 * What `device wake` answers: whether the agent is listening now (false: the mute switch is on, or, with `ignored`
 * at device protocol 10, the wake word came from a sector the person marked).
 */
export const DeviceWakeResultSchema = z.object({
  listening: z.boolean(),
  ignored: sinceDeviceProtocol(10, z.enum(DEVICE_IGNORED_SPEECH_REASONS).optional()),
});
export type DeviceWakeResult = z.infer<typeof DeviceWakeResultSchema>;

/** What `device timing` answers: whether the owner keeps a log to write it in. */
export const DeviceTimingResultSchema = z.object({ recorded: z.boolean() });
export type DeviceTimingResult = z.infer<typeof DeviceTimingResultSchema>;

/** What `device spoken` answers: whether the owner knows that turn and chunk (false: it is not the device's current turn). */
export const DeviceSpokenResultSchema = z.object({ recorded: z.boolean() });
export type DeviceSpokenResult = z.infer<typeof DeviceSpokenResultSchema>;

/** The pictures a weather brief may carry: a device draws its own of each. */
export const DEVICE_BRIEF_PICTURES = ["sun", "moon", "cloud", "rain", "snow", "storm", "fog"] as const;
/**
 * A brief's kinds, each text made by `text` from the most characters it may have: the owner's own (`DeviceBriefSchema`)
 * and the link's, which also refuses a control character, are one table.
 */
export function deviceBriefForms(text: (most: number) => z.ZodString) {
  const title = text(16).optional();
  const note = text(24).optional();
  return z.discriminatedUnion("kind", [
    /** One figure, time, date or length; `title` is what it is of. */
    z.strictObject({ kind: z.literal("number"), title, value: text(12), note }),
    /** A price that moved: `change` is by how much, with no sign, and `up` which way. */
    z.strictObject({ kind: z.literal("change"), title, value: text(12), change: text(8), up: z.boolean() }),
    z.strictObject({ kind: z.literal("weather"), value: text(6), picture: z.enum(DEVICE_BRIEF_PICTURES), note }),
    z.strictObject({ kind: z.literal("yesno"), yes: z.boolean(), note }),
    z.strictObject({ kind: z.literal("words"), text: text(40) }),
    z.strictObject({ kind: z.literal("list"), title, items: z.array(text(22)).min(2).max(6) }),
    /** What the reply asked the person to choose between. */
    z.strictObject({ kind: z.literal("choice"), items: z.array(text(12)).min(2).max(3) }),
  ]);
}
/**
 * The one thing of a spoken reply worth keeping in view, for a device with a small screen (device protocol 11):
 * short enough to be read at arm's length. A figure in it is one the reply or this turn's tools gave
 * (`checkedBrief`). The device chooses how each kind is drawn.
 */
export const DeviceBriefSchema = deviceBriefForms((most) => z.string().min(1).max(most));
export type DeviceBrief = z.infer<typeof DeviceBriefSchema>;

/** The most days and the most parts that a screen draws of an answer, and the fewest of each that are worth a picture. */
export const FIGURES_DAYS_MAX = 30;
export const FIGURES_DAYS_MIN = 3;
export const FIGURES_PARTS_MAX = 8;
export const FIGURES_PARTS_MIN = 2;
export const FIGURES_MESSAGE = "there is enough to draw, and not all of it is nothing";
/** In tenths, and never under nothing, which a bar cannot show. */
const figure = z.number().int().min(0).max(9_999_999);
/** The kinds of picture that an answer's own numbers make, each text made by `text` as a brief's are. */
export function deviceFiguresForms(text: (most: number) => z.ZodString) {
  const titled = { title: text(24), unit: text(8).optional() };
  const some = (figures: readonly (number | null)[], least: number): boolean =>
    figures.filter((one) => one !== null).length >= least && figures.some((one) => one !== null && one > 0);
  return z.discriminatedUnion("kind", [
    /** How much of one thing each day, today the last: `null` where the answer says nothing of that day. */
    z
      .strictObject({ kind: z.literal("bars"), ...titled, days: z.array(figure.nullable()).min(FIGURES_DAYS_MIN).max(FIGURES_DAYS_MAX) })
      .refine(({ days }) => some(days, FIGURES_DAYS_MIN), FIGURES_MESSAGE),
    /** What a whole is made of. */
    z
      .strictObject({
        kind: z.literal("parts"),
        ...titled,
        parts: z
          .array(z.strictObject({ name: text(24), value: figure }))
          .min(FIGURES_PARTS_MIN)
          .max(FIGURES_PARTS_MAX),
      })
      .refine(
        ({ parts }) =>
          some(
            parts.map(({ value }) => value),
            FIGURES_PARTS_MIN,
          ),
        FIGURES_MESSAGE,
      ),
  ]);
}
/**
 * The numbers of an answer that was a table of them, for a device with a screen that draws bars and parts (device protocol 16).
 * Each is one that this turn's tools gave (`figuresOf`): a model chooses which are drawn, and writes none.
 */
export const DeviceFiguresSchema = deviceFiguresForms((most) => z.string().min(1).max(most));
export type DeviceFigures = z.infer<typeof DeviceFiguresSchema>;

/**
 * What `device brief` answers. No `brief`: the reply has nothing worth showing (small talk), none could be made, or
 * the person has said something since. `private`: it came from something of the person's own (their calendar, memory,
 * files), so a device others can see holds it back until it is asked for.
 */
export const DeviceBriefResultSchema = z.object({
  brief: DeviceBriefSchema.optional(),
  /** In its place, only to a device that asked for them (`figures`). */
  figures: sinceDeviceProtocol(16, DeviceFiguresSchema.optional()),
  private: z.literal(true).optional(),
});
export type DeviceBriefResult = z.infer<typeof DeviceBriefResultSchema>;
/** The longest the owner takes over a brief: past it the device is told there is none. */
export const DEVICE_BRIEF_TIMEOUT_MS = 25_000;

/** The most numbers a device keeps on its screen at once. */
export const DEVICE_LIVE_MAX = 4;
/** How a number kept up to date stands: read lately, behind by some minutes, its market closed, or not read of late. */
export const DEVICE_LIVE_STATES = ["live", "late", "closed", "paused"] as const;
/**
 * One number a device keeps on its screen (`device.live`, device protocol 12), short as a brief's: `change` is by how
 * much it moved, with no sign, and `up` which way; `at` is when the number is from.
 */
export const DeviceLiveNumberSchema = z.strictObject({
  title: z.string().min(1).max(16),
  value: z.string().min(1).max(12),
  change: z.string().min(1).max(8).optional(),
  up: z.boolean().optional(),
  state: z.enum(DEVICE_LIVE_STATES),
  at: z.iso.datetime(),
});
export type DeviceLiveNumber = z.infer<typeof DeviceLiveNumberSchema>;

/** What names a notice on the device's watch (`device.notice`), and what came of it (`device notice`). */
export const DeviceNoticeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/);
/** What a device did with a notice: said it, or the person there pressed that it is done, or asked for it again later. */
export const DEVICE_NOTICE_ANSWERS = ["said", "done", "later"] as const;
export type DeviceNoticeAnswer = (typeof DEVICE_NOTICE_ANSWERS)[number];
/** How long "later" puts a reminder off, in minutes. */
export const DEVICE_NOTICE_LATER_MINUTES = 10;
/** What `device notice` answers. `recorded: false`: it is no notice of this device's, or it was settled elsewhere. */
export const DeviceNoticeResultSchema = z.object({ recorded: z.boolean() });
export type DeviceNoticeResult = z.infer<typeof DeviceNoticeResultSchema>;
/** What `device seen` and `device arrange` answer. `taken: false`: there is no such page any more, or none at all here. */
export const DevicePagesResultSchema = z.object({ taken: z.boolean() });
export type DevicePagesResult = z.infer<typeof DevicePagesResultSchema>;

/**
 * What a card on a small screen is (`device.card`): `ask`, a call that waits for the person's yes; `careful`, one that
 * cannot be undone, which starts on no; `set`, a reminder just made there, with a way back; `undone`, that way taken;
 * `app`, something only the app may approve; `gone`, no card any more.
 */
export const DEVICE_CARDS = ["ask", "careful", "set", "undone", "app", "gone"] as const;
export type DeviceCardKind = (typeof DEVICE_CARDS)[number];
/** The most characters of a card's words, and of the note under them. */
export const DEVICE_CARD_TITLE_MAX = 80;
export const DEVICE_CARD_NOTE_MAX = 30;
/** How long a card that waits for an answer stays: after that its request is the app's alone. */
export const DEVICE_CARD_ASK_SECONDS = 60;
/** What the person made of a card: `yes` allows the call, or keeps the reminder; `no` refuses it, or takes the reminder back. */
export const DEVICE_CARD_ANSWERS = ["yes", "no"] as const;
export type DeviceCardAnswer = (typeof DEVICE_CARD_ANSWERS)[number];
/** What `device card` answers. `recorded: false`: the card is not this device's, is over, or was settled elsewhere. */
export const DeviceCardResultSchema = z.object({ recorded: z.boolean() });
export type DeviceCardResult = z.infer<typeof DeviceCardResultSchema>;
/**
 * What `device accept`, `device progress`, `device result`, `device catalog` and `device faults` answer. `recorded: false`:
 * nothing of that id is open for this device; or, of a list, the piece does not follow the last. Faults are not taken either
 * before a person approved a manifest that has their list: whoever has them sends them again later.
 */
export const DeviceCallAnswerResultSchema = z.object({ recorded: z.boolean() });
export type DeviceCallAnswerResult = z.infer<typeof DeviceCallAnswerResultSchema>;

/** The furthest one `device clock` step moves the owner's clock: a year and a day, in milliseconds. */
export const DEVICE_CLOCK_ADVANCE_MAX_MS = 366 * 24 * 60 * 60 * 1000;

/** The time `device clock` sets: ISO, with its offset, as the owner takes it. */
export const DeviceClockTimeSchema = z.iso.datetime({ offset: true });

/** How the person at the device answered an approval: the confirm button, a spoken yes or no, or a touch on its screen. */
export const DEVICE_DECIDERS = ["button", "voice", "touch"] as const;
export type DeviceDecider = (typeof DEVICE_DECIDERS)[number];

export const DevicePayloadSchema = z.discriminatedUnion("action", [
  /**
   * The wake word was heard (`DeviceWakeResult`): the agent shows it is
   * listening at once, before any words come, and motion held after a stop
   * may run again. Not sent for a follow-up heard without the wake word.
   */
  z.strictObject({
    action: z.literal("wake"),
    /** The language of the wake phrase heard, when the engine knows. */
    lang: z.enum(SUPPORTED_LOCALES).optional(),
    /** Where the wake phrase came from (device protocol 10). */
    source: sinceDeviceProtocol(10, SpeechSourceSchema.optional()),
  }),
  z.strictObject({
    action: z.literal("utterance"),
    /** The final transcript, as heard. */
    text: z
      .string()
      .max(DEVICE_MAX_UTTERANCE_CHARS)
      .refine((text) => text.trim() !== "", { message: "an utterance needs words" }),
    /**
     * Minted by the sidecar, one per utterance: a retry after a dropped
     * connection follows the same turn instead of starting a second.
     */
    utteranceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    /**
     * The language the recogniser heard it in, when it knows (the wake phrase
     * heard, or the recogniser that answered): fast intents are matched in it
     * first, and the reply is spoken in it until the reply's own script says
     * otherwise. Absent: the workspace's language.
     */
    lang: z.enum(SUPPORTED_LOCALES).optional(),
    /** Where the words came from (device protocol 10). */
    source: sinceDeviceProtocol(10, SpeechSourceSchema.optional()),
    /** Nobody said it: it was typed, or a button asks it (device protocol 15). Words with a `lang` are else taken as heard. */
    typed: sinceDeviceProtocol(15, z.literal(true).optional()),
  }),
  /**
   * What the recogniser has heard of an utterance so far, before it ends:
   * `stable` once the words are unlikely to change. It never starts a turn
   * (`DevicePartialResult`): the owner answers whether the words are only a
   * backchannel, before the interruption they belong to asks, and on a stable
   * one may start the model reading the prompt it would make, so the turn the
   * final `utterance` starts finds it cached. Sent only by a recogniser that
   * streams partials.
   */
  z.strictObject({
    action: z.literal("partial"),
    /** The utterance's id, as its final `utterance` will carry it. */
    utteranceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    text: z.string().max(DEVICE_MAX_UTTERANCE_CHARS),
    stable: z.boolean(),
    /** The language the recogniser hears it in, when it knows: its backchannels are matched first. */
    lang: z.enum(SUPPORTED_LOCALES).optional(),
    /** Where the words so far came from (device protocol 10). */
    source: sinceDeviceProtocol(10, SpeechSourceSchema.optional()),
  }),
  /**
   * The person spoke while the device was talking (barge-in). The owner stops
   * Home's running turn, unless the speech was only a backchannel ("mm-hm",
   * „аха“) or too short to be one person speaking to it: a side-effecting
   * tool already running finishes, a read-only one is abandoned. The sidecar
   * flushes its own speech once the turn is stopped.
   */
  z.strictObject({
    action: z.literal("interrupt"),
    /** How long the speech has lasted so far, by the sidecar's voice detection. */
    speechMs: z.number().int().min(0).max(600_000),
    /** What was heard of it, when the recogniser has a partial transcript yet. */
    transcript: z.string().max(DEVICE_MAX_BACKCHANNEL_CHARS).optional(),
    /** The language the transcript is in, when the recogniser knows: its backchannels are matched first. */
    lang: z.enum(SUPPORTED_LOCALES).optional(),
    /**
     * Where the device's playback stood when the person spoke: the turn and
     * chunk it was saying, and how many of that chunk's characters it had said.
     * Absent: the last `spoken` report stands.
     */
    heard: z.strictObject(SpokenPositionShape).optional(),
    /** Where the speech came from (device protocol 10). */
    source: sinceDeviceProtocol(10, SpeechSourceSchema.optional()),
  }),
  /**
   * How far the device has said a turn's reply (`speech.chunk`'s
   * `chunkIndex`): `done` once that chunk was said to its end, else `chars`
   * of it so far. Sent as each chunk ends, and at least when playback stops
   * early. On a barge-in the reply's model context keeps only what was said,
   * and the chat's history marks where it was cut (`DeviceSpokenResult`).
   * With `started` (`chars` 0, `done` false), sent the moment the chunk
   * begins to sound: what a body moving with the voice is timed by. A
   * sidecar that does not send it is estimated from the last turns' first
   * audio (`firstAudioMs`). With `track`, the chunk's loudness as the
   * sidecar measured it of the audio it made, one digit a frame from its
   * first sample: a head sways with it in place of the track the owner
   * derives from the words. Send it once a chunk, best with `started`.
   */
  z.strictObject({
    action: z.literal("spoken"),
    ...SpokenPositionShape,
    done: z.boolean(),
    started: z.literal(true).optional(),
    track: MeasuredSpeechSchema.optional(),
  }),
  /**
   * What the device measured of an utterance's turn, on its own clock, in
   * milliseconds (`DeviceTimingResult`): logged beside the owner's own
   * timings for `tavi device status`, fast intents included. Send it once the
   * turn's audio is done, or in parts as each is known; a later report of a
   * stage replaces the earlier.
   */
  z.strictObject({
    action: z.literal("timing"),
    utteranceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    /** From the last voiced sound to the utterance's end: the endpointing wait. */
    endpointMs: z.number().int().nonnegative().max(600_000).optional(),
    /** From the utterance's end to its final transcript. */
    sttMs: z.number().int().nonnegative().max(600_000).optional(),
    /** From the utterance's end to the first audio played of the answer itself, not a filler: the wait the person hears. */
    firstAudioMs: z.number().int().nonnegative().max(600_000).optional(),
    /** From hearing the person talk over the device to its speech falling silent, when they did. */
    flushMs: z.number().int().nonnegative().max(600_000).optional(),
  }),
  /**
   * Asks for the short form of the reply the turn in `taskId` just ended with, for a small screen
   * (`DeviceBriefResult`, device protocol 11). It is made once asked for, by a model call after the reply, so ask at
   * the turn's end and only with a screen to show it on; the answer may take seconds, and the next thing the person
   * says ends it with none.
   */
  sinceDeviceProtocol(
    11,
    z.strictObject({
      action: z.literal("brief"),
      taskId: IdSchema,
      /** Device protocol 16: it draws the numbers of an answer too (`DeviceFiguresSchema`). */
      figures: sinceDeviceProtocol(16, z.literal(true).optional()),
    }),
  ),
  /**
   * A manifest the owner said it wants (`device settings`, device protocol 14), whole: the text whose digest the device
   * named, and whose it is. A person approves it before anything is made of it.
   */
  sinceDeviceProtocol(
    14,
    z.strictObject({ action: z.literal("manifest"), part: LinkNameSchema.optional(), text: z.string().min(2).max(MANIFEST_MAX_BYTES) }),
  ),
  /**
   * What came of a notice the watch brought (`device.notice`, device protocol 12): `said` once its words were heard,
   * after which it is not sent again; `done` or `later` (`DEVICE_NOTICE_LATER_MINUTES`) as the person answers it.
   */
  sinceDeviceProtocol(
    12,
    z.strictObject({ action: z.literal("notice"), noticeId: DeviceNoticeIdSchema, answer: z.enum(DEVICE_NOTICE_ANSWERS) }),
  ),
  /**
   * What the person at a named device made of a card on its screen (`device.card`, device protocol 13), once. An
   * `ask` or `careful` card's yes approves the call it shows, where the person lets that device approve
   * (`tavi device approvals`).
   */
  sinceDeviceProtocol(13, z.strictObject({ action: z.literal("card"), cardId: DeviceNoticeIdSchema, answer: z.enum(DEVICE_CARD_ANSWERS) })),
  /** The person at a named device opened the chart of one of the home's readings that its screen shows (device protocol 16). */
  sinceDeviceProtocol(16, z.strictObject({ action: z.literal("chart"), ...HOME_CHART_ASK })),
  /** The person at a named device switched one of the lights that its screen shows (device protocol 21): done where nobody has to be asked. */
  sinceDeviceProtocol(HOME_THINGS_SINCE, z.strictObject({ action: z.literal("switch"), ...DEVICE_SWITCH })),
  /** What is looked at on the device's screens, and how these are (device protocol 17): only that is read, and it is kept nowhere. */
  sinceDeviceProtocol(17, z.strictObject({ action: z.literal("seen"), ...DEVICE_SEEN })),
  /** What the person at the device did with its pages (device protocol 17): answered once the list (`device.pages`) says so. */
  sinceDeviceProtocol(17, z.strictObject({ action: z.literal("arrange"), ...DEVICE_ARRANGE }).refine(arranges, DEVICE_ARRANGE_MESSAGE)),
  /**
   * What became of something the watch asked it to do (`device.say`, `device.show`, `device.call`, device protocol 15):
   * not taken, and why, or taken; how far it is; and how it ended, once.
   */
  sinceDeviceProtocol(15, z.strictObject({ action: z.literal("accept"), ...callAccept })),
  sinceDeviceProtocol(15, z.strictObject({ action: z.literal("progress"), ...callProgress })),
  sinceDeviceProtocol(15, z.strictObject({ action: z.literal("result"), ...callResult })),
  /** What a list that its manifest, or that of its board `part`, declares holds now (device protocol 15). */
  sinceDeviceProtocol(15, z.strictObject({ action: z.literal("catalog"), part: LinkNameSchema.optional(), ...catalogPiece })),
  /**
   * The faults it has, of one of the lists that its manifest, or that of its board `part`, declares, as they were read `ageS`
   * ago (device protocol 20).
   */
  sinceDeviceProtocol(20, z.strictObject({ action: z.literal("faults"), part: LinkNameSchema.optional(), ...faultPiece })),
  /**
   * What is in force of a setting that its manifest, or that of its board `part`, declares: of each as the device begins
   * to watch, of one that was changed at the device, and in answer to each `device.set` (device protocol 15).
   */
  sinceDeviceProtocol(15, z.strictObject({ action: z.literal("applied"), part: LinkNameSchema.optional(), ...settingApplied })),
  /**
   * The person answered an approval Home's turn waits on, the one an
   * `approval.required` on a device subscription named, and no other: by its
   * confirm button, by voice ("yes", "no"), or by touch on the device's own
   * screen. Voice may always say no, and may say yes only to a call marked
   * `voiceApprovable` on the event (`isVoiceApprovableCall`); anything else is
   * approved with the button or the screen.
   */
  z.strictObject({
    action: z.literal("decide"),
    approvalId: ApprovalRowIdSchema,
    approved: z.boolean(),
    by: z.enum(DEVICE_DECIDERS),
  }),
  /**
   * How the device takes turns, in the workspace's language (`DeviceSettingsResult`): asked at start and after a
   * reconnect. `capabilities` says which sensor kinds this sidecar can report, for `tavi device status`.
   */
  z.strictObject({
    action: z.literal("settings"),
    capabilities: z
      .strictObject({
        kinds: z.array(z.string().regex(SENSOR_KIND_PATTERN)).max(SENSOR_MAX_CAPABILITIES),
        /** Device protocol 10: it takes recognition hints (`hints`, `device.hints`). */
        hints: sinceDeviceProtocol(10, z.boolean().optional()),
        /** Device protocol 13: it has a screen for cards, and a way to answer one (`device.card`). */
        cards: sinceDeviceProtocol(13, z.boolean().optional()),
        /** Device protocol 16: it has a screen with the pages of a home's sensors, which can be told to open one (`device.page`). */
        home: sinceDeviceProtocol(16, z.boolean().optional()),
        /** Device protocol 21: that screen has the pages of what the home draws and of the lights of its room too. */
        things: sinceDeviceProtocol(HOME_THINGS_SINCE, z.boolean().optional()),
        /** Device protocol 17: it has a page for each thing it was asked for, and so many of them on one at the most (`device.pages`). */
        pages: sinceDeviceProtocol(17, z.number().int().min(1).max(DEVICE_PAGE_HOLDS_MAX).optional()),
        /** Device protocol 14: the manifests it has, one for each board that has one. The answer says which to send (`device manifest`). */
        manifests: sinceDeviceProtocol(
          14,
          z
            .array(DeviceManifestClaimSchema)
            .max(DEVICE_PARTS_MAX)
            .refine((claims) => new Set(claims.map(({ part }) => part)).size === claims.length, "a board has one manifest")
            .optional(),
        ),
      })
      .optional(),
  }),
  /**
   * The sidecar listens to the owner. Answered with a subscription, for as long as the connection lasts, that carries a
   * `device.qos` event at once when the board is already pressed and each time its load changes, and, unless `camera` is false, a
   * `camera.capture` event each time `camera.look` runs. `cameras` names the cameras the sidecar holds (at most
   * `DEVICE_MAX_CAMERAS`); none named, it holds one, `DEFAULT_CAMERA_ID`. Watches for different camera ids hold them
   * side by side; a later watch for the same id takes that camera over from the earlier one.
   */
  z.strictObject({
    action: z.literal("watch"),
    camera: z.boolean().optional(),
    cameras: z
      .array(DeviceWatchedCameraSchema)
      .min(1)
      .max(DEVICE_MAX_CAMERAS)
      .refine((cameras) => new Set(cameras.map((camera) => camera.id)).size === cameras.length, "camera ids are unique")
      .optional(),
  }),
  /**
   * A screen attaches, saying what it can show (`DisplayCapabilitiesSchema`). Answered with a subscription that carries
   * `display.scene` at once, then `device.cue`, `display.attend`, `display.speech`, `display.caption`, `display.card`,
   * `display.status` and `display.clear` as the scene changes: what fits the screen and what it may show. It is apart
   * from `watch`, so the sidecar keeps its effects, its camera and its load. A connection that has sent `display` may
   * send only `DEVICE_SCREEN_ACTIONS` and `unsubscribe` from then on: a screen cannot speak as the sidecar.
   */
  z.strictObject({
    action: z.literal("display"),
    capabilities: DisplayCapabilitiesSchema,
    /**
     * Device protocol 15: the board of a device served by name that has the screen; none for a device that is one thing.
     * Taken where the board's approved manifest declares a screen, and shown no more than that one says.
     */
    part: sinceDeviceProtocol(15, LinkNameSchema.optional()),
    /**
     * Device protocol 17: it has pages for what it is asked for, and so many things on one at the most. Its subscription then has
     * `device.pages` and `device.fill`, as a named device's watch does, and it may say `seen` and `arrange`.
     */
    pages: sinceDeviceProtocol(17, z.number().int().min(1).max(DEVICE_PAGE_HOLDS_MAX).optional()),
  }),
  /** What a person did on the screen (`DisplayInputSchema`), through the owner's one gate (`DeviceInputResult`). */
  z.strictObject({ action: z.literal("input"), input: DisplayInputSchema }),
  /**
   * The frame a `camera.capture` asked for: a JPEG or PNG, base64, at most `DEVICE_MAX_FRAME_BYTES`, one frame per
   * message. `width` and `height` are its pixels as sent; `ageMs`, how old the picture was when it was sent (one over
   * `CAMERA_STALE_MS` is not shown). `index` and `total` are reserved for bursts.
   */
  z.strictObject({
    action: z.literal("frame"),
    captureId: z.string().min(1).max(128),
    cameraId: CameraIdSchema.optional(),
    width: z.number().int().min(1).max(8192).optional(),
    height: z.number().int().min(1).max(8192).optional(),
    ageMs: z.number().int().min(0).max(86_400_000).optional(),
    index: z.number().int().min(0).max(15).optional(),
    total: z.number().int().min(1).max(16).optional(),
    mediaType: z.enum(["image/jpeg", "image/png"]),
    data: z
      .string()
      .max(Math.ceil(DEVICE_MAX_FRAME_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
  /**
   * The answer to a `camera.capture` with `read: "code"`: the codes the sidecar decoded in its sharpest still, and no
   * frame at all. None found is an empty list. `ageMs` as a frame's.
   */
  z.strictObject({
    action: z.literal("codes"),
    captureId: z.string().min(1).max(128),
    cameraId: CameraIdSchema.optional(),
    ageMs: z.number().int().min(0).max(86_400_000).optional(),
    codes: z.array(CameraCodeSchema).max(CAMERA_CODES_MAX),
  }),
  /**
   * A sensor saw something, debounced by the sidecar; the owner decides what it starts (`DeviceSensorResult`). Either
   * `event`, one of the five that came before kinds (`SENSOR_EVENTS`), or `kind` (`SENSOR_KINDS`), not both. A kind
   * the owner does not know is counted and starts nothing (`unknown-kind`).
   */
  z
    .strictObject({
      action: z.literal("sensor"),
      event: z.enum(SENSOR_EVENTS).optional(),
      kind: z.string().regex(SENSOR_KIND_PATTERN).optional(),
      /** Minted by the sidecar, one per event: a retry follows the same turn. */
      eventId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      /** `source` is the sidecar's sensor (`cam0`, `array`), kept as `device:<source>`; `ageMs` is on the sidecar's clock. */
      ...SensorDetailsShape,
    })
    .refine((sensor) => (sensor.event === undefined) !== (sensor.kind === undefined), {
      message: "a sensor observation names its event or its kind, one of the two",
    }),
  /**
   * The person's own automation tells the owner something (`tavi sensor report`): only a kind the registry marks
   * reportable (`REPORTABLE_SENSOR_KINDS`), taken as this computer's (`trust: "local-os"`), and only noted.
   */
  z.strictObject({
    action: z.literal("report"),
    kind: z.enum(REPORTABLE_SENSOR_KINDS as [SensorKind, ...SensorKind[]]),
    data: z.record(z.string(), z.union([z.string().max(128), z.number().finite(), z.boolean()])).optional(),
    eventId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  }),
  /**
   * A test forces the board's load (`DeviceSimulateResult`): `qos` the level the watching sidecar is told from now on,
   * at once and with its reasons as the board would give them, or null to go back to the board's own reading. The
   * owner's alone, on its own endpoint, and only when it was started with `--simulate` (`TAVI_SIMULATE=1`); the device
   * endpoint refuses it.
   */
  z.strictObject({ action: z.literal("simulate"), qos: z.enum(DEVICE_QOS_LEVELS).nullable() }),
  /**
   * A test steps the owner's clock (`DeviceClockResult`): `set` it to a time, or `advanceMs` it forward; neither reads
   * it. What the owner and its sensors read follows (the prompt's local time, quiet hours, debounce, caps); timers keep
   * real time. The owner's alone, as `simulate`, and only when it was started with `--simulate`.
   */
  z.strictObject({
    action: z.literal("clock"),
    set: DeviceClockTimeSchema.optional(),
    advanceMs: z.number().int().min(0).max(DEVICE_CLOCK_ADVANCE_MAX_MS).optional(),
    /** Back to real time, the step forgotten (`tavi device simulate-clock --reset`). */
    reset: z.literal(true).optional(),
  }),
]);
export type DevicePayload = z.infer<typeof DevicePayloadSchema>;

/** The actions only the owner's own endpoint takes: the device endpoint answers them `NOT_AUTHORIZED`. */
export const DEVICE_OWNER_ONLY_ACTIONS = ["simulate", "clock"] as const satisfies readonly DevicePayload["action"][];

/**
 * What a screen's connection may ask of `device`: attach its screen, send its input, and say what is looked at of its pages
 * and what a person did with these (and `unsubscribe`). A connection that sent `display`, or whose hello said
 * `client: "display"`, may send nothing else.
 */
export const DEVICE_SCREEN_ACTIONS = ["display", "input", "seen", "arrange"] as const satisfies readonly DevicePayload["action"][];
/** The device protocol whose hello may say `client: "display"`: an owner before it refuses that hello. */
export const DEVICE_DISPLAY_ROLE_SINCE = 10;
/** The device endpoint's `NOT_AUTHORIZED` message to a screen renderer's connection that asks for anything else. */
export const DEVICE_SCREEN_ONLY_MESSAGE =
  "a screen renderer's connection may send only device display, input, seen and arrange, and unsubscribe";

/** The board's load after `device simulate`: the level in force now, and whether it is forced. */
export const DeviceSimulateResultSchema = z.strictObject({ qos: z.enum(DEVICE_QOS_LEVELS), forced: z.boolean() });
export type DeviceSimulateResult = z.infer<typeof DeviceSimulateResultSchema>;

/** The owner's clock after `device clock`: the time it reads now, and how far that is from the real one. */
export const DeviceClockResultSchema = z.strictObject({ now: z.string(), offsetMs: z.number().int() });
export type DeviceClockResult = z.infer<typeof DeviceClockResultSchema>;

/** What the device does about an answer, besides saying it: in an answer, or as an event (`device.effect`). */
export const DeviceEffectSchema = z.discriminatedUnion("kind", [
  /** The owner has stopped Home's running turn and told the motion controller to stop: flush queued speech, with no model, scheduler or prompt. */
  z.strictObject({ kind: z.literal("interrupt") }),
  z.strictObject({ kind: z.literal("volume"), step: z.union([z.literal(1), z.literal(-1)]) }),
  /** Set the volume to `level`, 0 (silent) to 10 (loudest). */
  z.strictObject({ kind: z.literal("volume.set"), level: z.number().int().min(0).max(10) }),
  /** Play a cached chime (`DEVICE_CHIME_NAMES`). */
  z.strictObject({ kind: z.literal("chime"), name: z.enum(DEVICE_CHIME_NAMES) }),
  /** Switch the microphone off (`on: true`) or on, as the mute switch does, and report it (`mute.on`, `mute.off`). */
  z.strictObject({ kind: z.literal("mute"), on: z.boolean() }),
  z.strictObject({ kind: z.literal("timer.set"), seconds: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("timer.cancel") }),
  /** Listen now, as if the wake word was heard: a touch woke the device. Nothing changes while the mute switch is on. */
  z.strictObject({ kind: z.literal("listen") }),
]);
export type DeviceEffect = z.infer<typeof DeviceEffectSchema>;

/**
 * What `device utterance` answers.
 *
 * - `intent`: a fast intent, answered at once with no model call: say `text`
 *   (empty for "stop") and do `effects`.
 * - `turn`: admitted as a turn in Home. Its reply arrives on `subscriptionId`
 *   as `speech.chunk` events, each a piece to say as it comes, then the turn's
 *   end (`task.completed`, `task.failed` or `task.stopped`), with which the
 *   subscription ends; an approval it waits on arrives as `approval.required`.
 *   A retried utterance (`replay`) follows its turn from where it is now, and
 *   has no `subscriptionId` when the turn is already over.
 * - `muted`: refused, the device's microphone being off (`mute.on`): nothing
 *   is matched, started or saved. Say the `muted` phrase.
 * - `ignored` (device protocol 10): the words came from a sector the person
 *   marked (`reason: direction`), as a television's: nothing is matched,
 *   started or saved, and the device says nothing.
 */
const DeviceTurnResultSchema = z.object({
  kind: z.literal("turn"),
  taskId: z.string().min(1),
  subscriptionId: z.string().min(1).optional(),
  created: z.boolean(),
  replay: z.boolean(),
});
export const DeviceUtteranceResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("intent"),
    intent: z.string(),
    text: z.string(),
    /** The language `text` is in: the one the intent matched in, the voice to say it with. */
    lang: z.enum(SUPPORTED_LOCALES),
    effects: z.array(DeviceEffectSchema).readonly(),
  }),
  DeviceTurnResultSchema,
  z.object({ kind: z.literal("muted") }),
  sinceDeviceProtocol(
    10,
    z.object({
      kind: z.literal("ignored"),
      reason: z.union([z.enum(DEVICE_IGNORED_SPEECH_REASONS), sinceDeviceProtocol(HEARD_ELSEWHERE_SINCE, z.literal(HEARD_ELSEWHERE))]),
    }),
  ),
]);
export type DeviceUtteranceResult = z.infer<typeof DeviceUtteranceResultSchema>;

/**
 * What `device sensor` answers: a turn the workspace's rule for the observation started (followed as an
 * utterance's is); an `effect` done with no turn, as a fast intent's answer (a cached `phrase` said by name, else
 * `text`, and `effects`); the observation only noted (the mute switch, or a kind that only informs); or why
 * nothing happened (`SensorIgnoredReason`).
 */
export const DeviceSensorResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("noted"), muted: z.boolean() }),
  z.object({ kind: z.literal("ignored"), reason: z.enum(SENSOR_IGNORED_REASONS) }),
  z.object({
    kind: z.literal("effect"),
    /** A device phrase to say by name from its cache; `text` is then that phrase's words. */
    phrase: z.enum(DEVICE_PHRASE_NAMES).optional(),
    text: z.string(),
    lang: z.enum(SUPPORTED_LOCALES),
    effects: z.array(DeviceEffectSchema).readonly(),
  }),
  DeviceTurnResultSchema,
]);
export type DeviceSensorResult = z.infer<typeof DeviceSensorResultSchema>;

/**
 * What the owner answers each `device` action with, by action: the answer a sidecar can check against. `input`'s
 * answer comes from the screen's own route (`device display`).
 */
export const DEVICE_ANSWER_SCHEMAS = {
  brief: DeviceBriefResultSchema,
  wake: DeviceWakeResultSchema,
  utterance: DeviceUtteranceResultSchema,
  partial: DevicePartialResultSchema,
  interrupt: DeviceInterruptResultSchema,
  spoken: DeviceSpokenResultSchema,
  timing: DeviceTimingResultSchema,
  decide: DeviceDecideResultSchema,
  settings: DeviceSettingsResultSchema,
  watch: DeviceWatchResultSchema,
  display: DeviceDisplayResultSchema,
  input: DeviceInputResultSchema,
  frame: DeviceFrameResultSchema,
  codes: DeviceFrameResultSchema,
  sensor: DeviceSensorResultSchema,
  report: DeviceSensorResultSchema,
  notice: DeviceNoticeResultSchema,
  card: DeviceCardResultSchema,
  chart: HomeChartSchema,
  switch: DevicePagesResultSchema,
  seen: DevicePagesResultSchema,
  arrange: DevicePagesResultSchema,
  accept: DeviceCallAnswerResultSchema,
  progress: DeviceCallAnswerResultSchema,
  catalog: DeviceCallAnswerResultSchema,
  faults: DeviceCallAnswerResultSchema,
  applied: DeviceCallAnswerResultSchema,
  result: DeviceCallAnswerResultSchema,
  manifest: DeviceManifestResultSchema,
  simulate: DeviceSimulateResultSchema,
  clock: DeviceClockResultSchema,
} as const satisfies { readonly [Action in DevicePayload["action"]]: z.ZodType };

/**
 * The protocol versions the device endpoint takes from a sidecar's hello, newest and oldest; `ready` answers with the
 * one the hello named, which both then speak. Apart from the owner's own endpoint (`IPC_PROTOCOL_VERSION`, taken
 * exactly), so an owner can move on while a sidecar on the board keeps an older version.
 *
 * Versioned on its own since 10; it started at 9, the client protocol's version then. What each version adds:
 * - 9: the protocol as first published.
 * - 10: where speech came from (`source` on wake, utterance, partial and interrupt) and the `ignored` answers for
 *   speech from a marked sector; saying it takes recognition hints (`capabilities.hints`) and the `device.hints`
 *   event (the settings answer's `hints` go at every version). These go only to a connection that agreed 10
 *   (`DEVICE_PROTOCOL_SINCE`), and a 9 connection that sends such a field is refused `INVALID_INPUT`
 *   (`DEVICE_PAYLOAD_FIELDS_SINCE`).
 * - 11: a reply's short form for a small screen (`device brief`), refused `INVALID_INPUT` on a connection below it.
 * - 12: a reminder said on the device it was asked of: the `device.notice` event on its watch, and what came of it
 *   (`device notice`); and the numbers a device keeps on its screen, the `device.live` event there. Both events go
 *   only to a connection that agreed 12.
 * - 13: a named device's small screen asks for an approval, and shows a reminder just made there: the `device.card`
 *   event on its watch, what the person made of it (`device card`), and that it has such a screen
 *   (`capabilities.cards`). An `approval.required` whose words come on a card says so (`onCard`).
 * - 14: a device served by name says which manifests it has (`capabilities.manifests`) and sends one the owner has not
 *   seen (`device manifest`), and which of its boards has a camera (`source` in `device watch`'s `cameras`); it is told
 *   what the household calls it, and the time zone it keeps, in the settings answer (`device`) and, when its name
 *   changes, by the `device.named` event on its watch.
 * - 15: a named device does something for a chat that need not be its own: the `device.say`, `device.show` and
 *   `device.cancel` events on its watch, and what became of it (`device accept`, `device result`). It runs a tool that
 *   its manifest declares (`device.call`, `device progress`), and says what its lists hold (`device catalog`).
 * - 16: what a named device's screen shows of the home's sensors, the `device.home` event on its watch, and the chart of one
 *   that is remembered (`device chart`); the page of it that it is to open, the `device.page` event there; and the numbers of
 *   an answer that it draws (`device brief`'s `figures`).
 * - 17: the pages a person asked a named device for, and what they show: that it has them (`capabilities.pages`), the
 *   `device.pages` and `device.fill` events on its watch, what is looked at (`device seen`), and what the person did with
 *   them there (`device arrange`). A screen's own connection has them the same way, where the screen said how many things a
 *   page of it holds (`device display`'s `pages`).
 * - 18: of the home's sensors also those that Tavi has no word for (`device.home`'s `measures`, and a room's `others`), and
 *   what is comfortable in a room of its own. A connection below it is sent the home without them.
 * - 19: how a sensor of a device's own is that says a state and no number, a door, a leak or somebody's presence
 *   (`device sensor` of the kind `device.state`).
 * - 20: the faults a device says it has, of the lists its manifest declares (`device faults`).
 * - 21: what the home draws, and the lights of the room that a device stands in (`device.home`'s `power`, `draws` and `lights`),
 *   with a page for each (`device.page`), and one of those lights switched there (`device switch`).
 *
 * An event's envelope keeps `protocolVersion: CLIENT_PROTOCOL_VERSION`: a device's events are client events.
 */
export const DEVICE_PROTOCOL_VERSION = 21;
export const DEVICE_PROTOCOL_MIN_VERSION = 9;

/** The device endpoint's discovery record: where the socket is and which owner bound it. No credential. */
export const DeviceDiscoverySchema = z.object({
  /** The newest version the endpoint takes (`DEVICE_PROTOCOL_VERSION`). */
  protocolVersion: z.number().int().positive(),
  /** The oldest it takes (`DEVICE_PROTOCOL_MIN_VERSION`); absent from an owner before it, which took only `protocolVersion`. */
  minProtocolVersion: z.number().int().positive().optional(),
  sessionId: z.string().min(1).max(128),
  endpoint: z.string().min(1).max(512),
  pid: z.number().int().positive(),
  startedAt: z.string().min(1).max(64),
});
export type DeviceDiscovery = z.infer<typeof DeviceDiscoverySchema>;
