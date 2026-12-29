import { z } from "zod";

import { sinceDeviceProtocol } from "./device-since.js";
import { DeviceStateDataSchema } from "./device-states.js";
import type { HomeSensorSign } from "./home-sensors.js";
import { LinkNameSchema } from "./link-manifest.js";

/**
 * What a sensor may report, by kind: the registry every observation is checked against. Each kind names what its
 * `data` carries (a schema of numbers, booleans and short strings, never a frame or a name), its class, and whether
 * a person's own automation may report it (`tavi sensor report`). An observation of a kind not listed here, or whose
 * `data` fails its kind's schema, is counted and starts nothing (`unknown-kind`, `bad-data`).
 *
 * The five events a sidecar sent before kinds existed (`SENSOR_EVENTS`) stay valid: each is an alias of a kind
 * (`SENSOR_EVENT_KINDS`).
 */

/** The most keys an observation's `data` has. */
export const SENSOR_DATA_MAX_KEYS = 16;
/** The most bytes an observation's `data` takes, as JSON. */
export const SENSOR_DATA_MAX_BYTES = 1_024;
/** The longest string in an observation's `data`. */
export const SENSOR_DATA_MAX_STRING = 128;

/**
 * What a kind is about, which decides how the owner treats it: `presence` and `gesture` are acted on or dropped,
 * never held; `safety` passes quiet hours by rule; `attention`, `ambient`, `visual`, `os` and `device` only inform.
 */
export type SensorKindClass =
  | "presence"
  | "gesture"
  | "attention"
  | "audio"
  | "contact"
  | "safety"
  | "ambient"
  | "visual"
  | "os"
  | "device";

export interface SensorKindSpec {
  readonly class: SensorKindClass;
  /** What `data` holds; an empty object when the kind carries nothing. */
  readonly data: z.ZodType<Readonly<Record<string, string | number | boolean | undefined>>>;
  /** Whether a person's own automation may report it over the owner's socket (`tavi sensor report`). */
  readonly reportable?: true;
}

const none = z.strictObject({});
const shortText = z.string().min(1).max(SENSOR_DATA_MAX_STRING);
const onOff = z.strictObject({ on: z.boolean() });

/** The quantities an `env.reading` measures, each in its SI or customary unit. */
export const ENV_QUANTITIES = [
  "temperatureC",
  "humidityPct",
  "illuminanceLux",
  "co2Ppm",
  "airQualityIndex",
  "noiseDb",
  "pressureHpa",
] as const;

/** Below this, a battery that is not charging is nearly empty. */
export const BATTERY_LOW_PCT = 15;

/** What measured a `range.distance`: a time-of-flight ranger, an ultrasonic one, or a lidar's nearest return in a sector. */
export const RANGE_SENSORS = ["tof", "ultrasonic", "lidar"] as const;
/** The furthest a `range.distance` reports, in millimetres: past any ranger a home device carries. */
export const RANGE_MAX_MM = 40_000;
/** The most targets a `presence.targets` counts; it places only the nearest `PRESENCE_TARGETS_PLACED`. */
export const PRESENCE_TARGETS_MAX = 8;
export const PRESENCE_TARGETS_PLACED = 3;
/** A `range.distance` names a distance or that nothing was in range, one of the two. */
export const RANGE_DISTANCE_MESSAGE = "a range reading names its distance or that nothing returned, one of the two";

/**
 * The parts of a picture a look may be narrowed to (`camera.look` `zone`), and where a visual kind saw something: the
 * sidecar crops a zone from the full-resolution image before shrinking, so a zone is a real zoom. Words, not pixel
 * boxes or angles: a small model does not write boxes reliably, and one camera cannot aim a point at an object.
 */
export const CAMERA_ZONES = ["center", "left", "right", "top", "bottom"] as const;
export type CameraZone = (typeof CAMERA_ZONES)[number];

/**
 * The everyday objects a sidecar's detector may name (`visual.objects`), a fixed list so no free text reaches the
 * owner. A person is not one: people are presence's count, never an object.
 */
export const VISUAL_OBJECT_LABELS = [
  "bag",
  "book",
  "bottle",
  "bowl",
  "box",
  "chair",
  "cat",
  "clock",
  "cup",
  "dog",
  "glasses",
  "keys",
  "laptop",
  "phone",
  "plant",
  "plate",
  "remote",
  "shoe",
  "table",
  "toy",
  "tv",
  "umbrella",
  "wallet",
] as const;
export type VisualObjectLabel = (typeof VISUAL_OBJECT_LABELS)[number];
/** The most objects one `visual.objects` names. */
export const VISUAL_OBJECTS_MAX = 8;
/** The most of one object a `visual.objects` counts. */
export const VISUAL_OBJECT_COUNT_MAX = 20;
/** The `data` key a `visual.objects` keeps an object's zone under: its label, then `Zone` (`cupZone`). */
export const visualZoneKey = (label: VisualObjectLabel): string => `${label}Zone`;

/**
 * `visual.objects`' data, flat as every observation's is: each object seen is its label with how many (`cup: 2`), and
 * where, its label then `Zone` (`cupZone: "left"`); at most `VISUAL_OBJECTS_MAX` objects.
 */
const visualObjectsShape: Record<string, z.ZodOptional<z.ZodNumber> | z.ZodOptional<z.ZodEnum<{ [Zone in CameraZone]: Zone }>>> = {};
for (const label of VISUAL_OBJECT_LABELS) {
  visualObjectsShape[label] = z.number().int().min(1).max(VISUAL_OBJECT_COUNT_MAX).optional();
  visualObjectsShape[visualZoneKey(label)] = z.enum(CAMERA_ZONES).optional();
}
const visualObjectsData = z.strictObject(visualObjectsShape).superRefine((data, context) => {
  const named = VISUAL_OBJECT_LABELS.filter((label) => data[label] !== undefined);
  if (named.length > VISUAL_OBJECTS_MAX) context.addIssue({ code: "custom", message: `at most ${String(VISUAL_OBJECTS_MAX)} objects` });
  for (const label of VISUAL_OBJECT_LABELS)
    if (data[visualZoneKey(label)] !== undefined && data[label] === undefined)
      context.addIssue({ code: "custom", path: [visualZoneKey(label)], message: `a zone with no ${label}` });
});

/** Degrees around the device, as `audio.direction`'s: 0 ahead, positive to its right. */
const bearingDeg = z.number().min(-180).max(180);

/**
 * `presence.targets`' data: how many people a radar tracks now (`count`), how many of them are still (`still`), and the
 * nearest `PRESENCE_TARGETS_PLACED` by distance and bearing (`t1Mm`, `t1Deg`, `t1Moving`, then `t2…`, `t3…`). Positions,
 * never who.
 */
const presenceTargetsShape: Record<string, z.ZodOptional<z.ZodNumber> | z.ZodOptional<z.ZodBoolean>> = {};
for (let place = 1; place <= PRESENCE_TARGETS_PLACED; place += 1) {
  presenceTargetsShape[`t${String(place)}Mm`] = z.number().int().min(0).max(RANGE_MAX_MM).optional();
  presenceTargetsShape[`t${String(place)}Deg`] = bearingDeg.optional();
  presenceTargetsShape[`t${String(place)}Moving`] = z.boolean().optional();
}
const presenceTargetsData = z.strictObject({
  count: z.number().int().min(0).max(PRESENCE_TARGETS_MAX),
  still: z.number().int().min(0).max(PRESENCE_TARGETS_MAX).optional(),
  ...presenceTargetsShape,
});

/** The device protocol that has `device.state`: an owner of an earlier one takes none. */
export const DEVICE_STATE_SINCE = 19;

/** The sounds the sidecar's classifier names (`audio.event`'s `label`) that mean someone is at the door. */
export const DOOR_SOUND_LABELS: readonly string[] = ["doorbell", "knock"];

export const SENSOR_KINDS = {
  /** Someone arrived; `count` when the source can tell how many are there now. */
  "presence.entered": { class: "presence", data: z.strictObject({ count: z.number().int().min(0).max(100).optional() }) },
  "presence.left": { class: "presence", data: z.strictObject({ count: z.number().int().min(0).max(100).optional() }) },
  /** A wave at the device: hand landmarks over time, never a face. */
  "gesture.wave": { class: "gesture", data: none },
  /** Someone pointed, toward one of the picture's zones (`CAMERA_ZONES`): a zone, not an angle. Informs only. */
  "gesture.point": { class: "visual", data: z.strictObject({ zone: z.enum(CAMERA_ZONES) }) },
  /** The camera's picture changed (the grey-difference gate fired), where when it can tell. Informs only. */
  "visual.scene_changed": { class: "visual", data: z.strictObject({ zone: z.enum(CAMERA_ZONES).optional() }) },
  /** The everyday objects the detector sees now, by label, count and zone (`VISUAL_OBJECT_LABELS`). Informs only. */
  "visual.objects": { class: "visual", data: visualObjectsData },
  /** Someone is facing the device, or stopped facing it. Geometry only. */
  "attention.facing": { class: "attention", data: z.strictObject({ facing: z.boolean() }) },
  /** A sound the sidecar's classifier named (`label`: "doorbell", "alarm", "knock"). */
  "audio.event": { class: "audio", data: z.strictObject({ label: shortText }) },
  /** Where a voice came from, in degrees around the device: 0 ahead, positive to its right, -180 to 180. */
  "audio.direction": {
    class: "audio",
    data: z.strictObject({ azimuthDeg: z.number().min(-180).max(180), elevationDeg: z.number().min(-90).max(90).optional() }),
  },
  "contact.opened": { class: "contact", data: none },
  "contact.closed": { class: "contact", data: none },
  "button.pressed": { class: "contact", data: z.strictObject({ button: shortText.optional() }) },
  "safety.smoke": { class: "safety", data: none },
  "safety.co": { class: "safety", data: none },
  "safety.water": { class: "safety", data: none },
  "env.reading": { class: "ambient", data: z.strictObject({ quantity: z.enum(ENV_QUANTITIES), value: z.number().finite() }) },
  /** A reading a device's manifest declares, by its id there, in the unit that it gives. */
  "device.reading": { class: "ambient", data: z.strictObject({ reading: LinkNameSchema, value: z.number().finite() }) },
  /**
   * How a sensor is that a device's manifest declares with a kind of `DEVICE_STATE_KINDS`, by its id there: open or
   * not, sounding or not, somebody there or not. What it watches is the manifest's to say, never the observation's.
   */
  "device.state": {
    class: "ambient",
    data: sinceDeviceProtocol(DEVICE_STATE_SINCE, z.strictObject({ state: LinkNameSchema, ...DeviceStateDataSchema.shape })),
  },
  /** How long since the computer's last keyboard or mouse input. */
  "os.idle": { class: "os", data: z.strictObject({ seconds: z.number().int().min(0).max(31_536_000) }) },
  /** Whether another program is using the microphone (a call). */
  "os.mic": { class: "os", data: z.strictObject({ inUse: z.boolean() }), reportable: true },
  /** Do Not Disturb or a Focus mode, when the OS or the person's own automation says. */
  "os.focus": { class: "os", data: onOff, reportable: true },
  "os.power": {
    class: "os",
    data: z.strictObject({
      onBattery: z.boolean().optional(),
      batteryPct: z.number().min(0).max(100).optional(),
      throttled: z.boolean().optional(),
    }),
  },
  /** A meeting or call the person's own automation reports. */
  "os.meeting": { class: "os", data: onOff, reportable: true },
  "motion.pickup": { class: "device", data: none },
  /**
   * How the device leans (an IMU), sent as it changes: `upright` false once it is tipped over. Degrees about its own
   * axes. A controller's telemetry `tilt` is the same fact with no angles.
   */
  "motion.tilt": {
    class: "device",
    data: z.strictObject({
      upright: z.boolean(),
      pitchDeg: z.number().min(-180).max(180).optional(),
      rollDeg: z.number().min(-180).max(180).optional(),
    }),
  },
  /** Someone tapped the device, `count` times in a row (1 to 3): a gesture, so it starts a turn only with `sensor.onTap`. */
  "motion.tap": { class: "gesture", data: z.strictObject({ count: z.number().int().min(1).max(3).optional() }) },
  /** The device fell (free fall, then an impact), with how long it fell when the IMU says. Informs only. */
  "motion.fall": { class: "device", data: z.strictObject({ freefallMs: z.number().int().min(0).max(10_000).optional() }) },
  /**
   * The nearest thing a ranger sees, in millimetres, or that nothing returned (a glass door, open space), toward
   * `bearingDeg` (absent: ahead). A summary, never a point cloud. A controller's telemetry `obstacleCm` is the same
   * fact ahead.
   */
  "range.distance": {
    class: "device",
    data: z
      .strictObject({
        distanceMm: z.number().int().min(0).max(RANGE_MAX_MM).optional(),
        noReturn: z.literal(true).optional(),
        sensor: z.enum(RANGE_SENSORS).optional(),
        bearingDeg: bearingDeg.optional(),
      })
      .refine((data) => (data.distanceMm === undefined) !== (data.noReturn === undefined), { message: RANGE_DISTANCE_MESSAGE }),
  },
  /** A drop ahead of a wheel (a stair, a table's edge), or that the floor is back. Stopping is the controller's own reflex. */
  "range.cliff": { class: "device", data: z.strictObject({ edge: z.boolean(), bearingDeg: bearingDeg.optional() }) },
  /** The people a radar tracks: how many, how many are still, and where the nearest are. Informs only; arrivals stay `presence.entered`. */
  "presence.targets": { class: "ambient", data: presenceTargetsData },
  /** The device's own battery (a fuel gauge on its board): `external` while it runs on a supply. `os.power` is this computer's. */
  "power.battery": {
    class: "device",
    data: z.strictObject({
      pct: z.number().min(0).max(100),
      charging: z.boolean().optional(),
      external: z.boolean().optional(),
      minutesLeft: z.number().int().min(0).max(100_000).optional(),
      voltageMv: z.number().int().min(0).max(60_000).optional(),
    }),
  },
  "mute.on": { class: "device", data: none },
  "mute.off": { class: "device", data: none },
} as const satisfies Readonly<Record<string, SensorKindSpec>>;
export type SensorKind = keyof typeof SENSOR_KINDS;

/** What a sensor kind's name looks like on the wire: dotted lowercase words, as `presence.entered` or `visual.scene_changed`. */
export const SENSOR_KIND_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,3}$/;

/** Whether `kind` is in the registry. */
export const isSensorKind = (kind: string): kind is SensorKind => Object.hasOwn(SENSOR_KINDS, kind);

/** The kinds a person's own automation may report (`tavi sensor report`). */
export const REPORTABLE_SENSOR_KINDS = (Object.keys(SENSOR_KINDS) as SensorKind[]).filter(
  (kind) => (SENSOR_KINDS[kind] as SensorKindSpec).reportable === true,
);

/** The kinds that pass quiet hours by rule, never by a model. */
export const isSafetyKind = (kind: string): boolean => isSensorKind(kind) && SENSOR_KINDS[kind].class === "safety";

/**
 * Whether `data` is what `kind` carries: undefined when it is, else why not. Absent `data` is an empty object.
 * The bounds (`SENSOR_DATA_MAX_KEYS`, `SENSOR_DATA_MAX_BYTES`) are the wire schema's; this is the kind's own shape.
 */
export function sensorDataProblem(kind: SensorKind, data: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const parsed = SENSOR_KINDS[kind].data.safeParse(data ?? {});
  return parsed.success ? undefined : parsed.error.issues.map((issue) => `${issue.path.join(".") || "data"}: ${issue.message}`).join("; ");
}

/** Who an observation comes from, which decides what it may do: the device's own sidecar, this computer, or a home system. */
const SENSOR_TRUSTS = ["device", "local-os", "external"] as const;
export type SensorTrust = (typeof SENSOR_TRUSTS)[number];

/**
 * One observation, as the owner keeps it once it has arrived: what was seen, by which source, how sure, and for how
 * long it stays true. `arrivedMs` is the owner's own monotonic clock; `ageMs` is how old the observation was when
 * sent (two processes' monotonic clocks are unrelated, so the sender's time is never compared with the owner's).
 */
export interface SensorObservation {
  readonly eventId: string;
  /** "device:cam0", "device:array", "motion:base", "ha:binary_sensor.desk", "os". */
  readonly source: string;
  readonly kind: string;
  readonly ageMs?: number;
  /** 0..1. */
  readonly confidence?: number;
  /** How long it stays true in the world state. */
  readonly ttlMs?: number;
  readonly trust: SensorTrust;
  readonly data?: Readonly<Record<string, string | number | boolean>>;
}

/** The wire bounds of an observation's `data`: flat, at most `SENSOR_DATA_MAX_KEYS` keys and `SENSOR_DATA_MAX_BYTES`, no blobs. */
export const SensorDataSchema = z
  .record(
    z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),
    z.union([z.string().max(SENSOR_DATA_MAX_STRING), z.number().finite(), z.boolean()]),
  )
  .refine((data) => Object.keys(data).length <= SENSOR_DATA_MAX_KEYS, { message: `at most ${String(SENSOR_DATA_MAX_KEYS)} keys` })
  .refine((data) => new TextEncoder().encode(JSON.stringify(data)).length <= SENSOR_DATA_MAX_BYTES, {
    message: `at most ${String(SENSOR_DATA_MAX_BYTES)} bytes`,
  });

/**
 * What a sidecar says of an observation beside its kind, on the wire (`device sensor`) and in a simulation script:
 * which of its sensors saw it, how old it was when sent (on its own clock), how sure it is, how long it stays true.
 */
export const SensorDetailsShape = {
  source: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,32}$/)
    .optional(),
  ageMs: z.number().int().nonnegative().max(3_600_000).optional(),
  confidence: z.number().min(0).max(1).optional(),
  /** At most a day. */
  ttlMs: z.number().int().positive().max(86_400_000).optional(),
  data: SensorDataSchema.optional(),
};

/** The chimes a device plays by name (`DeviceEffect` `chime`): short sounds it keeps cached, with no words. */
export const DEVICE_CHIME_NAMES = ["attention", "doorbell", "alarm", "done"] as const;
export type DeviceChimeName = (typeof DEVICE_CHIME_NAMES)[number];

/** One observation a sensor source sends: a kind from the registry (`SENSOR_KINDS`) and its data, never free text it was told. */
export interface SensorSourceEmission {
  /** Unique per observation from this source. */
  readonly eventId: string;
  /** Which of its sensors saw it, kept as `<source id>:<sensor>`, such as `ha:binary_sensor.front_door`. */
  readonly sensor: string;
  readonly kind: string;
  readonly data?: Readonly<Record<string, string | number | boolean>>;
  /** How long it stays true; absent, its kind's default. */
  readonly ttlMs?: number;
}

/** What a source tells the owner. */
export interface SensorSourceHandlers {
  readonly emit: (emission: SensorSourceEmission) => void;
  readonly down: (sensors: readonly string[]) => void;
  readonly heard?: (sign: HomeSensorSign) => void;
  readonly silent?: (sensors: readonly string[]) => void;
  readonly back?: (sensors: readonly string[]) => void;
}

/** How a source is doing, for `tavi doctor`. */
export interface SensorSourceStatus {
  readonly state: "connecting" | "connected" | "down" | "refused";
  /** The entities or sensors it reads. */
  readonly sensors: number;
  /** Why it is down or refused: the last error, in a few words. */
  readonly reason?: string;
}

/**
 * A sensor source: a home system or a device's sidecar the owner reads observations from. It names the kinds it may
 * send and how often it expects to, starts on `start` and stops when `signal` aborts, reconnecting on its own while
 * it runs. `down` is called when it loses its connection, so what it said goes stale in the world state.
 *
 * `emit` is for what may start something. `heard` and `silent` are for a page that shows the home as it is: each sensor's
 * state with when it was heard, an alarm that ended, and a sensor its home system cannot reach or says nothing sure of.
 * `back` ends a `silent`: it can be reached again, which does not say that it was heard.
 */
export interface SensorSource {
  /** `ha`, `mqtt`, `matter`: the prefix of every sensor it names. */
  readonly id: string;
  readonly kinds: readonly string[];
  /** How often it reports when nothing changes; absent, it reports only on change. */
  readonly expectedIntervalMs?: number;
  start(handlers: SensorSourceHandlers, signal: AbortSignal): Promise<void>;
  status(): SensorSourceStatus;
}
