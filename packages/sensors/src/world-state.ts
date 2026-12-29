import { definedOnly } from "@tavi/contracts/util";
import {
  CAMERA_ZONES,
  VISUAL_OBJECT_LABELS,
  isSafetyKind,
  visualZoneKey,
  type CameraZone,
  type HomeAlarmKind,
  type MotionTelemetryEvent,
  type VisualObjectLabel,
} from "@tavi/contracts";

import type { StampedObservation } from "./ingress.js";

/**
 * What the owner knows of the room and the person, from what its sensors and its own conversation tell it: the last
 * value of each thing each source reports, each true for a while, and four slices built from them. It is memory
 * only and starts empty: nothing about who was where is written down, and after a restart everything is unknown.
 *
 * Every time is the owner's monotonic clock. A source that stops reporting goes stale after twice its expected
 * interval and drops out of the slices; a value past its time to live drops out on its own.
 */

/** Present, away, or unknown: after a restart, and whenever no live source reports presence. Unknown is never away. */
export type PresenceState = "present" | "away" | "unknown";

/** What a radar tracks now (`presence.targets`): how many, how many are still, and the nearest one's place. */
export interface RadarTargets {
  readonly count: number;
  readonly still?: number;
  readonly nearestMm?: number;
  readonly nearestDeg?: number;
}

export interface PresenceSlice {
  readonly state: PresenceState;
  /** How many are there, when a source can tell. */
  readonly count?: number;
  /** What a radar tracks now, while fresh. Informs only: arrivals and leavings come as `presence.entered` and `left`. */
  readonly targets?: RadarTargets;
  /** Since when, on the owner's monotonic clock: when the state last changed. */
  readonly sinceMs?: number;
}

/** How recently the person used the computer, from `os.idle`: under a minute, under ten minutes, or longer. */
export type IdleBucket = "active" | "idle" | "away";

export interface AttentionSlice {
  /** Someone is speaking to the device now (a partial transcript, an utterance, speech over its reply). */
  readonly speaking?: boolean;
  /** Someone faces the device (`attention.facing`). */
  readonly facing?: boolean;
  /** Another program uses the microphone (`os.mic`): a call. */
  readonly micInUse?: boolean;
  /** Do Not Disturb, a Focus mode, or a meeting (`os.focus`, `os.meeting`). */
  readonly busy?: boolean;
  readonly idle?: IdleBucket;
  /** When the person last spoke to Tavi, on the owner's monotonic clock. */
  readonly lastSpokeMs?: number;
  /** When the person last talked over the device, on the owner's monotonic clock. */
  readonly lastBargeInMs?: number;
}

export interface AmbientSlice {
  /** The latest reading of each quantity (`env.reading`), from any live source. */
  readonly readings: Readonly<Record<string, number>>;
  /** The last sound a classifier named (`audio.event`), while it is fresh. */
  readonly sound?: string;
  /** Where the last voice came from (`audio.direction`), while it is fresh. */
  readonly azimuthDeg?: number;
  /** A door or window open (`contact.opened`), by source. */
  readonly open: readonly string[];
  /** A door or window closed (`contact.closed`), by source: with `open`, every contact that reports now. */
  readonly closed: readonly string[];
  /** Since when each of `open` has been open, on the owner's monotonic clock, by source. */
  readonly openSince: Readonly<Record<string, number>>;
  /** Alarms sounding (`safety.*`), by kind. */
  readonly alarms: readonly string[];
  /** Each of them by its sensor, with since when it sounds. */
  readonly sounding: readonly StandingState[];
  /** The doors and the alarm sensors that are not heard: how these are now, nobody knows. */
  readonly unheard: readonly UnheardState[];
}

/** One kind of object the camera sees now (`visual.objects`): its label from the fixed list, how many, and where. */
export interface SeenObject {
  readonly label: VisualObjectLabel;
  readonly count: number;
  readonly zone?: CameraZone;
}

export interface VisualSlice {
  /** What the detector sees now, by label, from its latest report while fresh. */
  readonly objects: readonly SeenObject[];
  /** Where someone last pointed (`gesture.point`), while fresh. */
  readonly pointZone?: CameraZone;
  /** When the picture last changed (`visual.scene_changed`), on the owner's monotonic clock, while fresh. */
  readonly sceneChangedMs?: number;
}

export interface DeviceSlice {
  readonly muted?: boolean;
  readonly cameraAttached?: boolean;
  readonly controllerAttached?: boolean;
  /**
   * The battery that runs out first: this computer's (`os.power`) while it is on battery, else the lowest of the
   * device's own (`power.battery`) and the controller's (its telemetry), else this computer's on mains.
   */
  readonly batteryPct?: number;
  readonly onBattery?: boolean;
  readonly throttled?: boolean;
  /** Where the head points, from the controller's telemetry. */
  readonly pose?: { readonly panDeg: number; readonly tiltDeg: number };
  /** The nearest obstacle ahead, from the controller's telemetry or a ranger (`range.distance` within ±30° of ahead), while fresh. */
  readonly obstacleCm?: number;
  /** A drop ahead of a wheel (`range.cliff`), while fresh. */
  readonly cliff?: boolean;
  /** How the device leans (`motion.tilt`), as last said. */
  readonly tilt?: { readonly upright: boolean; readonly pitchDeg?: number; readonly rollDeg?: number };
  /** When it was last tipped over (`motion.tilt` not upright, or the controller's `tilt`), on the owner's monotonic clock. */
  readonly lastTiltMs?: number;
  /** When it was last tapped, from either route. */
  readonly lastTapMs?: number;
  /** When it last fell (`motion.fall`). */
  readonly lastFallMs?: number;
  /** Whether the controller is charging. */
  readonly charging?: boolean;
  /** When the device was last picked up, from either route, on the owner's monotonic clock. */
  readonly lastPickupMs?: number;
}

/** What a motion controller reports of itself (its telemetry), each field when it says. */
export interface ControllerTelemetry {
  readonly panDeg?: number | undefined;
  readonly tiltDeg?: number | undefined;
  readonly obstacleCm?: number | undefined;
  readonly event?: MotionTelemetryEvent | undefined;
  readonly batteryPct?: number | undefined;
  readonly charging?: boolean | undefined;
}

export interface WorldSnapshot {
  readonly presence: PresenceSlice;
  readonly attention: AttentionSlice;
  readonly ambient: AmbientSlice;
  readonly device: DeviceSlice;
  readonly visual: VisualSlice;
  /** The sources reporting now, and those gone stale. */
  readonly sources: { readonly live: readonly string[]; readonly stale: readonly string[] };
}

/** What the owner itself knows and writes in: the person speaking, a barge-in, the mute switch, what is attached. */
export type OwnerFact =
  | { readonly kind: "speaking"; readonly speaking: boolean }
  | { readonly kind: "spoke" }
  | { readonly kind: "bargeIn" }
  | { readonly kind: "muted"; readonly muted: boolean }
  | { readonly kind: "cameraAttached"; readonly attached: boolean }
  | { readonly kind: "controllerAttached"; readonly attached: boolean }
  /** The board's own reading of whether its CPU is throttled (a device's owner reads it; it runs no OS probe). */
  | { readonly kind: "throttled"; readonly throttled: boolean }
  | { readonly kind: "telemetry"; readonly telemetry: ControllerTelemetry };

/** A room reading (`env.reading`) of one source. */
export interface SourceReading {
  readonly source: string;
  readonly quantity: string;
  readonly value: number;
  readonly ageMs: number;
}

/** The last a source said of one thing, in force or not. */
export interface LastReport {
  readonly source: string;
  readonly kind: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly ageMs: number;
  /** How long ago it was said, which is later than it was taken where its source said again what it had. */
  readonly saidMs?: number;
  /** It is no older than such a thing holds, whether or not its source is still heard from. */
  readonly holds: boolean;
}

/** A door, or an alarm that sounds, of which something else knows how it stands: it holds for as long as that says so. */
export interface StandingState {
  readonly source: string;
  readonly kind: "contact.opened" | "contact.closed" | "safety.water" | "safety.smoke" | "safety.co";
  /** Since when, on the owner's monotonic clock. */
  readonly sinceMs: number;
}

/** A door or an alarm sensor that is not heard. */
export interface UnheardState {
  readonly source: string;
  readonly is: "contact" | HomeAlarmKind;
}
const UNHEARD_OF = {
  "contact.opened": "contact",
  "contact.closed": "contact",
  "safety.water": "water",
  "safety.smoke": "smoke",
  "safety.co": "co",
} as const satisfies Record<StandingState["kind"], UnheardState["is"]>;

export interface WorldState {
  /** An observation that passed the ingress. */
  observe(observation: StampedObservation): void;
  /** Something the owner knows itself. */
  note(fact: OwnerFact): void;
  /** A source's expected interval between reports: it goes stale after twice that with nothing from it. */
  expect(source: string, intervalMs: number): void;
  /** Sources whose connection dropped: what they said is stale until they report again. */
  down(sources: readonly string[]): void;
  /** Sources that are there again, and have nothing new to say: what they said last holds. */
  back(sources: readonly string[]): void;
  /** Sources that are gone: what they said is forgotten, and is not theirs again when one of that name comes. */
  forget(sources: readonly string[]): void;
  /** Forgets the reports that `is` picks, of sources that stay. */
  forgetReports(is: (report: Pick<LastReport, "kind" | "source" | "data">) => boolean): void;
  presence(): PresenceSlice;
  attention(): AttentionSlice;
  ambient(): AmbientSlice;
  device(): DeviceSlice;
  /** Each room reading in force, and which source took it. */
  readings(): readonly SourceReading[];
  /** The last of each thing each source said, however long ago: for whoever tells its age beside it. */
  last(): readonly LastReport[];
  /** What the camera sees; with `source`, only what that camera's detector said (`device:<camera id>`). */
  visual(source?: string): VisualSlice;
  snapshot(): WorldSnapshot;
}

/** How long presence must be gone before it is away: a doorway flicker is one visit. */
export const ABSENCE_BEFORE_AWAY_MS = 20_000;
/** How long "speaking" holds after the last word heard, when nothing ends it sooner. */
export const SPEAKING_HOLDS_MS = 5_000;
/** The most values kept: past it the oldest goes, so no source can grow the owner. */
export const MAX_WORLD_ENTRIES = 512;
/** The most sources whose last report is remembered: past it the one heard from longest ago is forgotten. */
export const MAX_WORLD_SOURCES = 256;
/** How long an obstacle the controller reported stays true: it reports again on change, and at least this often. */
export const OBSTACLE_HOLDS_MS = 5_000;
/** How far either side of ahead a ranger's reading counts as an obstacle in the way. */
export const OBSTACLE_AHEAD_DEG = 30;

/** How long a kind's value stays true when its observation does not say (`ttlMs`); absent here, until replaced. */
const DEFAULT_TTL_MS: Readonly<Record<string, number>> = {
  "attention.facing": 10_000,
  "audio.event": 60_000,
  "audio.direction": 5_000,
  "env.reading": 30 * 60_000,
  "device.reading": 60_000,
  // Its device says it again well before; how long one of a device that sleeps holds is its manifest's to say.
  "device.state": 30 * 60_000,
  "os.idle": 120_000,
  "os.mic": 120_000,
  "os.power": 10 * 60_000,
  // Do Not Disturb and a meeting: true while a probe or a report keeps saying so.
  "os.focus": 120_000,
  "os.meeting": 120_000,
  "motion.pickup": 10_000,
  "motion.tap": 10_000,
  "motion.fall": 60_000,
  "range.distance": OBSTACLE_HOLDS_MS,
  "range.cliff": OBSTACLE_HOLDS_MS,
  // A radar reports many times a second while it tracks anyone: one not repeated is gone.
  "presence.targets": 5_000,
  "power.battery": 10 * 60_000,
  "button.pressed": 10_000,
  // An alarm holds while its source keeps saying so: one that is not said again is over.
  "safety.smoke": 10 * 60_000,
  "safety.co": 10 * 60_000,
  "safety.water": 10 * 60_000,
  // What the camera sees: its detector reports again while it does, so a report not repeated is no longer so.
  "visual.objects": 30_000,
  "visual.scene_changed": 60_000,
  "gesture.point": 10_000,
};

/** What a kind's value is kept under for its source: the pairs that replace each other share one key. */
function keyOf(observation: StampedObservation): string {
  const { kind, data } = observation;
  if (kind === "presence.entered" || kind === "presence.left") return "presence";
  if (kind === "contact.opened" || kind === "contact.closed") return "contact";
  if (kind === "mute.on" || kind === "mute.off") return "mute";
  if (kind === "env.reading") return `env.${String(data?.["quantity"] ?? "")}`;
  if (kind === "device.reading") return `${kind}.${String(data?.["reading"] ?? "")}`;
  if (kind === "device.state") return `${kind}.${String(data?.["state"] ?? "")}`;
  return kind;
}

/** A `presence.targets` report as the slice keeps it: the count, the still ones, and the nearest placed target. */
function radarTargetsOf(entry: Entry | undefined): RadarTargets | undefined {
  const data = entry?.observation.data;
  if (data === undefined || typeof data["count"] !== "number") return undefined;
  const placed = [1, 2, 3]
    .flatMap((place) => {
      const mm = data[`t${String(place)}Mm`];
      const deg = data[`t${String(place)}Deg`];
      return typeof mm === "number" ? [{ mm, ...(typeof deg === "number" ? { deg } : {}) }] : [];
    })
    .sort((a, b) => a.mm - b.mm);
  const nearest = placed[0];
  return {
    count: data["count"],
    ...(typeof data["still"] === "number" ? { still: data["still"] } : {}),
    ...(nearest === undefined ? {} : { nearestMm: nearest.mm }),
    ...(nearest?.deg === undefined ? {} : { nearestDeg: nearest.deg }),
  };
}

/** A `motion.tilt` report as the slice keeps it. */
function tiltOf(entry: Entry | undefined): DeviceSlice["tilt"] {
  const data = entry?.observation.data;
  if (data === undefined || typeof data["upright"] !== "boolean") return undefined;
  return {
    upright: data["upright"],
    ...(typeof data["pitchDeg"] === "number" ? { pitchDeg: data["pitchDeg"] } : {}),
    ...(typeof data["rollDeg"] === "number" ? { rollDeg: data["rollDeg"] } : {}),
  };
}

const isZone = (value: unknown): value is CameraZone => typeof value === "string" && (CAMERA_ZONES as readonly string[]).includes(value);

const isStanding = (kind: string): kind is StandingState["kind"] => Object.hasOwn(UNHEARD_OF, kind);

interface Entry {
  readonly source: string;
  readonly key: string;
  readonly observation: StampedObservation;
  /** Until when it holds, on the owner's monotonic clock; undefined: until replaced or its source goes stale. */
  readonly untilMs: number | undefined;
  /** When it came by the clock on the wall, which goes on while the computer sleeps. */
  readonly cameAt: number;
  /** When its source first said so, of what it has said again since. */
  readonly beganMs: number;
}

export function createWorldState(options: {
  readonly monotonicMs: () => number;
  /** What stands now beside what was observed. */
  readonly standing?: () => readonly StandingState[];
  /** Such states of which that is not known now. */
  readonly unheard?: () => readonly UnheardState[];
}): WorldState {
  const { standing = () => [], unheard = () => [] } = options;
  const entries = new Map<string, Entry>();
  const intervals = new Map<string, number>();
  const lastSeen = new Map<string, number>();
  const facts: {
    speakingUntilMs?: number;
    lastSpokeMs?: number;
    lastBargeInMs?: number;
    muted?: boolean;
    cameraAttached?: boolean;
    controllerAttached?: boolean;
    throttled?: boolean;
    pose?: { panDeg: number; tiltDeg: number };
    obstacle?: { cm: number; atMs: number };
    controllerBatteryPct?: number;
    charging?: boolean;
    lastPickupMs?: number;
    lastTiltMs?: number;
    lastTapMs?: number;
    lastFallMs?: number;
  } = {};
  /** The presence state as last derived, so `sinceMs` says when it changed and absence is counted from the leaving. */
  let presence: { readonly state: PresenceState; readonly sinceMs?: number } = { state: "unknown" };

  /** Sources that went down, stale until they report again. */
  const downSources = new Set<string>();
  const stale = (source: string, nowMs: number): boolean => {
    if (downSources.has(source)) return true;
    const interval = intervals.get(source);
    const seen = lastSeen.get(source);
    return interval !== undefined && seen !== undefined && nowMs - seen > 2 * interval;
  };
  const live = (nowMs: number): Entry[] =>
    [...entries.values()].filter((entry) => (entry.untilMs === undefined || nowMs < entry.untilMs) && !stale(entry.source, nowMs));
  const latest = (nowMs: number, key: string): Entry | undefined =>
    live(nowMs)
      .filter((entry) => entry.key === key)
      .sort((a, b) => a.observation.observedMs - b.observation.observedMs)
      .at(-1);
  const dataOf = (entry: Entry | undefined, name: string): unknown => entry?.observation.data?.[name];

  const derivePresence = (nowMs: number): PresenceSlice => {
    const reports = live(nowMs).filter((entry) => entry.key === "presence");
    const present = reports.filter((entry) => {
      const reported = dataOf(entry, "count");
      return typeof reported === "number" ? reported > 0 : entry.observation.kind === "presence.entered";
    });
    const counts = present.map((entry) => dataOf(entry, "count")).filter((value): value is number => typeof value === "number");
    let next: PresenceState;
    let sinceMs = nowMs;
    if (reports.length === 0) next = "unknown";
    else if (present.length > 0) {
      next = "present";
      // Present since the earliest arrival still standing, not since someone first asked.
      sinceMs = Math.min(...present.map((entry) => entry.observation.observedMs));
    } else {
      // Everyone left: away only once nobody came back for a while, so a doorway flicker is one visit.
      const leftMs = Math.max(...reports.map((entry) => entry.observation.observedMs));
      next = nowMs - leftMs >= ABSENCE_BEFORE_AWAY_MS ? "away" : presence.state;
      sinceMs = leftMs + ABSENCE_BEFORE_AWAY_MS;
    }
    if (next !== presence.state) presence = next === "unknown" ? { state: next } : { state: next, sinceMs };
    const count = next === "present" && counts.length > 0 ? Math.max(...counts) : undefined;
    const targets = radarTargetsOf(latest(nowMs, "presence.targets"));
    return { state: presence.state, ...definedOnly({ count, targets, sinceMs: presence.sinceMs }) };
  };

  const world: WorldState = {
    observe(observation) {
      const source = observation.source;
      downSources.delete(source);
      // Most recently heard last, so the one forgotten past the bound is the one heard from longest ago.
      lastSeen.delete(source);
      lastSeen.set(source, observation.arrivedMs);
      if (lastSeen.size > MAX_WORLD_SOURCES) {
        const quietest = lastSeen.keys().next().value;
        if (quietest !== undefined) {
          lastSeen.delete(quietest);
          downSources.delete(quietest);
        }
      }
      const key = keyOf(observation);
      const ttl = observation.ttlMs ?? DEFAULT_TTL_MS[observation.kind];
      const id = `${source}\u0000${key}`;
      const before = entries.get(id);
      entries.delete(id);
      entries.set(id, {
        source,
        key,
        observation,
        untilMs: ttl === undefined ? undefined : observation.observedMs + ttl,
        cameAt: Date.now(),
        beganMs: before?.observation.kind === observation.kind ? before.beganMs : observation.observedMs,
      });
      if (entries.size > MAX_WORLD_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      if (observation.kind === "mute.on" || observation.kind === "mute.off") facts.muted = observation.kind === "mute.on";
      // The moments the device's own IMU reports, kept as the controller's telemetry keeps them: one fact, either route.
      if (observation.kind === "motion.pickup") facts.lastPickupMs = observation.arrivedMs;
      if (observation.kind === "motion.tap") facts.lastTapMs = observation.arrivedMs;
      if (observation.kind === "motion.fall") facts.lastFallMs = observation.arrivedMs;
      if (observation.kind === "motion.tilt" && observation.data?.["upright"] === false) facts.lastTiltMs = observation.arrivedMs;
      // Presence is followed as it changes, so a change no one read in between is still seen as one.
      if (key === "presence") derivePresence(observation.arrivedMs);
    },
    note(fact) {
      const nowMs = options.monotonicMs();
      switch (fact.kind) {
        case "speaking":
          facts.speakingUntilMs = fact.speaking ? nowMs + SPEAKING_HOLDS_MS : nowMs;
          break;
        case "spoke":
          facts.lastSpokeMs = nowMs;
          facts.speakingUntilMs = nowMs;
          break;
        case "bargeIn":
          facts.lastBargeInMs = nowMs;
          facts.speakingUntilMs = nowMs + SPEAKING_HOLDS_MS;
          break;
        case "muted":
          facts.muted = fact.muted;
          break;
        case "cameraAttached":
          facts.cameraAttached = fact.attached;
          break;
        case "throttled":
          facts.throttled = fact.throttled;
          break;
        case "controllerAttached":
          facts.controllerAttached = fact.attached;
          // What a controller that went away last said is no longer so.
          if (!fact.attached) {
            delete facts.pose;
            delete facts.obstacle;
            delete facts.controllerBatteryPct;
            delete facts.charging;
          }
          break;
        case "telemetry": {
          const { telemetry } = fact;
          facts.controllerAttached = true;
          if (telemetry.panDeg !== undefined || telemetry.tiltDeg !== undefined)
            facts.pose = {
              panDeg: telemetry.panDeg ?? facts.pose?.panDeg ?? 0,
              tiltDeg: telemetry.tiltDeg ?? facts.pose?.tiltDeg ?? 0,
            };
          if (telemetry.obstacleCm !== undefined) facts.obstacle = { cm: telemetry.obstacleCm, atMs: nowMs };
          if (telemetry.batteryPct !== undefined) facts.controllerBatteryPct = telemetry.batteryPct;
          if (telemetry.charging !== undefined) facts.charging = telemetry.charging;
          if (telemetry.event === "pickup") facts.lastPickupMs = nowMs;
          if (telemetry.event === "tap") facts.lastTapMs = nowMs;
          if (telemetry.event === "tilt") facts.lastTiltMs = nowMs;
          break;
        }
      }
    },
    expect(source, intervalMs) {
      intervals.set(source, intervalMs);
    },
    down(sources) {
      // Only sources heard from, so the set stays within the sources kept.
      for (const source of sources) if (lastSeen.has(source)) downSources.add(source);
    },
    back(sources) {
      for (const source of sources) downSources.delete(source);
    },
    forget(sources) {
      const gone = new Set(sources);
      for (const [id, { source }] of entries) if (gone.has(source)) entries.delete(id);
      for (const source of gone) {
        lastSeen.delete(source);
        downSources.delete(source);
      }
    },
    forgetReports(is) {
      for (const [id, { source, observation }] of entries)
        if (is({ source, kind: observation.kind, data: observation.data ?? {} })) entries.delete(id);
    },
    presence: () => derivePresence(options.monotonicMs()),
    attention() {
      const nowMs = options.monotonicMs();
      const facing = dataOf(latest(nowMs, "attention.facing"), "facing");
      const mic = dataOf(latest(nowMs, "os.mic"), "inUse");
      const focus = dataOf(latest(nowMs, "os.focus"), "on");
      const meeting = dataOf(latest(nowMs, "os.meeting"), "on");
      const idleSeconds = dataOf(latest(nowMs, "os.idle"), "seconds");
      const busy = focus === true || meeting === true ? true : focus === false || meeting === false ? false : undefined;
      return {
        ...(facts.speakingUntilMs === undefined ? {} : { speaking: nowMs < facts.speakingUntilMs }),
        ...(typeof facing === "boolean" ? { facing } : {}),
        ...(typeof mic === "boolean" ? { micInUse: mic } : {}),
        ...(busy === undefined ? {} : { busy }),
        ...(typeof idleSeconds === "number" ? { idle: idleSeconds < 60 ? "active" : idleSeconds < 600 ? "idle" : "away" } : {}),
        ...(facts.lastSpokeMs === undefined ? {} : { lastSpokeMs: facts.lastSpokeMs }),
        ...(facts.lastBargeInMs === undefined ? {} : { lastBargeInMs: facts.lastBargeInMs }),
      };
    },
    readings() {
      const nowMs = options.monotonicMs();
      return live(nowMs).flatMap((entry): SourceReading[] => {
        const quantity = dataOf(entry, "quantity");
        const value = dataOf(entry, "value");
        return entry.observation.kind === "env.reading" && typeof quantity === "string" && typeof value === "number"
          ? [{ source: entry.source, quantity, value, ageMs: Math.max(0, nowMs - entry.observation.observedMs) }]
          : [];
      });
    },
    last() {
      const nowMs = options.monotonicMs();
      return [...entries.values()].map(({ source, observation, untilMs, cameAt }) => {
        // Where the monotonic clock stops as the computer sleeps, the other one says how long that was.
        const sinceMs = Math.max(nowMs - observation.arrivedMs, Date.now() - cameAt);
        const ageMs = Math.max(0, sinceMs + observation.arrivedMs - observation.observedMs);
        return {
          source,
          kind: observation.kind,
          data: observation.data ?? {},
          ageMs,
          saidMs: Math.max(0, sinceMs),
          holds: untilMs === undefined || observation.observedMs + ageMs < untilMs,
        };
      });
    },
    ambient() {
      const nowMs = options.monotonicMs();
      const current = live(nowMs);
      const readings: Record<string, number> = {};
      for (const entry of current
        .filter((each) => each.observation.kind === "env.reading")
        .sort((a, b) => a.observation.observedMs - b.observation.observedMs)) {
        const quantity = dataOf(entry, "quantity");
        const value = dataOf(entry, "value");
        if (typeof quantity === "string" && typeof value === "number") readings[quantity] = value;
      }
      const states: readonly StandingState[] = [
        ...current.flatMap(({ source, beganMs: sinceMs, observation: { kind } }) => (isStanding(kind) ? [{ source, kind, sinceMs }] : [])),
        ...standing(),
      ];
      const opened = states.filter(({ kind }) => kind === "contact.opened");
      const closed = states.filter(({ kind }) => kind === "contact.closed");
      const sounding = states.filter(({ kind }) => isSafetyKind(kind));
      const sound = dataOf(latest(nowMs, "audio.event"), "label");
      const azimuth = dataOf(latest(nowMs, "audio.direction"), "azimuthDeg");
      return {
        readings,
        ...(typeof sound === "string" ? { sound } : {}),
        ...(typeof azimuth === "number" ? { azimuthDeg: azimuth } : {}),
        open: opened.map(({ source }) => source),
        closed: closed.map(({ source }) => source),
        openSince: Object.fromEntries(opened.map(({ source, sinceMs }) => [source, sinceMs])),
        alarms: [...new Set(sounding.map(({ kind }) => kind))],
        sounding,
        unheard: [
          ...[...entries.values()].flatMap(({ source, observation: { kind } }) =>
            isStanding(kind) && stale(source, nowMs) ? [{ source, is: UNHEARD_OF[kind] }] : [],
          ),
          ...unheard(),
        ],
      };
    },
    device() {
      const nowMs = options.monotonicMs();
      const current = live(nowMs);
      const power = latest(nowMs, "os.power");
      const own = latest(nowMs, "power.battery");
      const computerPct = dataOf(power, "batteryPct");
      const ownPct = dataOf(own, "pct");
      const onBattery =
        dataOf(power, "onBattery") ?? (dataOf(own, "external") === undefined ? undefined : dataOf(own, "external") !== true);
      const devicePcts = [ownPct, facts.controllerBatteryPct].filter((pct): pct is number => typeof pct === "number");
      const battery =
        typeof computerPct === "number" && dataOf(power, "onBattery") === true
          ? computerPct
          : devicePcts.length > 0
            ? Math.min(...devicePcts)
            : computerPct;
      const charging = dataOf(own, "charging") ?? facts.charging;
      // The nearest thing ahead, by the controller or by a ranger: whichever is closer while both hold.
      const ahead = [
        ...(facts.obstacle !== undefined && nowMs - facts.obstacle.atMs < OBSTACLE_HOLDS_MS ? [facts.obstacle.cm] : []),
        ...current
          .filter((entry) => entry.observation.kind === "range.distance")
          .filter((entry) => {
            const bearing = dataOf(entry, "bearingDeg");
            return typeof bearing !== "number" || Math.abs(bearing) <= OBSTACLE_AHEAD_DEG;
          })
          .map((entry) => dataOf(entry, "distanceMm"))
          .filter((mm): mm is number => typeof mm === "number")
          .map((mm) => mm / 10),
      ];
      const obstacle = ahead.length > 0 ? Math.min(...ahead) : undefined;
      const cliffs = current.filter((entry) => entry.observation.kind === "range.cliff");
      const cliff = cliffs.length > 0 ? cliffs.some((entry) => dataOf(entry, "edge") === true) : undefined;
      const tilt = tiltOf(latest(nowMs, "motion.tilt"));
      const throttled = dataOf(power, "throttled") ?? facts.throttled;
      return {
        ...definedOnly({
          muted: facts.muted,
          cameraAttached: facts.cameraAttached,
          controllerAttached: facts.controllerAttached,
          pose: facts.pose,
          obstacleCm: obstacle,
          cliff,
          tilt,
          lastTiltMs: facts.lastTiltMs,
          lastTapMs: facts.lastTapMs,
          lastFallMs: facts.lastFallMs,
          charging: typeof charging === "boolean" ? charging : undefined,
          lastPickupMs: facts.lastPickupMs,
        }),
        ...(typeof battery === "number" ? { batteryPct: battery } : {}),
        ...(typeof onBattery === "boolean" ? { onBattery } : {}),
        ...(typeof throttled === "boolean" ? { throttled } : {}),
      };
    },
    visual(source) {
      const nowMs = options.monotonicMs();
      const seen =
        source === undefined
          ? latest(nowMs, "visual.objects")
          : live(nowMs).find((entry) => entry.key === "visual.objects" && entry.source === source);
      const objects: SeenObject[] = [];
      for (const label of VISUAL_OBJECT_LABELS) {
        const count = dataOf(seen, label);
        const zone = dataOf(seen, visualZoneKey(label));
        if (typeof count !== "number") continue;
        objects.push({ label, count, ...(isZone(zone) ? { zone } : {}) });
      }
      const point = dataOf(latest(nowMs, "gesture.point"), "zone");
      const changed = latest(nowMs, "visual.scene_changed");
      return {
        objects,
        ...(isZone(point) ? { pointZone: point } : {}),
        ...(changed === undefined ? {} : { sceneChangedMs: changed.observation.observedMs }),
      };
    },
    snapshot() {
      const nowMs = options.monotonicMs();
      const sources = [...lastSeen.keys()];
      return {
        presence: world.presence(),
        attention: world.attention(),
        ambient: world.ambient(),
        device: world.device(),
        visual: world.visual(),
        sources: {
          live: [...sources.filter((source) => !stale(source, nowMs)), ...new Set(standing().map(({ source }) => source))],
          stale: [...sources.filter((source) => stale(source, nowMs)), ...unheard().map(({ source }) => source)],
        },
      };
    },
  };
  return world;
}
