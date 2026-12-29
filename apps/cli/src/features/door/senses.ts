import {
  ENV_QUANTITIES,
  MANIFEST_COUNTS,
  type DeviceButton,
  type LinkCapability,
  type LinkClientMessage,
  type LinkSlot,
  type SensorKind,
  DeviceStateDataSchema,
} from "@tavi/contracts";
import { z } from "zod";

import { allowance } from "./allowance.js";
import {
  floorSense,
  isElsewhere,
  isOtherLean,
  leanData,
  motionSense,
  nearest,
  targetSense,
  type Happened,
  type Lean,
  type Nearest,
} from "./moves.js";

/**
 * What a board's parts say, as the owner takes it. A board sends what it reads; that somebody came, that a pad was
 * pressed, that the air changed enough to be worth saying is worked out here, so that a board too small for it never
 * has to: of buttons and mute switches, touch pads, radars, the air and the light, a battery, and of rangers, floor
 * sensors and motion sensors (`moves.ts`).
 */

/** How long after a reading was last said it is said again though it did not change: the owner forgets one after half an hour. */
const READING_AGAIN_MS = 600_000;
/** The same of a battery, which is forgotten after ten minutes. */
const BATTERY_AGAIN_MS = 300_000;
/** The same of a reading of a maker's own, which holds for a minute where the manifest does not say how often it comes. */
const DECLARED_AGAIN_MS = 25_000;
/** How many of those a board is heard on, and how many are passed on: so many at once, and one more each so often. */
export const DECLARED_MOST = 2 * MANIFEST_COUNTS.readings;
const DECLARED_EVERY_MS = 200;
/** The same of its sensors that say a state. */
const STATES_MOST = 2 * MANIFEST_COUNTS.events;
/** How soon one the owner did not take is tried again: it may be away, or the board not approved yet. */
const REFUSED_AGAIN_MS = 30_000;
/** The same of a sensor that says that it is so, a leak or a door that opened: that is waited for. */
const URGENT_AGAIN_MS = 5_000;
/** The soonest one thing is said again, however it moves. */
const LEAST_MS = 1_000;
/** How many presses are passed on: so many at once, and one more each so often. A button that bounces is no flood. */
const PRESSES_BURST = 10;
const PRESS_EVERY_MS = 200;
/** The soonest a button asks its question again. */
const ASK_LEAST_MS = 2_000;
/** The oldest a report may be, as the owner takes one. */
const AGE_MAX_MS = 3_600_000;

/** How far a quantity moves before it is said again: by so much, or by such a share of itself, whichever is more. */
const DEAD_BANDS: Readonly<Record<(typeof ENV_QUANTITIES)[number], readonly [plus: number, share: number]>> = {
  temperatureC: [0.2, 0],
  humidityPct: [2, 0],
  illuminanceLux: [1, 0.1],
  co2Ppm: [50, 0],
  airQualityIndex: [10, 0],
  noiseDb: [3, 0],
  pressureHpa: [0.5, 0],
};

/** After so many of its own periods, and this long, without a word of a part, what it was timing is forgotten. */
const SILENT_PERIODS = 3;
const SILENT_LEAST_MS = 1_000;

/** 21.2 less 21 is a hair under the 0.2 it is meant to be. */
const ROUNDING = 1e-9;

/** Which button presses ask, by how long each was held (`DEVICE_BUTTON_GESTURES`). */
const ASKS: Readonly<Record<DeviceButton["on"], (heldMs: number) => boolean>> = {
  hold: (heldMs) => heldMs >= 300,
  tap: (heldMs) => heldMs < 1_000,
};

const GatesSchema = z.looseObject({ state: z.enum(["none", "moving", "still", "both"]) });
const QuantitySchema = z.looseObject({ quantity: z.string(), value: z.number() });
const PadSchema = z.looseObject({ pressed: z.boolean() });

/** One thing to tell the owner, seen `ageMs` ago. */
interface Sensed {
  readonly kind: SensorKind;
  readonly data?: Readonly<Record<string, string | number | boolean>>;
  readonly ageMs: number;
}

/** What was last said under a name, and when; or when the owner did not take it. */
type Told = { readonly value: unknown; readonly atMs: number } | { readonly refused: unknown; readonly refusedMs: number };

export interface BoardSensesOptions {
  readonly slots: readonly LinkSlot[];
  /** Tells the owner; false when it did not take it. */
  readonly tell: (sensed: Sensed) => Promise<boolean>;
  /** The mute switch was moved, on this board. */
  readonly mute: (on: boolean) => void;
  /** What button `id` asks, when the household gave it something to. */
  readonly questionOf: (id: string) => DeviceButton | undefined;
  /** A button went down, whatever it is for: what is being said ends. True when that stopped a timer or a reminder: the press does no more. */
  readonly pressed: () => boolean;
  /** A button to talk went down, and was let go: it asks nothing of its own, and may be held to say something. */
  readonly talk: { readonly down: (id: string) => void; readonly up: (id: string, heldMs: number) => void };
  /** What a press of button `id`, made `ageMs` ago, says yes to, when it is one that may: a card its person could read by then. */
  readonly confirms?: ((id: string, ageMs: number) => (() => void) | undefined) | undefined;
  /** It is to be asked, once what this answers is called: until the owner has answered what becomes of it. */
  readonly ask: (question: DeviceButton) => () => Promise<unknown>;
  /** On a clock that never goes back. */
  readonly nowMs: () => number;
}

type Said<Type extends LinkClientMessage["type"]> = Extract<LinkClientMessage, { readonly type: Type }>;

/** A board's parts, for as long as it is connected. */
export interface BoardSenses {
  /** False for a reading that is not what its kind of part sends. */
  readonly reading: (message: Said<"sensor">, halfTripMs: number) => boolean;
  /** A reading of its manifest's own. False from a board that has no manifest. */
  readonly declared: (message: Said<"reading">, halfTripMs: number) => boolean;
  /** Something its manifest has among its events: how a sensor is that says a state. False from a board that has no manifest. */
  readonly event: (message: Said<"event">, halfTripMs: number) => boolean;
  readonly moved: (message: Said<"input">, halfTripMs: number) => void;
  readonly health: (message: Said<"health">, halfTripMs: number) => void;
  /** The owner begins anew, and has forgotten: all is said again as it is next read. */
  readonly again: () => void;
  /** The owner may take now what it refused, a board that was just approved: what is still to be said is said at once. */
  readonly retry: () => void;
  /**
   * It is gone: of what was still to be said only how a sensor is that says a state, which stands until it is back. That one
   * sounds is said until the owner took it, the board says otherwise (`outdone`), or `stop`.
   */
  readonly close: () => void;
  /** Whether, gone, it has an alarm still to be taken. */
  readonly owes: () => boolean;
  /** The board is back, and said how its sensor `id` is: what was still to be said of that one is over. */
  readonly outdone: (id: string) => void;
  /** Nothing more is said for it: nobody is there to be told. */
  readonly stop: () => void;
}

type Sensor = Extract<LinkCapability, { readonly cap: "sensor" }>;

const FAMILY_KINDS: Readonly<Record<Sensor["family"], readonly SensorKind[]>> = {
  presence: ["presence.entered", "presence.left"],
  range: ["range.distance"],
  floor: ["range.cliff"],
  motion: ["motion.fall", "motion.pickup", "motion.tap", "motion.tilt"],
  air: ["env.reading"],
  light: ["env.reading"],
  touch: ["button.pressed"],
};

/** What the owner is told of a part, in its own words for it. */
export function kindsOf(capability: LinkCapability): readonly SensorKind[] {
  switch (capability.cap) {
    case "input":
      return capability.control === "mute" ? ["mute.on", "mute.off"] : ["button.pressed"];
    case "battery":
      return ["power.battery"];
    case "sensor":
      return FAMILY_KINDS[capability.family];
    case "manifest":
      return ["device.reading", "device.state"];
    default:
      return [];
  }
}

/** The readings a part of each family is read by: one of another kind says nothing. */
const READINGS: Readonly<Record<Sensor["family"], readonly string[]>> = {
  air: ["quantity"],
  light: ["quantity"],
  presence: ["gates", "targets"],
  range: ["range", "zones", "scan"],
  floor: ["floor"],
  motion: ["imu"],
  touch: ["pad"],
};
export const isReadingOf = (family: Sensor["family"], type: string): boolean => READINGS[family].includes(type);

export function boardSenses({
  slots,
  tell,
  mute,
  questionOf,
  pressed: wentDown,
  talk,
  confirms,
  ask,
  nowMs,
}: BoardSensesOptions): BoardSenses {
  const capabilities = slots.map(({ capability }) => capability);
  const battery = capabilities.some(({ cap }) => cap === "battery");
  const describes = capabilities.some(({ cap }) => cap === "manifest");
  /** What was last said under each name. */
  const told = new Map<string, Told>();
  /** Which radars see somebody. */
  const seen = new Map<string, boolean>();
  /** The pads and the buttons that are down. */
  const down = new Map<string, boolean>();

  const age = (ageMs: number, halfTripMs: number): number => Math.min(AGE_MAX_MS, Math.round(ageMs + halfTripMs));
  /** How often `retry` was called: what was asked before the last of them, and refused after it, waits for nothing either. */
  let retries = 0;
  /** Tells the owner, and notes it as the last said under `name`; `answered` is told whether that is done with: it was taken, or another was said since. */
  const tellOnce = (name: string, value: unknown, sensed: Sensed, answered?: (isDone: boolean) => void): void => {
    const mine = { value, atMs: nowMs() };
    const triedAt = retries;
    told.set(name, mine);
    void tell(sensed).then((taken) => {
      if (taken || told.get(name) !== mine) return answered?.(true);
      if (triedAt === retries) told.set(name, { refused: value, refusedMs: nowMs() });
      else told.delete(name);
      answered?.(false);
    });
  };
  /** Says `value` under `name` when it differs from the one last said, or that one was said `againMs` ago. */
  const say = <Value>(
    name: string,
    value: Value,
    sensed: Sensed,
    {
      againMs = Number.POSITIVE_INFINITY,
      differs = (was) => was !== value,
    }: { readonly againMs?: number; readonly differs?: (was: Value) => boolean } = {},
  ): void => {
    const now = nowMs();
    const last = told.get(name);
    if (last !== undefined) {
      if (
        "refusedMs" in last
          ? now - last.refusedMs < REFUSED_AGAIN_MS
          : now - last.atMs < (differs(last.value as Value) ? LEAST_MS : againMs)
      )
        return;
    }
    tellOnce(name, value, sensed);
  };

  interface Owed<Value> {
    readonly value: Value;
    readonly madeMs: number;
  }
  /** What was last said of a thing it names itself, and what is still to be said of it. */
  interface ByName<Value> {
    /** Takes the newest of `id`, made `ageMs` ago: said as soon as it may be. */
    readonly take: (id: string, value: Value, ageMs: number) => void;
    /** Says at once what may be said by now. */
    readonly retry: () => void;
    readonly close: () => void;
    readonly owes: () => boolean;
    readonly outdone: (id: string) => void;
    readonly stop: () => void;
  }
  /**
   * What the board says under names of its own. The newest of each name is owed until it was said, the longest waiting
   * first. One may be sent only when it changes, so that the last of them is never dropped for having come soon after another.
   */
  const byName = <Value extends number | boolean>({
    under,
    most,
    sensedAs,
    isUrgent,
    lastWord,
  }: {
    readonly under: string;
    /** So many names are heard. */
    readonly most: number;
    readonly sensedAs: (id: string, value: Value) => Omit<Sensed, "ageMs">;
    /** One that waits for nothing: it is said at once, and soon again where the owner did not take it. */
    readonly isUrgent: (value: Value) => boolean;
    /** What was still to be said as the board goes away is said then, and what is urgent until it was taken: it stands until the board is back. */
    readonly lastWord: boolean;
  }): ByName<Value> => {
    const named = new Set<string>();
    const mayDeclare = allowance(most, DECLARED_EVERY_MS, nowMs);
    const owed = new Map<string, Owed<Value>>();
    let saysOwed: ReturnType<typeof setTimeout> | undefined;
    /** Its board is gone, and then nothing more is said for it. */
    let gone = false;
    let over = false;
    /** The urgent ones that the owner has yet to answer. */
    const asked = new Map<string, Owed<Value>>();
    /** When one may be said that comes after `last`. */
    const dueOf = (last: Told | undefined, value: Value, now: number): number => {
      if (last === undefined) return now;
      if ("refusedMs" in last) {
        if (!isUrgent(value)) return last.refusedMs + REFUSED_AGAIN_MS;
        return last.refused === value ? last.refusedMs + URGENT_AGAIN_MS : now;
      }
      if (last.value === value) return last.atMs + DECLARED_AGAIN_MS;
      // All that it names together stay within what is passed on, so that none of them waits for good.
      return isUrgent(value) ? now : last.atMs + Math.max(LEAST_MS, named.size * DECLARED_EVERY_MS);
    };
    const sensed = (id: string, { value, madeMs }: Owed<Value>, now: number): Sensed => ({
      ...sensedAs(id, value),
      ageMs: Math.min(AGE_MAX_MS, Math.round(Math.max(0, now - madeMs))),
    });
    const sayOne = (id: string, one: Owed<Value>, now: number): void => {
      if (isUrgent(one.value)) asked.set(id, one);
      tellOnce(`${under}:${id}`, one.value, sensed(id, one, now), (isDone) => {
        const isOutdone = isUrgent(one.value) && asked.get(id) !== one;
        if (!isOutdone) asked.delete(id);
        if (isDone || isOutdone || (gone && !isUrgent(one.value))) return;
        if (!owed.has(id)) owed.set(id, one);
        sayOwed();
      });
    };
    /** Says each that may be said by now, and looks again when the next may. */
    const sayOwed = (): void => {
      clearTimeout(saysOwed);
      if (over) return;
      const now = nowMs();
      let nextMs = Number.POSITIVE_INFINITY;
      for (const [id, one] of owed) {
        const { value, madeMs } = one;
        const last = told.get(`${under}:${id}`);
        const dueMs = dueOf(last, value, now);
        const isSame = last !== undefined && "value" in last && last.value === value;
        // What was said already is said again when it is next read. What nobody took for so long is news no more, but for an alarm.
        if ((isSame && now < dueMs) || (!isUrgent(value) && now - madeMs > AGE_MAX_MS)) {
          owed.delete(id);
        } else if (now < dueMs) {
          nextMs = Math.min(nextMs, dueMs);
        } else if (mayDeclare()) {
          owed.delete(id);
          sayOne(id, one, now);
        } else {
          nextMs = Math.min(nextMs, now + DECLARED_EVERY_MS);
        }
      }
      if (nextMs !== Number.POSITIVE_INFINITY) saysOwed = setTimeout(sayOwed, Math.max(1, nextMs - now)).unref();
    };
    const stop = (): void => {
      over = true;
      clearTimeout(saysOwed);
      owed.clear();
      asked.clear();
    };
    return {
      take: (id, value, ageMs) => {
        if (!named.has(id) && named.size >= most) return;
        named.add(id);
        owed.set(id, { value, madeMs: nowMs() - ageMs });
        sayOwed();
      },
      retry: sayOwed,
      close: () => {
        gone = true;
        if (!lastWord) return stop();
        const now = nowMs();
        for (const [id, one] of owed) {
          if (isUrgent(one.value)) continue;
          owed.delete(id);
          const last = told.get(`${under}:${id}`);
          const isNews = last === undefined || ("value" in last && last.value !== one.value);
          if (isNews && now - one.madeMs <= AGE_MAX_MS) sayOne(id, one, now);
        }
        sayOwed();
      },
      owes: () => !over && (asked.size > 0 || [...owed.values()].some(({ value }) => isUrgent(value))),
      outdone: (id) => {
        owed.delete(id);
        asked.delete(id);
      },
      stop,
    };
  };
  const readings = byName<number>({
    under: "declared",
    most: DECLARED_MOST,
    sensedAs: (reading, value) => ({ kind: "device.reading", data: { reading, value } }),
    isUrgent: () => false,
    lastWord: false,
  });
  // Apart from the readings, however many of those there are: a leak waits for none of them.
  const states = byName<boolean>({
    under: "state",
    most: STATES_MOST,
    sensedAs: (state, on) => ({ kind: "device.state", data: { state, on } }),
    isUrgent: (on) => on,
    lastWord: true,
  });
  /** How each of its sensors that say a state was last read: an owner that begins anew is told, long before the board says it again. */
  const lastStates = new Map<string, { readonly on: boolean; readonly madeMs: number }>();
  const sayState = (id: string, on: boolean, ageMs: number): void => {
    if (lastStates.has(id) || lastStates.size < STATES_MOST) lastStates.set(id, { on, madeMs: nowMs() - ageMs });
    states.take(id, on, ageMs);
  };

  const mayPress = allowance(PRESSES_BURST, PRESS_EVERY_MS, nowMs);
  /** Says that a button or a pad was pressed; false when the owner does not take it from this board. */
  const press = async (button: string, ageMs: number): Promise<boolean> => {
    if (!mayPress()) return false;
    return await tell({ kind: "button.pressed", data: { button }, ageMs });
  };
  /** When each button last asked; until the owner has answered, it asks nothing more. */
  const asked = new Map<string, number>();
  const askOnce = async (id: string, question: DeviceButton, ageMs: number): Promise<void> => {
    if (nowMs() < (asked.get(id) ?? Number.NEGATIVE_INFINITY)) return;
    asked.set(id, Number.POSITIVE_INFINITY);
    // A question is asked by a press the owner takes: one from a board approved to have that button.
    const asks = ask(question);
    if (await press(id, ageMs)) await asks();
    asked.set(id, nowMs() + ASK_LEAST_MS);
  };

  const quantity = ({ reading }: Said<"sensor">, part: string, ageMs: number): boolean => {
    const read = QuantitySchema.safeParse(reading);
    if (!read.success) return false;
    const { value } = read.data;
    const known = ENV_QUANTITIES.find((one) => one === read.data.quantity);
    if (known === undefined) return true;
    const [plus, share] = DEAD_BANDS[known];
    say(
      `${part}:${known}`,
      value,
      { kind: "env.reading", data: { quantity: known, value }, ageMs },
      {
        againMs: READING_AGAIN_MS,
        differs: (was) => Math.abs(value - was) >= Math.max(plus, Math.abs(was) * share) - ROUNDING,
      },
    );
    return true;
  };
  const presence = (part: string, sees: boolean, ageMs: number): boolean => {
    seen.set(part, sees);
    // The board is one source to the owner: somebody is there while any of its radars says so.
    const kind = [...seen.values()].includes(true) ? "presence.entered" : "presence.left";
    say("presence", kind, { kind, ageMs }, { againMs: READING_AGAIN_MS });
    return true;
  };
  const pad = ({ reading }: Said<"sensor">, part: string, ageMs: number): boolean => {
    const read = PadSchema.safeParse(reading);
    if (!read.success) return false;
    // One that is down as its board connects was pressed before.
    if (read.data.pressed && down.get(part) === false) void press(part, ageMs);
    down.set(part, read.data.pressed);
    return true;
  };
  const gates = ({ reading }: Said<"sensor">, part: string, ageMs: number): boolean => {
    const read = GatesSchema.safeParse(reading);
    return read.success && presence(part, read.data.state !== "none", ageMs);
  };

  /** What a part that is read over time makes of its next reading. */
  type Follows = (reading: Said<"sensor">["reading"], ageMs: number, atMs: number, resumed: boolean) => boolean;
  /** The parts that are read over time, each with when it was last read. */
  const followed = new Map<string, { readonly follows: Follows; atMs: number }>();
  const mayHappen = allowance(PRESSES_BURST, PRESS_EVERY_MS, nowMs);
  const happens = ({ kind, data }: Happened, ageMs: number): void => {
    if (mayHappen()) void tell({ kind, ...(data === undefined ? {} : { data }), ageMs });
  };
  const followsOf = (part: string, { family, bearingDeg }: Sensor): Follows | undefined => {
    switch (family) {
      case "presence": {
        const sees = targetSense();
        return (reading, ageMs, atMs, resumed) => {
          const there = sees(reading, atMs, resumed);
          return there !== "malformed" && presence(part, there, ageMs);
        };
      }
      case "floor": {
        const isEdge = floorSense();
        return (reading, ageMs, atMs, resumed) => {
          const edge = isEdge(reading, atMs, resumed);
          if (edge === "malformed") return false;
          const data = { edge, ...(bearingDeg === undefined ? {} : { bearingDeg }) };
          // A floor that is there is no news until there was none.
          if (edge || told.has(`${part}:edge`))
            say(`${part}:edge`, edge, { kind: "range.cliff", data, ageMs }, { againMs: READING_AGAIN_MS });
          return true;
        };
      }
      case "motion": {
        let senses = motionSense();
        return (reading, ageMs, atMs, resumed) => {
          if (resumed) senses = motionSense();
          const read = senses(reading, atMs);
          if (read === "malformed") return false;
          const { happened, lean } = read;
          if (happened !== undefined) happens(happened, ageMs);
          if (lean !== undefined)
            say<Lean>(
              `${part}:lean`,
              lean,
              { kind: "motion.tilt", data: leanData(lean), ageMs },
              { againMs: READING_AGAIN_MS, differs: (was) => isOtherLean(was, lean) },
            );
          return true;
        };
      }
      default:
        return undefined;
    }
  };
  /** Reads one of a part that is read over time, whose readings are taken in the order they were made. */
  const follow = (part: string, capability: Sensor, reading: Said<"sensor">["reading"], ageMs: number): boolean => {
    const madeMs = nowMs() - ageMs;
    let one = followed.get(part);
    const resumed = one !== undefined && madeMs - one.atMs > Math.max(SILENT_LEAST_MS, (SILENT_PERIODS * 1_000) / capability.rateHz);
    if (one === undefined) {
      const follows = followsOf(part, capability);
      if (follows === undefined) return true;
      one = { follows, atMs: madeMs };
      followed.set(part, one);
    }
    one.atMs = Math.max(one.atMs, madeMs);
    return one.follows(reading, ageMs, one.atMs, resumed);
  };
  const ranged = (part: string, capability: Sensor, reading: Said<"sensor">["reading"], ageMs: number): boolean => {
    const found = nearest(capability, reading);
    if (found === "malformed") return false;
    if (found === undefined) return true;
    const { mm, deg: bearingDeg, sensor } = found;
    const data = {
      ...(mm === null ? { noReturn: true } : { distanceMm: mm }),
      bearingDeg,
      ...(sensor === undefined ? {} : { sensor }),
    };
    say<Nearest>(
      `${part}:range`,
      found,
      { kind: "range.distance", data, ageMs },
      { againMs: READING_AGAIN_MS, differs: (was) => isElsewhere(was, found) },
    );
    return true;
  };

  return {
    reading: (message, halfTripMs) => {
      const { part, reading } = message;
      const capability = capabilities.find((one) => one.cap === "sensor" && one.id === part);
      if (capability?.cap !== "sensor") return true;
      const ageMs = age(message.ageMs, halfTripMs);
      const { family } = capability;
      if (!isReadingOf(family, reading.type)) return true;
      if (reading.type === "quantity") return quantity(message, part, ageMs);
      if (reading.type === "gates") return gates(message, part, ageMs);
      if (reading.type === "pad") return pad(message, part, ageMs);
      return family === "range" ? ranged(part, capability, reading, ageMs) : follow(part, capability, reading, ageMs);
    },
    declared: ({ id, value, ageMs }, halfTripMs) => {
      if (!describes) return false;
      readings.take(id, value, age(ageMs, halfTripMs));
      return true;
    },
    event: ({ id, data, ageMs }, halfTripMs) => {
      if (!describes) return false;
      // Of the other events a manifest may have, none is taken yet: one is passed over.
      const state = DeviceStateDataSchema.safeParse(data);
      if (!state.success) return true;
      // That all was well so long ago says nothing of now, unless it is the end of an alarm that was said here. An alarm is one however old.
      const isOf = state.data.on || ageMs + halfTripMs <= AGE_MAX_MS || lastStates.get(id)?.on === true;
      if (isOf) sayState(id, state.data.on, age(ageMs, halfTripMs));
      return true;
    },
    moved: (message, halfTripMs) => {
      const { id } = message;
      const capability = capabilities.find((one) => one.cap === "input" && one.id === id);
      if (capability?.cap !== "input") return;
      if (capability.control === "mute") {
        if (message.event === "on" || message.event === "off") mute(message.event === "on");
        return;
      }
      const question = questionOf(id);
      if (message.event === "press") {
        const ageMs = age(message.ageMs, halfTripMs);
        const confirm = confirms?.(id, ageMs);
        if (confirm !== undefined) {
          // As a question is asked: by a press the owner takes, from a board approved to have that button.
          void press(id, ageMs).then((taken) => {
            if (taken) confirm();
          });
          return;
        }
        // One that stops what rang does no more.
        if (wentDown()) return void down.set(id, false);
        down.set(id, true);
        if (question !== undefined) return;
        void press(id, ageMs);
        if (capability.control === "talk") talk.down(id);
      } else if (message.event === "release") {
        const pressed = down.get(id) === true;
        down.set(id, false);
        if (pressed && capability.control === "talk") talk.up(id, message.heldMs);
        if (pressed && question !== undefined && ASKS[question.on](message.heldMs))
          void askOnce(id, question, age(message.ageMs, halfTripMs));
      }
    },
    health: ({ batteryPct: pct, charging, batteryMv }, halfTripMs) => {
      if (!battery || pct === undefined) return;
      const data = {
        pct,
        ...(charging === undefined ? {} : { charging }),
        ...(batteryMv === undefined ? {} : { voltageMv: batteryMv }),
      };
      say(
        "battery",
        `${String(pct)} ${String(charging)}`,
        { kind: "power.battery", data, ageMs: age(0, halfTripMs) },
        { againMs: BATTERY_AGAIN_MS },
      );
    },
    again: () => {
      told.clear();
      for (const [id, { on, madeMs }] of lastStates) states.take(id, on, Math.max(0, nowMs() - madeMs));
    },
    retry: () => {
      retries += 1;
      for (const [name, last] of told) if ("refusedMs" in last) told.delete(name);
      readings.retry();
      states.retry();
    },
    close: () => {
      readings.close();
      states.close();
    },
    owes: states.owes,
    outdone: states.outdone,
    stop: states.stop,
  };
}
