import {
  ENV_QUANTITIES,
  MANIFEST_COUNTS,
  type DeviceButton,
  type LinkCapability,
  type LinkClientMessage,
  type LinkSlot,
  type SensorKind,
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
/** How soon one the owner did not take is tried again: it may be away, or the board not approved yet. */
const REFUSED_AGAIN_MS = 30_000;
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
  readonly moved: (message: Said<"input">, halfTripMs: number) => void;
  readonly health: (message: Said<"health">, halfTripMs: number) => void;
  /** The owner begins anew, and has forgotten: all is said again as it is next read. */
  readonly again: () => void;
  /** It is gone: what was still to be said is not. */
  readonly close: () => void;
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
      return ["device.reading"];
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
  /** What was last said under each name, and when; or until when nothing more is, since it was not taken. */
  const told = new Map<string, { readonly value: unknown; readonly atMs: number } | { readonly notBeforeMs: number }>();
  /** Which radars see somebody. */
  const seen = new Map<string, boolean>();
  /** The pads and the buttons that are down. */
  const down = new Map<string, boolean>();

  const age = (ageMs: number, halfTripMs: number): number => Math.min(AGE_MAX_MS, Math.round(ageMs + halfTripMs));
  /** Tells the owner, and notes it as the last said under `name`; `refused` is called when that one was not taken. */
  const tellOnce = (name: string, value: unknown, sensed: Sensed, refused?: () => void): void => {
    const mine = { value, atMs: nowMs() };
    told.set(name, mine);
    void tell(sensed).then((taken) => {
      if (taken || told.get(name) !== mine) return;
      told.set(name, { notBeforeMs: nowMs() + REFUSED_AGAIN_MS });
      refused?.();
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
      if ("notBeforeMs" in last ? now < last.notBeforeMs : now - last.atMs < (differs(last.value as Value) ? LEAST_MS : againMs)) return;
    }
    tellOnce(name, value, sensed);
  };

  /** The ids it gave readings under, for as long as it is connected. */
  const named = new Set<string>();
  const mayDeclare = allowance(DECLARED_MOST, DECLARED_EVERY_MS, nowMs);
  /**
   * The newest of each id that is still to be said, the longest waiting first, and when it was made. One may be sent only
   * when it changes, so that the last of them is never dropped for having come soon after another.
   */
  const owed = new Map<string, { readonly value: number; readonly madeMs: number }>();
  let saysOwed: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  /** Says each that may be said by now, and looks again when the next may. */
  const sayOwed = (): void => {
    clearTimeout(saysOwed);
    if (closed) return;
    const now = nowMs();
    // All that it names together stay within what is passed on, so that none of them waits for good.
    const leastMs = Math.max(LEAST_MS, named.size * DECLARED_EVERY_MS);
    let nextMs = Number.POSITIVE_INFINITY;
    for (const [id, one] of owed) {
      const { value, madeMs } = one;
      const last = told.get(`declared:${id}`);
      const isSame = last !== undefined && !("notBeforeMs" in last) && last.value === value;
      const dueMs =
        last === undefined ? now : "notBeforeMs" in last ? last.notBeforeMs : last.atMs + (isSame ? DECLARED_AGAIN_MS : leastMs);
      // What was said already is said again when it is next read, and what nobody took for so long is news no more.
      if ((isSame && now < dueMs) || now - madeMs > AGE_MAX_MS) {
        owed.delete(id);
      } else if (now < dueMs) {
        nextMs = Math.min(nextMs, dueMs);
      } else if (mayDeclare()) {
        owed.delete(id);
        tellOnce(
          `declared:${id}`,
          value,
          { kind: "device.reading", data: { reading: id, value }, ageMs: Math.round(Math.max(0, now - madeMs)) },
          () => {
            if (!owed.has(id)) owed.set(id, one);
            sayOwed();
          },
        );
      } else {
        nextMs = Math.min(nextMs, now + DECLARED_EVERY_MS);
      }
    }
    if (nextMs !== Number.POSITIVE_INFINITY) saysOwed = setTimeout(sayOwed, Math.max(1, nextMs - now)).unref();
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
      if (!named.has(id) && named.size >= DECLARED_MOST) return true;
      named.add(id);
      owed.set(id, { value, madeMs: nowMs() - age(ageMs, halfTripMs) });
      sayOwed();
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
    again: () => told.clear(),
    close: () => {
      closed = true;
      clearTimeout(saysOwed);
    },
  };
}
