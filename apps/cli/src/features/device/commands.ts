import type { Locale } from "@tavi/contracts/i18n";

import { commandText, readCommandClass, type CommandWeights } from "./command-model.js";
import { FAST_INTENT_TIMER_MAX_SECONDS, NUMBER_WORDS, type FastIntent } from "./intents.js";

/**
 * The command model: what a fast intent's patterns miss but a person still plainly asked of the device — "could you
 * stop now", "look to your left", "turn right 45 degrees", "volume to six", "pause the sensors" — read with no model
 * call. A small classifier (`command-model.ts`, one weight file a language) says which command an utterance means,
 * or abstains; the command's numbers and directions (its slots) are then read here, deterministically. An utterance
 * whose slots do not read cleanly is no command: like an abstention, it goes to the model unchanged. A wrong command
 * is worse than a slow answer.
 */
export type DeviceCommand =
  /** One of the fast intents, said another way. */
  | { readonly kind: "intent"; readonly intent: FastIntent }
  /** `toward: "me"`: toward the last voice. */
  | { readonly kind: "look"; readonly panDeg: number; readonly tiltDeg: number; readonly toward?: "me" }
  | { readonly kind: "turn"; readonly degrees: number }
  | { readonly kind: "move"; readonly distanceCm: number }
  /** 0 (silent) to 10 (loudest). */
  | { readonly kind: "volume.set"; readonly level: number }
  | { readonly kind: "mute" }
  | { readonly kind: "unmute" }
  | { readonly kind: "sensors.pause" }
  | { readonly kind: "sensors.resume" }
  /** "What do you see": a turn in Home, which is offered `camera.look`. */
  | { readonly kind: "camera.look" }
  /** "Is anyone there?": answered from the world state's presence, or by Home when it does not know. */
  | { readonly kind: "world.presence" }
  /** "Is the door open?": answered from the doors and windows that report, or by Home when none does. */
  | { readonly kind: "world.door" };

/** What a command may read of the world: where the last voice came from, for "look at me". */
export interface CommandContext {
  readonly azimuthDeg?: number;
}

/** How far a look goes with no number said: a glance, not a full turn of the head. */
const LOOK_PAN_DEG = 30;
const LOOK_TILT_DEG = 20;
/** How far a turn goes with no number said. */
const TURN_DEG = 90;

interface CommandWords {
  readonly left: readonly string[];
  readonly right: readonly string[];
  readonly up: readonly string[];
  readonly down: readonly string[];
  readonly ahead: readonly string[];
  /** "at me", "over here": toward the last voice. */
  readonly me: readonly string[];
  readonly around: readonly string[];
  readonly forward: readonly string[];
  readonly back: readonly string[];
  readonly degrees: readonly string[];
  /** Length units, in centimetres each. */
  readonly lengths: Readonly<Record<string, number>>;
  /** Time units, in seconds each. */
  readonly times: Readonly<Record<string, number>>;
  /** Volume words, as levels. */
  readonly levels: Readonly<Record<string, number>>;
  /** "Half" before a unit: "half a meter", "half an hour". */
  readonly half: readonly string[];
}

const WORDS: Readonly<Record<Locale, CommandWords>> = {
  en: {
    left: ["left"],
    right: ["right"],
    up: ["up"],
    down: ["down"],
    ahead: ["ahead", "straight", "forward", "front"],
    me: ["me", "here"],
    around: ["around", "u"],
    forward: ["forward", "forwards", "ahead"],
    back: ["back", "backward", "backwards"],
    degrees: ["degrees", "degree"],
    lengths: { cm: 1, centimeter: 1, centimeters: 1, centimetre: 1, centimetres: 1, meter: 100, meters: 100, metre: 100, metres: 100 },
    times: { second: 1, seconds: 1, sec: 1, secs: 1, minute: 60, minutes: 60, min: 60, mins: 60, hour: 3600, hours: 3600 },
    levels: { max: 10, maximum: 10, full: 10, minimum: 1, min: 1, half: 5 },
    half: ["half"],
  },
  bg: {
    left: ["наляво", "вляво", "ляво"],
    right: ["надясно", "вдясно", "дясно"],
    up: ["нагоре", "горе"],
    down: ["надолу", "долу"],
    ahead: ["напред", "направо", "право"],
    me: ["мен", "насам", "ме"],
    around: ["кръгом"],
    forward: ["напред"],
    back: ["назад", "отдръпни"],
    degrees: ["градуса", "градус"],
    lengths: { см: 1, сантиметра: 1, сантиметър: 1, метър: 100, метра: 100 },
    times: { секунда: 1, секунди: 1, минута: 60, минути: 60, час: 3600, часа: 3600 },
    levels: { максимум: 10, минимум: 1, наполовина: 5 },
    half: ["половин"],
  },
};

/** Which of `sets` the words name: one alone, else undefined (none, or two that disagree). */
function oneOf<Name extends string>(words: readonly string[], sets: Readonly<Record<Name, readonly string[]>>): Name | undefined {
  const named = (Object.keys(sets) as Name[]).filter((name) => words.some((word) => sets[name].includes(word)));
  return named.length === 1 ? named[0] : undefined;
}

/**
 * The amount said right before a unit in `units`, times the unit: "45 degrees", "fifty centimetres", "half a meter",
 * "един метър". Undefined when there is none or more than one, so a sentence with two numbers is never guessed at.
 */
function measured(words: readonly string[], units: Readonly<Record<string, number>>, locale: Locale): number | undefined {
  const numbers = NUMBER_WORDS[locale];
  const found: number[] = [];
  words.forEach((word, index) => {
    const unit = units[word];
    if (unit === undefined) return;
    // "half a meter", "half an hour", "половин метър".
    if (WORDS[locale].half.includes(words[index - 2] ?? "") || WORDS[locale].half.includes(words[index - 1] ?? "")) {
      found.push(unit / 2);
      return;
    }
    // The longest number said right before the unit: "двайсет и пет", "forty five", "45", "a".
    const spoken = [3, 2, 1].map((size) => words.slice(Math.max(0, index - size), index).join(" "));
    const digits = /^\d{1,4}$/u.test(words[index - 1] ?? "") ? Number(words[index - 1]) : undefined;
    const amount = digits ?? spoken.map((said) => numbers[said]).find((value) => value !== undefined);
    if (amount !== undefined) found.push(amount * unit);
  });
  return found.length === 1 ? found[0] : undefined;
}

/** A volume level said as a digit, a number word up to ten, or a word such as "max". */
function levelOf(words: readonly string[], locale: Locale): number | undefined {
  const levels = words.flatMap((word) => {
    const level = /^\d{1,2}$/u.test(word) ? Number(word) : (NUMBER_WORDS[locale][word] ?? WORDS[locale].levels[word]);
    return level === undefined || ["a", "an"].includes(word) ? [] : [level];
  });
  const level = levels.length === 1 ? levels[0] : undefined;
  return level !== undefined && level >= 0 && level <= 10 ? level : undefined;
}

/** `class`'s command, its slots read from `words`; undefined when they do not read cleanly. */
function commandOf(cls: string, words: readonly string[], locale: Locale, context: CommandContext): DeviceCommand | undefined {
  const named = WORDS[locale];
  const intent = (value: FastIntent): DeviceCommand => ({ kind: "intent", intent: value });
  switch (cls) {
    case "stop":
    case "time":
    case "date":
    case "repeat":
      return intent({ kind: cls });
    case "timer.cancel":
      return intent({ kind: "timer.cancel" });
    case "volume.up":
      return intent({ kind: "volume", step: 1 });
    case "volume.down":
      return intent({ kind: "volume", step: -1 });
    case "timer.set": {
      const seconds = measured(words, named.times, locale);
      // Whole seconds, as the effect is (`DeviceEffectSchema`): "half a second" sets no timer.
      return seconds !== undefined && Number.isInteger(seconds) && seconds > 0 && seconds <= FAST_INTENT_TIMER_MAX_SECONDS
        ? intent({ kind: "timer.set", seconds })
        : undefined;
    }
    case "volume.set": {
      const level = levelOf(words, locale);
      return level === undefined ? undefined : { kind: "volume.set", level };
    }
    case "look": {
      const direction = oneOf(words, {
        left: named.left,
        right: named.right,
        up: named.up,
        down: named.down,
        ahead: named.ahead,
        me: named.me,
      });
      const degrees = measured(words, Object.fromEntries(named.degrees.map((word) => [word, 1])), locale);
      if (direction === undefined || (degrees !== undefined && (degrees <= 0 || degrees > 180))) return undefined;
      if (direction === "me") {
        // Toward the last voice, when a fresh direction says where it was.
        if (context.azimuthDeg === undefined || degrees !== undefined) return undefined;
        return { kind: "look", panDeg: Math.round(context.azimuthDeg), tiltDeg: 0, toward: "me" };
      }
      if (direction === "ahead") return degrees === undefined ? { kind: "look", panDeg: 0, tiltDeg: 0 } : undefined;
      const pan = degrees ?? LOOK_PAN_DEG;
      const tilt = Math.min(degrees ?? LOOK_TILT_DEG, 90);
      const looks = { left: [-pan, 0], right: [pan, 0], up: [0, tilt], down: [0, -tilt] } as const;
      const [panDeg, tiltDeg] = looks[direction];
      return { kind: "look", panDeg, tiltDeg };
    }
    case "turn": {
      const side = oneOf(words, { left: named.left, right: named.right });
      const around = words.some((word) => named.around.includes(word));
      const degrees = measured(words, Object.fromEntries(named.degrees.map((word) => [word, 1])), locale);
      if (degrees !== undefined && (degrees <= 0 || degrees > 360)) return undefined;
      if (around || (side === undefined && locale === "bg" && words.includes("обърни"))) {
        return side === undefined && degrees === undefined ? { kind: "turn", degrees: 180 } : undefined;
      }
      if (side === undefined) return undefined;
      const turn = degrees ?? TURN_DEG;
      return { kind: "turn", degrees: side === "left" ? -turn : turn };
    }
    case "move": {
      const way = oneOf(words, { forward: named.forward, back: named.back });
      const distance = measured(words, named.lengths, locale);
      if (way === undefined || distance === undefined || distance <= 0 || distance > 1000) return undefined;
      return { kind: "move", distanceCm: way === "back" ? -distance : distance };
    }
    case "mute":
    case "unmute":
    case "sensors.pause":
    case "sensors.resume":
    case "camera.look":
    case "world.presence":
    case "world.door":
      return { kind: cls };
    default:
      return undefined;
  }
}

/** Each language's weights, read the first time a command is asked for in it. */
const loaded = new Map<Locale, Promise<CommandWeights>>();
async function weightsOf(locale: Locale): Promise<CommandWeights> {
  let known = loaded.get(locale);
  if (known === undefined) {
    known = (
      locale === "bg"
        ? import("./command-weights/bg.json", { with: { type: "json" } })
        : import("./command-weights/en.json", { with: { type: "json" } })
    ).then((module) => module.default as CommandWeights);
    loaded.set(locale, known);
  }
  return await known;
}

/** The longest utterance read as a command: a command is a few words. */
export const MAX_COMMAND_CHARS = 120;

/**
 * A number written with a separator between its digits ("0.5", "1,5", "1:30"): `commandText` makes the separator a
 * space, so its parts would read as two numbers.
 */
const SEPARATED_DIGITS = /\d[.,:]\d/u;

/** Which of the home's classes (`home.…`) `cut` is, which is `text` with the home's names cut out; undefined for any other, and where the model abstains. */
export async function homeClassOf(text: string, cut: string, locale: Locale): Promise<string | undefined> {
  if (SEPARATED_DIGITS.test(text) || cut === "") return undefined;
  const cls = readCommandClass(await weightsOf(locale), cut)?.cls;
  return cls?.startsWith("home.") === true ? cls : undefined;
}

/**
 * `text`'s command in `locale`, or undefined: the model abstained, its slots did not read cleanly, or it has a number
 * written with a separator, which goes to the model rather than be read wrong.
 */
export async function matchDeviceCommand(text: string, locale: Locale, context: CommandContext = {}): Promise<DeviceCommand | undefined> {
  if (text.length > MAX_COMMAND_CHARS || SEPARATED_DIGITS.test(text)) return undefined;
  const normal = commandText(text);
  if (normal === "") return undefined;
  const read = readCommandClass(await weightsOf(locale), normal);
  return read === undefined ? undefined : commandOf(read.cls, normal.split(" "), locale, context);
}
