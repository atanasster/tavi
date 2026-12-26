import type { LinkCapability, RANGE_SENSORS, SensorKind } from "@tavi/contracts";
import { RANGE_MAX_MM } from "@tavi/contracts";
import { z } from "zod";

/**
 * What the parts say whose readings mean little one at a time: a ranger, a floor sensor, a motion sensor and a radar that
 * places people. Each is read here into what an owner is told, a part at a time, so that a board sends only what it reads.
 * Times are the readings' own, on a clock that never goes back.
 */

type Sensor = Extract<LinkCapability, { readonly cap: "sensor" }>;
type Vector = readonly [number, number, number];

const DEGREES = 180 / Math.PI;
/** Standard gravity, in m/s². */
const G = 9.806_65;

const size = (v: Vector): number => Math.hypot(...v);
const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** By how many degrees `a` points another way than `b`. */
const angle = (a: Vector, b: Vector): number =>
  Math.acos(Math.min(1, Math.max(-1, dot(a, b) / Math.max(size(a) * size(b), Number.MIN_VALUE)))) * DEGREES;
/** A bearing from -180 to 180. */
const folded = (deg: number): number => {
  const turned = ((((deg + 180) % 360) + 360) % 360) - 180;
  return turned === -180 ? 180 : turned;
};
const rounded = (deg: number): number => Math.round(deg * 10) / 10;

const millimetres = z.number().min(0);
const RangedSchema = z.looseObject({
  distanceMm: millimetres,
  status: z.enum(["valid", "too-close", "nothing-in-reach", "bad"]),
});
type Ranged = z.infer<typeof RangedSchema>;
const side = z.number().int().min(1).max(64);
const ZonesSchema = z
  .looseObject({ columns: side, rows: side, zones: z.array(RangedSchema) })
  .refine(({ columns, rows, zones }) => zones.length === columns * rows);
const ScanSchema = z.looseObject({
  points: z.array(z.looseObject({ angleDeg: z.number(), distanceMm: millimetres, quality: z.number() })),
});

/** The nearest thing a ranger sees, null when nothing came back, and which way it is. */
export interface Nearest {
  readonly mm: number | null;
  readonly deg: number;
  readonly sensor?: (typeof RANGE_SENSORS)[number];
}

/** A thing closer than the part can measure is there all the same; a bad reading says nothing. */
const reach = ({ status, distanceMm }: Ranged): number | null | undefined =>
  status === "bad" ? undefined : status === "nothing-in-reach" ? null : distanceMm;

/** The nearest of `seen`; undefined when each of them was bad, or there was none. */
function nearestOf(seen: readonly { readonly mm: number | null | undefined; readonly deg: number }[], ahead: number): Nearest | undefined {
  let best: Nearest | undefined;
  for (const { mm, deg } of seen) {
    if (mm === undefined) continue;
    if (mm === null) best ??= { mm: null, deg: ahead };
    else if (best === undefined || best.mm === null || mm < best.mm) best = { mm, deg };
  }
  return best;
}

/** Reads one measurement of a ranger, its grid of zones or its turn; `malformed` for what none of these is. */
export function nearest(
  { bearingDeg: ahead = 0, fieldDeg: field = 0 }: Pick<Sensor, "bearingDeg" | "fieldDeg">,
  reading: Readonly<Record<string, unknown>>,
): Nearest | undefined | "malformed" {
  const whole = (found: Nearest | undefined, sensor?: Nearest["sensor"]): Nearest | undefined =>
    found === undefined
      ? undefined
      : {
          mm: found.mm === null ? null : Math.min(RANGE_MAX_MM, Math.round(found.mm)),
          deg: rounded(folded(found.deg)),
          ...(sensor === undefined ? {} : { sensor }),
        };
  switch (reading["type"]) {
    case "range": {
      const read = RangedSchema.safeParse(reading);
      return read.success ? whole(nearestOf([{ mm: reach(read.data), deg: ahead }], ahead)) : "malformed";
    }
    case "zones": {
      const read = ZonesSchema.safeParse(reading);
      if (!read.success) return "malformed";
      const { columns, zones } = read.data;
      const step = field / columns;
      const seen = zones.map((zone, at) => ({ mm: reach(zone), deg: ahead - field / 2 + step * ((at % columns) + 0.5) }));
      return whole(nearestOf(seen, ahead), "tof");
    }
    case "scan": {
      const read = ScanSchema.safeParse(reading);
      if (!read.success) return "malformed";
      const seen = read.data.points.map(({ angleDeg, distanceMm, quality }) => ({
        mm: quality > 0 && distanceMm > 0 ? distanceMm : null,
        deg: ahead + angleDeg,
      }));
      return whole(nearestOf(seen, ahead), "lidar");
    }
    default:
      return undefined;
  }
}

/** Whether that is another thing than was last told: 2 cm or a twentieth of the way off, or 10° to the side. */
export function isElsewhere(was: Nearest, now: Nearest): boolean {
  if (was.mm === null || now.mm === null) return was.mm !== now.mm;
  return Math.abs(was.mm - now.mm) >= Math.max(20, was.mm / 20) || Math.abs(folded(now.deg - was.deg)) >= 10;
}

/** Under this share of the floor it rode on, no floor is there. */
const EDGE_SHARE = 0.2;
/** Under so little it is an edge whatever the floor was: a device switched on over a drop has no floor to compare with. */
const EDGE_LEAST = 0.03;
/** An edge is one for so long before it is told. */
const EDGE_HOLD_MS = 30;
/** How much one reading moves what the floor is taken to send back. */
const FLOOR_LEARN = 0.05;

const FloorSchema = z.looseObject({ reflectance: z.number().min(0).max(1) });

/**
 * A floor sensor, which rides on a floor: answers whether there is an edge now. A drop and a black matt floor alike send back
 * little, and are both told as an edge. `resumed`: it was silent before this one. The floor it rode on and the edge it stood at
 * are what they were; what it was timing is not.
 */
export function floorSense(): (reading: Readonly<Record<string, unknown>>, atMs: number, resumed?: boolean) => boolean | "malformed" {
  let floor: number | undefined;
  let underSince: number | undefined;
  let edge = false;
  return (reading, atMs, resumed = false) => {
    const read = FloorSchema.safeParse(reading);
    if (!read.success) return "malformed";
    if (resumed) underSince = undefined;
    const { reflectance } = read.data;
    if (reflectance < Math.max(EDGE_LEAST, (floor ?? 0) * EDGE_SHARE)) {
      underSince ??= atMs;
      edge ||= atMs - underSince >= EDGE_HOLD_MS;
      return edge;
    }
    underSince = undefined;
    edge = false;
    // Only a floor is learned from, never an edge.
    floor = floor === undefined ? reflectance : floor + (reflectance - floor) * FLOOR_LEARN;
    return false;
  };
}

/** How a device leans, of a motion sensor that held still for a moment. */
export interface Lean {
  readonly upright: boolean;
  readonly gravity: Vector;
}

/** Whether that is another lean than was last told. */
export const isOtherLean = (was: Lean, now: Lean): boolean => was.upright !== now.upright || angle(was.gravity, now.gravity) >= 10;

/** A lean as an owner takes it: pitch from -90 to 90 and roll from -180 to 180, defined lying on a side or upside down too. */
export function leanData({ upright, gravity: [x, y, z_] }: Lean): Readonly<Record<string, boolean | number>> {
  return {
    upright,
    pitchDeg: rounded(Math.atan2(x, Math.hypot(y, z_)) * DEGREES),
    rollDeg: rounded(Math.atan2(y, z_) * DEGREES),
  };
}

const FALLING_MS2 = 0.3 * G;
const FALL_LEAST_MS = 150;
const LANDING_MS2 = 2 * G;
const LANDING_WITHIN_MS = 500;
/** Taps so soon after a landing are the landing. */
const LANDED_MS = 1_000;
const LIFT_MS2 = 1;
const LIFT_LEAST_MS = 80;
/** How long it is still before it may be picked up again. */
const SETTLED_MS = 1_000;
/** How long gravity stays the same before a lean is read of it, and how far it may wander meanwhile. */
const LEAN_HOLD_MS = 500;
const LEAN_WANDER_DEG = 2;
/** Past this lean it is not upright. */
const UPRIGHT_DEG = 45;

const VectorSchema = z.tuple([z.number(), z.number(), z.number()]);
const ReportSchema = z.discriminatedUnion("report", [
  z.looseObject({ report: z.literal("acceleration"), ms2: VectorSchema }),
  z.looseObject({ report: z.literal("linear-acceleration"), ms2: VectorSchema }),
  z.looseObject({ report: z.literal("gravity"), ms2: VectorSchema }),
  z.looseObject({ report: z.literal("tap"), double: z.boolean() }),
  z.looseObject({ report: z.enum(["rotation", "gyroscope", "stability"]) }),
]);

/** Something that happened to a device, once. */
export interface Happened {
  readonly kind: Extract<SensorKind, "motion.fall" | "motion.pickup" | "motion.tap">;
  readonly data?: Readonly<Record<string, number>>;
}

/** A motion sensor: what happened by this report, and how the device leans when the report says it. */
export function motionSense(): (
  reading: Readonly<Record<string, unknown>>,
  atMs: number,
) => { readonly happened?: Happened; readonly lean?: Lean } | "malformed" {
  let fallingSince: number | undefined;
  /** A fall long enough, which waits for its landing. */
  let fell: { readonly endedMs: number; readonly forMs: number } | undefined;
  let landedMs: number | undefined;
  let gravity: Vector | undefined;
  let stillSince: number | undefined;
  /** It has settled since it was last picked up. */
  let settled = false;
  let liftingSince: number | undefined;
  let holding: { readonly sinceMs: number; readonly gravity: Vector } | undefined;

  const accelerated = (ms2: Vector, atMs: number): Happened | undefined => {
    const total = size(ms2);
    if (total < FALLING_MS2) fallingSince ??= atMs;
    else if (fallingSince !== undefined) {
      const forMs = atMs - fallingSince;
      fallingSince = undefined;
      if (forMs >= FALL_LEAST_MS) fell = { endedMs: atMs, forMs };
    }
    if (fell === undefined) return undefined;
    const { endedMs, forMs } = fell;
    if (atMs - endedMs > LANDING_WITHIN_MS) fell = undefined;
    else if (total >= LANDING_MS2) {
      fell = undefined;
      landedMs = atMs;
      settled = false;
      return { kind: "motion.fall", data: { freefallMs: Math.min(10_000, Math.round(forMs)) } };
    }
    return undefined;
  };
  const moved = (ms2: Vector, atMs: number): Happened | undefined => {
    if (size(ms2) < LIFT_MS2) {
      stillSince ??= atMs;
      settled ||= atMs - stillSince >= SETTLED_MS;
    } else stillSince = undefined;
    // Along gravity's up: rising is positive.
    if (gravity === undefined || dot(ms2, gravity) / Math.max(size(gravity), Number.MIN_VALUE) < LIFT_MS2) {
      liftingSince = undefined;
      return undefined;
    }
    liftingSince ??= atMs;
    if (!settled || atMs - liftingSince < LIFT_LEAST_MS) return undefined;
    settled = false;
    return { kind: "motion.pickup" };
  };
  const leans = (now: Vector, atMs: number): Lean | undefined => {
    gravity = now;
    if (holding === undefined || angle(holding.gravity, now) > LEAN_WANDER_DEG) holding = { sinceMs: atMs, gravity: now };
    return atMs - holding.sinceMs < LEAN_HOLD_MS ? undefined : { upright: angle(now, [0, 0, 1]) < UPRIGHT_DEG, gravity: now };
  };

  return (reading, atMs) => {
    const read = ReportSchema.safeParse(reading);
    if (!read.success) return "malformed";
    const { data } = read;
    const once = (happened: Happened | undefined) => (happened === undefined ? {} : { happened });
    switch (data.report) {
      case "acceleration":
        return once(accelerated(data.ms2, atMs));
      case "linear-acceleration":
        return once(moved(data.ms2, atMs));
      case "gravity": {
        const lean = leans(data.ms2, atMs);
        return lean === undefined ? {} : { lean };
      }
      case "tap":
        if (fell !== undefined || (landedMs !== undefined && atMs - landedMs <= LANDED_MS)) return {};
        return { happened: { kind: "motion.tap", data: { count: data.double ? 2 : 1 } } };
      default:
        return {};
    }
  };
}

/** How long a radar that places people places nobody before they have left. */
const LEFT_AFTER_MS = 5_000;
const TargetsSchema = z.looseObject({
  targets: z.array(z.looseObject({ xMm: z.number(), yMm: z.number(), speedCmS: z.number() })).max(3),
});

/**
 * A radar that places people: whether somebody is there. A frame with nobody in it is no leaving yet. `resumed`: it was silent
 * before this one. Who was there is there still, and is not greeted again; the leaving it was timing begins anew.
 */
export function targetSense(): (reading: Readonly<Record<string, unknown>>, atMs: number, resumed?: boolean) => boolean | "malformed" {
  let there = false;
  let emptySince: number | undefined;
  return (reading, atMs, resumed = false) => {
    const read = TargetsSchema.safeParse(reading);
    if (!read.success) return "malformed";
    if (resumed) emptySince = undefined;
    if (read.data.targets.length > 0) {
      there = true;
      emptySince = undefined;
    } else {
      emptySince ??= atMs;
      there &&= atMs - emptySince < LEFT_AFTER_MS;
    }
    return there;
  };
}
