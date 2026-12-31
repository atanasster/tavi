import {
  HOME_ALARM_KINDS,
  HOME_ALARMS_MAX,
  HOME_COMFORT_KINDS,
  HOME_DOORS_MAX,
  HOME_READING_KINDS,
  HOME_ROOMS_SHOWN,
  digitsThatFit,
  fromDigits,
  homeFactOf,
  homeShowOf,
  inDigits,
  isOtherKind,
  isReadingKind,
  quantityOf,
  readingMax,
  readingsInOrder,
  readingTitle,
  unitWords,
  type DeviceHome,
  type HomeAlarm,
  type HomeAlarmKind,
  type HomeComfortable,
  type HomeDoor,
  HOME_POWER,
  type HomeHistoryKeep,
  type HomeKnownReading,
  type HomeMeasure,
  type HomeReadingKind,
  type HomeRoom,
  type HomeSensorFact,
  type HomeSensors,
  type HomeSensorSign,
  type HomeShownMeasure,
  type HomeShow,
  type NamedSensor,
  type StateSilence,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { HomeRecorder } from "./history.js";
import type { PresenceDays, PresencePlace } from "./presence-day.js";
import { createQuietHabits, READING_SILENT_MS, type QuietHabits } from "./quiet.js";

/**
 * A home's sensors as they are now, for a page that shows them. The world state answers "what holds now" and lets go of
 * what it was not told again; a page has to say more than that: that the kitchen is dry because its sensor said so ten
 * minutes ago, and that the cellar's was last heard on Tuesday. So here each sensor's last state is kept with when it was
 * heard, however long ago. In memory only.
 */

/**
 * A door, an alarm or presence that was not heard for this long is not said to be so any more: most are on a battery, and
 * say that they are there every few hours. Of a reading, its sensor's habit says how long (`createQuietHabits`).
 */
export const STATE_SILENT_MS = 6 * 60 * 60_000;
/** A home system that cannot be reached for this long hears no leak either. */
export const SOURCE_DOWN_MS = 2 * 60_000;
/** Two readings of a clock for one moment differ by as much: a time this little earlier is not an earlier one. */
const CLOCKS_APART_MS = 2_000;
/** The most facts kept: past it the oldest goes, but for an alarm that sounds. */
const FACTS_MAX = 1_024;
/** When an alarm sensor was last heard is told to this, so a page is not sent again for each sign of life. */
const HEARD_STEP_S = 600;

/** One fact of a sensor's, and how far it can be relied on. */
export interface HomeSensorNow {
  readonly fact: HomeSensorFact;
  /** When it was last heard, on the wall clock; undefined where nobody knows. */
  readonly heardAt: number | undefined;
  /** Since when it is so: when it was first seen so, where its home system does not say. */
  readonly sinceAt: number;
  readonly lost: boolean;
}

/** The same of one that is looked for by its source, with since when on the monotonic clock. */
export interface HomeSensorState extends HomeSensorNow {
  readonly sensor: string;
  readonly sinceMs: number;
}

/** A door or an alarm of the home's, by its sensor. */
export interface HomeStateSensor {
  readonly sensor: string;
  readonly is: "contact" | HomeAlarmKind;
}

export interface HomeLedger {
  heard(sign: HomeSensorSign): void;
  /** Their home system says that it cannot reach them, or that it does not know how they are. */
  silent(sensors: readonly string[]): void;
  /** It can reach them again. That says nothing of when they were heard. */
  back(sensors: readonly string[]): void;
  /** Their home system cannot be reached. */
  down(sensors: readonly string[]): void;
  /** When a door, an alarm or presence of `sensor` is not heard any more, where that is known of it: after `STATE_SILENT_MS` and `SOURCE_DOWN_MS` of any other. */
  silentAfter(sensor: string, silence: StateSilence | undefined): void;
  /** Forgets what those that `which` picks said: they are others now, or gone. */
  forget(which: (sensor: string, is: HomeSensorFact["is"]) => boolean): void;
  /** These are there: one that never says anything is not heard. */
  expect(sensors: readonly HomeStateSensor[]): void;
  /** The doors and the alarms read through `source` that are not heard now, of which none sounds. */
  unheard(source: string): readonly HomeStateSensor[];
  now(sensor: string, is: HomeSensorFact["is"]): HomeSensorNow | undefined;
  /** How the sensors are that are read through `source`. */
  of(source: string): readonly HomeSensorState[];
  /** Told of anything that may make a page look different. Answers how to stop. */
  onChange(listener: () => void): () => void;
}

/** A moment on both clocks: the monotonic one stops as the computer sleeps, and the other is set. */
export interface Moment {
  readonly at: number;
  readonly ms: number;
}
/** Later on either clock: one that was set back hides nothing that was heard since, nor one that slept. */
const isLater = (moment: Moment, than: Moment): boolean => moment.ms > than.ms || moment.at > than.at;
export const isEarlier = (moment: Moment, than: Moment): boolean =>
  !isLater({ at: moment.at + CLOCKS_APART_MS, ms: moment.ms + CLOCKS_APART_MS }, than);

interface Kept {
  readonly sensor: string;
  readonly fact: HomeSensorFact;
  /** When its sensor said the fact, and when it was last heard at all. */
  readonly said: Moment | undefined;
  readonly heard: Moment | undefined;
  readonly since: Moment;
}

const valueOf = (fact: HomeSensorFact): number | boolean => {
  switch (fact.is) {
    case "contact":
      return fact.open;
    case "presence":
      return fact.there;
    case "battery":
      return fact.pct;
    case "water":
    case "smoke":
    case "co":
      return fact.on;
    default:
      return fact.value;
  }
};
const isAlarm = (is: HomeSensorFact["is"]): boolean => (HOME_ALARM_KINDS as readonly string[]).includes(is);

export interface HomeLedgerOptions {
  readonly monotonicMs: () => number;
  readonly wallMs?: () => number;
  /** How long each sensor is used to being silent; one of its own by default. */
  readonly quiet?: QuietHabits;
  /** What is written down of what is heard; absent, nothing is. */
  readonly recorder?: Pick<HomeRecorder, "heard" | "away" | "back">;
}

export function createHomeLedger(options: HomeLedgerOptions): HomeLedger {
  const { recorder, quiet = createQuietHabits() } = options;
  const wallMs = options.wallMs ?? Date.now;
  const facts = new Map<string, Kept>();
  const silent = new Set<string>();
  /** Since when each sensor's home system is away. */
  const downSince = new Map<string, Moment>();
  const silences = new Map<string, StateSilence>();
  /** Those that are known to be there, by the key of their fact. */
  const expected = new Map<string, HomeStateSensor>();
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of listeners) listener();
  };
  const keyOf = (sensor: string, is: HomeSensorFact["is"]): string => `${sensor} ${is}`;
  const ofSensor = (sensor: string): Kept[] => [...facts.values()].filter((kept) => kept.sensor === sensor);
  /**
   * Whether a fact, said `heard`, gives way to the one that is kept. A broker may hold a state from last month and hand it
   * over again: it must not end an alarm that was heard since. One that begins an alarm is believed whatever its time,
   * as the clock of a home system may be behind.
   */
  const isOver = (fact: HomeSensorFact, heard: Moment | undefined, kept: Kept): boolean => {
    if (kept.said === undefined || (isAlarm(fact.is) && valueOf(fact) === true)) return false;
    return heard === undefined ? isAlarm(fact.is) && valueOf(kept.fact) === true : isEarlier(heard, kept.said);
  };

  const nowOf = ({ sensor, fact, heard, since: sinceIt }: Kept): HomeSensorState => {
    const moment: Moment = { at: wallMs(), ms: options.monotonicMs() };
    const agoMs = (then: Moment): number => Math.max(moment.ms - then.ms, moment.at - then.at);
    const ageMs = heard === undefined ? undefined : agoMs(heard);
    const down = downSince.get(sensor);
    const isReading = isReadingKind(fact.is);
    const { silentMs, awayMs = Number.POSITIVE_INFINITY } = silences.get(sensor) ?? { silentMs: STATE_SILENT_MS, awayMs: SOURCE_DOWN_MS };
    // While its home system is away, how long its sensor is used to being silent says nothing.
    const silentAfterMs = isReading ? Math.min(quiet.silentAfterMs(sensor), down === undefined ? Infinity : READING_SILENT_MS) : silentMs;
    return {
      sensor,
      fact,
      heardAt: heard?.at,
      sinceAt: sinceIt.at,
      sinceMs: sinceIt.ms,
      lost:
        ageMs === undefined || silent.has(sensor) || ageMs >= silentAfterMs || (!isReading && down !== undefined && agoMs(down) >= awayMs),
    };
  };

  return {
    heard({ sensor, fact, ageMs, sinceMs, everyMs }) {
      // Before the recorder is told, which judges the silence that ends here by it.
      if (fact !== undefined || everyMs !== undefined) quiet.expects(sensor, everyMs ?? 0);
      const at = wallMs();
      const heard: Moment | undefined = ageMs === undefined ? undefined : { at: at - ageMs, ms: options.monotonicMs() - ageMs };
      // A state somebody else holds says nothing of whether the sensor is there.
      if (heard !== undefined || !silent.has(sensor)) recorder?.back([sensor]);
      // Before its habit is told of it: the silence that ends here is judged by those before.
      recorder?.heard(sensor, fact, heard);
      if (
        heard !== undefined &&
        (ofSensor(sensor).some((kept) => isReadingKind(kept.fact.is)) || (fact !== undefined && isReadingKind(fact.is)))
      )
        quiet.heard(sensor, heard.ms);
      let differs = downSince.delete(sensor);
      // A state somebody else holds says nothing of whether the sensor is there.
      if (heard !== undefined) differs = silent.delete(sensor) || differs;
      if (heard !== undefined)
        for (const kept of ofSensor(sensor)) {
          // An older sign never takes the place of a later one.
          if (kept.heard !== undefined && !isLater(heard, kept.heard)) continue;
          facts.set(keyOf(sensor, kept.fact.is), { ...kept, heard });
          differs = true;
        }
      const key = fact === undefined ? "" : keyOf(sensor, fact.is);
      const before = facts.get(key);
      if (fact !== undefined && (before === undefined || !isOver(fact, heard, before))) {
        const same = before !== undefined && valueOf(before.fact) === valueOf(fact);
        const saidSince = sinceMs === undefined ? undefined : at - sinceMs;
        const nowMs = options.monotonicMs();
        const since =
          same && (saidSince === undefined || Math.abs(saidSince - before.since.at) <= CLOCKS_APART_MS)
            ? before.since
            : sinceMs === undefined
              ? (heard ?? { at, ms: nowMs })
              : { at: at - sinceMs, ms: nowMs - sinceMs };
        facts.delete(key);
        facts.set(key, {
          sensor,
          fact,
          said: heard ?? (same ? before.said : undefined),
          // Another state with no time of its own: when its sensor was last heard was of the one before it.
          heard: heard === undefined && !same ? undefined : (before?.heard ?? heard),
          since,
        });
        if (facts.size > FACTS_MAX) {
          // An alarm goes only by its own sensor's word, however long ago that was.
          const oldest = [...facts].find(([, { fact: one }]) => !(isAlarm(one.is) && valueOf(one) === true))?.[0];
          if (oldest !== undefined) facts.delete(oldest);
        }
        differs ||= !same || before.since.at !== since.at;
      }
      if (differs) changed();
    },
    silent(sensors) {
      const before = silent.size;
      const now = { at: wallMs(), ms: options.monotonicMs() };
      for (const sensor of sensors) {
        silent.add(sensor);
        quiet.broke(sensor);
      }
      recorder?.away(sensors, now);
      if (silent.size !== before) changed();
    },
    back(sensors) {
      const there = sensors.filter((sensor) => silent.delete(sensor));
      recorder?.back(there.filter((sensor) => !downSince.has(sensor)));
      if (there.length > 0) changed();
    },
    down(sensors) {
      const since: Moment = { at: wallMs(), ms: options.monotonicMs() };
      for (const sensor of sensors) {
        if (!downSince.has(sensor)) downSince.set(sensor, since);
        quiet.broke(sensor);
      }
      recorder?.away(sensors, since);
    },
    silentAfter(sensor, silence) {
      if (silence === undefined) silences.delete(sensor);
      else silences.set(sensor, silence);
    },
    forget(which) {
      for (const [key, { sensor, is }] of expected) if (which(sensor, is)) expected.delete(key);
      const gone = [...facts].filter(([, { sensor, fact }]) => which(sensor, fact.is));
      for (const [key] of gone) facts.delete(key);
      for (const [, { sensor }] of gone)
        if (ofSensor(sensor).length === 0) for (const known of [silences, downSince, silent]) known.delete(sensor);
      if (gone.length > 0) changed();
    },
    expect(sensors) {
      for (const one of sensors) expected.set(keyOf(one.sensor, one.is), one);
    },
    unheard(source) {
      const isOf = ({ sensor }: { readonly sensor: string }): boolean => sensor.startsWith(`${source}:`);
      const fellSilent = [...facts.values()].filter(isOf).flatMap((kept): HomeStateSensor[] => {
        const { sensor, fact } = kept;
        const isIt = fact.is === "contact" || ("on" in fact && !fact.on);
        return isIt && nowOf(kept).lost ? [{ sensor, is: fact.is }] : [];
      });
      return [...fellSilent, ...[...expected].flatMap(([key, one]) => (isOf(one) && !facts.has(key) ? [one] : []))];
    },
    now(sensor, is) {
      const kept = facts.get(keyOf(sensor, is));
      if (kept === undefined) return undefined;
      const { fact, heardAt, sinceAt, lost } = nowOf(kept);
      return { fact, heardAt, sinceAt, lost };
    },
    of: (source) => [...facts.values()].filter(({ sensor }) => sensor.startsWith(`${source}:`)).map(nowOf),
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const secondsOf = (at: number | undefined): number => (at === undefined ? 0 : Math.max(0, Math.floor(at / 1_000)));
const heardOf = (at: number | undefined): number => Math.floor(secondsOf(at) / HEARD_STEP_S) * HEARD_STEP_S;

/** No more than a screen can say, whatever a sensor sends. */
const withinMost = (kind: HomeReadingKind, value: number): number => Math.min(readingMax(kind), Math.max(-readingMax(kind), value));

/** How much of a home is told at most. */
export interface HomeExtent {
  readonly rooms: number;
  readonly doors: number;
  readonly alarms: number;
}
const ON_A_SCREEN: HomeExtent = { rooms: HOME_ROOMS_SHOWN, doors: HOME_DOORS_MAX, alarms: HOME_ALARMS_MAX };
/** In a chat, which has room for all. */
export const ALL_OF_HOME: HomeExtent = { rooms: Infinity, doors: Infinity, alarms: Infinity };

/** The rooms with something of `shows` in them, `most` at most. */
const roomsShown = ({ rooms, sensors }: HomeSensors, shows: readonly HomeShow[], most: number): HomeSensors["rooms"] => {
  const used = new Set(sensors.flatMap(({ is, room }) => (homeShowOf(is) === is && shows.includes(homeShowOf(is)) ? [room] : [])));
  return rooms.filter(({ name }) => used.has(name)).slice(0, most);
};

/** A room's reading that is remembered: whose chart a device that shows its kind may ask for. */
export interface HomeRemembered {
  readonly room: string;
  readonly reading: HomeReadingKind;
  readonly sensor: string;
  /** Of a kind that Tavi has no word for. */
  readonly measure?: HomeMeasure;
  /** For how long, where that is its own and not the home's. */
  readonly keep?: HomeHistoryKeep;
}
export function homeRememberedOf(
  home: HomeSensors,
  shows: readonly HomeShow[],
  { rooms }: Pick<HomeExtent, "rooms"> = ON_A_SCREEN,
): readonly HomeRemembered[] {
  const kinds = readingsInOrder(shows);
  return roomsShown(home, shows, rooms).flatMap(({ name }) =>
    kinds.flatMap((reading) => {
      // The one whose reading the room shows (`homeOf`).
      const sensor = home.sensors.find(({ room, is }) => room === name && is === reading);
      if (sensor === undefined) return [];
      // What a room draws is remembered of its meters, and of the room only where that is of each of them.
      const isKept = sensor.keep !== undefined || (reading !== HOME_POWER && home.history?.kinds.includes(reading) === true);
      if (!isKept) return [];
      const { measure, keep } = sensor;
      return [{ room: name, reading, sensor: sensor.sensor, ...definedOnly({ measure, keep }) }];
    }),
  );
}

/** The rooms whose day a device that shows `shows` draws, each with its sensor. */
export const homePresenceOf = (home: HomeSensors, shows: readonly HomeShow[]): readonly PresencePlace[] =>
  shows.includes("presence-day")
    ? home.sensors.flatMap(({ sensor, is, room }) => (is === "presence" && room !== undefined ? [{ sensor, room }] : []))
    : [];

/** As many as there is room for, in their order: where there are more, those that matter now are among them. */
const firstOf = <One>(all: readonly One[], most: number, matters: (one: One) => boolean): One[] => {
  if (all.length <= most) return [...all];
  const kept = new Set([...all.filter(matters), ...all.filter((one) => !matters(one))].slice(0, most));
  return all.filter((one) => kept.has(one));
};

/** Who is in a room by all its presence sensors: somebody once any says so, and nobody only where each does. */
function whoOf(sensors: readonly (HomeSensorNow | undefined)[]): HomeRoom["who"] {
  const said = sensors.map((now) => (now === undefined || now.lost || now.fact.is !== "presence" ? undefined : now.fact.there));
  if (said.includes(true)) return "somebody";
  return said.length === 0 || said.includes(undefined) ? undefined : "nobody";
}
/** The same of a day, quarter by quarter (`PresenceDays.day`). */
function dayOf(sensors: readonly (string | undefined)[]): string | undefined {
  const [first, ...others] = sensors.filter((day) => day !== undefined);
  if (first === undefined) return undefined;
  return [...first]
    .map((quarter, at) => ["1", "-"].find((one) => one === quarter || others.some((day) => day[at] === one)) ?? "0")
    .join("");
}

/**
 * What a device that may show `shows` is sent of the home, with the days of presence that are noted: only those kinds, and of a room only what is measured there. A
 * room with nothing left to show is left out, as its name alone says that there is something.
 */
export function homeOf(
  home: HomeSensors,
  ledger: Pick<HomeLedger, "now">,
  shows: readonly HomeShow[],
  days?: Pick<PresenceDays, "day">,
  most: HomeExtent = ON_A_SCREEN,
): DeviceHome {
  const may = new Set(shows);
  const named = home.sensors.filter(({ is }) => may.has(homeShowOf(is)));
  const nowOf = ({ sensor, is }: NamedSensor): HomeSensorNow | undefined => ledger.now(sensor, homeFactOf(is));

  const otherKinds = [...new Set(named.map(({ is }) => is).filter(isOtherKind))];
  /** Of the kinds that it may show. */
  const comfortOf = (range: HomeComfortable | undefined): HomeComfortable | undefined => {
    const its = HOME_COMFORT_KINDS.flatMap((kind) => (range?.[kind] === undefined || !may.has(kind) ? [] : [[kind, range[kind]]]));
    return its.length === 0 ? undefined : Object.fromEntries(its);
  };

  const rooms = roomsShown(home, shows, most.rooms).flatMap(({ name, picture, comfortable: own, outside }): HomeRoom[] => {
    const here = named.filter(({ room, is }) => room === name && homeShowOf(is) === is);
    const readings: Partial<Record<HomeKnownReading, number | null>> = {};
    const lost: Partial<Record<HomeKnownReading, number>> = {};
    for (const kind of HOME_READING_KINDS) {
      const sensor = here.find(({ is }) => is === kind);
      if (sensor === undefined) continue;
      const now = nowOf(sensor);
      readings[kind] = now === undefined ? null : withinMost(kind, Number(valueOf(now.fact)));
      if (now?.lost === true) lost[kind] = secondsOf(now.heardAt);
    }
    const others = otherKinds.flatMap((reading): NonNullable<HomeRoom["others"]> => {
      const sensor = here.find(({ is }) => is === reading);
      if (sensor === undefined) return [];
      const now = nowOf(sensor);
      const value = withinMost(reading, Number(now === undefined ? 0 : valueOf(now.fact)));
      const digits = digitsThatFit(reading, sensor.measure, value);
      return [
        {
          reading,
          now: now === undefined ? null : fromDigits(inDigits(value, digits), digits),
          digits,
          ...(now?.lost === true ? { lost: secondsOf(now.heardAt) } : {}),
        },
      ];
    });
    const comfort = comfortOf(own);
    const hasComfort = HOME_COMFORT_KINDS.some((kind) => readings[kind] !== undefined);
    const presence = here.filter(({ is }) => is === "presence");
    const who = whoOf(presence.map(nowOf));
    const day = may.has("presence-day") ? dayOf(presence.map(({ sensor }) => days?.day({ sensor, room: name }))) : undefined;
    return [
      {
        name,
        picture: picture ?? "room",
        ...readings,
        ...(Object.keys(lost).length === 0 ? {} : { lost }),
        ...(others.length === 0 ? {} : { others }),
        ...(hasComfort && outside === true ? { outside } : hasComfort && comfort !== undefined ? { comfortable: comfort } : {}),
        ...(who === undefined ? {} : { who }),
        ...(day === undefined ? {} : { was: day }),
      },
    ];
  });

  const nameOf = ({ name, room }: NamedSensor): string => name ?? room ?? "";
  const doors = named
    .filter(({ is }) => is === "door" || is === "window")
    .map((sensor): HomeDoor => {
      const now = nowOf(sensor);
      const open = now !== undefined && !now.lost && valueOf(now.fact) === true;
      return {
        name: nameOf(sensor),
        ...(sensor.is === "window" ? { window: true as const } : {}),
        open,
        ...(open ? { since: secondsOf(now.sinceAt) } : {}),
        ...(now === undefined || now.lost ? { lost: secondsOf(now?.heardAt) } : {}),
      };
    });

  const alarms = named
    .filter((sensor): sensor is NamedSensor & { is: HomeAlarmKind } => (HOME_ALARM_KINDS as readonly string[]).includes(sensor.is))
    .map((sensor): HomeAlarm => {
      const now = nowOf(sensor);
      const sounds = now !== undefined && valueOf(now.fact) === true;
      const battery = sensor.battery === undefined ? undefined : ledger.now(sensor.battery, "battery");
      return {
        name: nameOf(sensor),
        is: sensor.is,
        // One that sounded and then fell silent may stand in the water: it is an alarm until it says otherwise.
        state: sounds ? "alarm" : now === undefined || now.lost ? "lost" : "fine",
        heard: heardOf(now?.heardAt),
        ...(sounds ? { since: secondsOf(now.sinceAt) } : {}),
        // However long ago it was said: a battery that was nearly empty is why its sensor is not heard.
        ...(battery === undefined ? {} : { battery: Math.round(Math.min(100, Math.max(0, Number(valueOf(battery.fact))))) }),
      };
    });
  const comfortable = comfortOf(home.comfortable);
  const measures = otherKinds.flatMap((reading): HomeShownMeasure[] => {
    // Two devices may call one quantity by two titles: it is called as the first of them has it.
    const measure = named.find(({ is }) => is === reading)?.measure;
    const unit = unitWords(measure?.unit);
    return [{ reading, title: readingTitle("en", quantityOf(reading), measure?.title), ...(unit === undefined ? {} : { unit }) }];
  });
  return {
    ...(measures.length === 0 ? {} : { measures }),
    rooms,
    doors: firstOf(doors, most.doors, ({ open }) => open),
    alarms: firstOf(alarms, most.alarms, ({ state }) => state === "alarm"),
    ...(comfortable === undefined ? {} : { comfortable }),
  };
}
