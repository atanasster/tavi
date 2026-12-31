import { z } from "zod";

import type { HomeMeasure, HomeSensorFact, HomeSensorKind } from "./home-sensors.js";
import type { Locale } from "./i18n.js";

/**
 * What others made and a home has: lights, plugs, switches and meters. What one can do is said in the words of the
 * standard such things share (its clusters and attributes, by number), whoever made it, and kept in the standard's own
 * numbers. It becomes the words and units people use once, here (`plainOf`), where a person or a model is told.
 */

export const THING_KINDS = ["light", "plug", "switch", "meter", "sensor"] as const;
export type ThingKind = (typeof THING_KINDS)[number];

/** What people call each kind, by language: said of a room, such a word would be taken for the things in it. */
export const KIND_WORDS: Readonly<Record<Locale, Readonly<Record<ThingKind, readonly string[]>>>> = {
  en: {
    light: ["light", "lights", "lamp", "lamps", "lighting"],
    plug: ["plug", "plugs", "outlet", "outlets", "socket", "sockets"],
    switch: ["switch", "switches"],
    meter: ["meter", "meters"],
    sensor: ["sensor", "sensors"],
  },
  bg: {
    light: ["лампа", "лампата", "лампи", "лампите", "светлина", "светлината", "светлини", "светлините", "осветление", "осветлението"],
    plug: ["контакт", "контакта", "контактът", "контакти", "контактите"],
    switch: ["ключ", "ключа", "ключът", "ключове", "ключовете"],
    meter: ["електромер", "електромера", "електромерът", "електромери"],
    sensor: ["сензор", "сензора", "сензорът", "сензори", "сензорите"],
  },
};
export const isKindWord = (said: string): boolean =>
  Object.values(KIND_WORDS).some((kinds) => Object.values(kinds).some((words) => words.includes(said.trim().toLowerCase())));

/**
 * What a person says is plugged into a plug, which decides how careful Tavi is with it (`careOf`). `alwaysOn`: a fridge,
 * a freezer, a router, which are never to go off unasked.
 */
export const PLUG_HOLDS = ["lamp", "screen", "charger", "alwaysOn", "heater", "pump", "other"] as const;
export type PlugHolds = (typeof PLUG_HOLDS)[number];

/** Where the standard has each trait: a cluster and an attribute of it, by their numbers in matter.js's model. */
export const THING_TRAITS = {
  onOff: { cluster: 6, attribute: 0, isSet: true },
  level: { cluster: 8, attribute: 0, isSet: true },
  colorTemp: { cluster: 768, attribute: 7, isSet: true },
  /** Its hue; the saturation is the attribute after it. */
  color: { cluster: 768, attribute: 0, isSet: true },
  power: { cluster: 144, attribute: 8, isSet: false },
  energy: { cluster: 145, attribute: 1, isSet: false },
  voltage: { cluster: 144, attribute: 4, isSet: false },
  current: { cluster: 144, attribute: 5, isSet: false },
  /** A button that starts something else: which way it is pressed now, and 0 for not. A press itself is told as it comes (`pressed`). */
  press: { cluster: 59, attribute: 1, isSet: false },
} as const satisfies Record<string, { readonly cluster: number; readonly attribute: number; readonly isSet: boolean }>;
export type ThingTrait = keyof typeof THING_TRAITS;
export const THING_TRAIT_NAMES = Object.keys(THING_TRAITS) as readonly ThingTrait[];
export const isThingTrait = (name: string): name is ThingTrait => Object.hasOwn(THING_TRAITS, name);
/** What a meter says: how much is drawn now, and a counter of all that was ever drawn. */
export const METER_TRAITS = ["power", "energy"] as const satisfies readonly ThingTrait[];
export type MeterTrait = (typeof METER_TRAITS)[number];
export const isMeterTrait = (name: string): name is MeterTrait => (METER_TRAITS as readonly string[]).includes(name);

/** Those that can be set. */
export const SET_TRAITS = ["onOff", "level", "colorTemp", "color"] as const satisfies readonly ThingTrait[];
export type SetTrait = (typeof SET_TRAITS)[number];

const BYTE_MAX = 254;
/** The electrical ones are whole thousandths, and further than any home's meter goes. */
const milli = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
/** A value as the standard has it: a level of 1 to 254, mireds, hue and saturation of 0 to 254, mW, mWh, mV and mA. */
/**
 * The air's pressure in hectopascals, from below any sea to above any house; undefined of a pressure that is something else's.
 * What measures it says only that it is one: it may as well be in a pipe, a pump or a cuff.
 */
export const airPressure = (hectopascals: number): number | undefined =>
  hectopascals >= 300 && hectopascals <= 1_100 ? hectopascals : undefined;

export const THING_VALUES = {
  onOff: z.boolean(),
  level: z.number().int().min(1).max(BYTE_MAX),
  colorTemp: z.number().int().min(1).max(65_279),
  color: z.strictObject({ hue: z.number().int().min(0).max(BYTE_MAX), saturation: z.number().int().min(0).max(BYTE_MAX) }),
  power: milli,
  energy: milli.min(0),
  voltage: milli,
  current: milli,
  press: z.number().int().min(0).max(255),
} as const satisfies Record<ThingTrait, z.ZodType>;
export type ThingValue<Trait extends ThingTrait = ThingTrait> = z.infer<(typeof THING_VALUES)[Trait]>;

/** The same as people say it: percent, kelvin, degrees of hue with percent of saturation, W, kWh, V and A. */
export const PLAIN_VALUES = {
  onOff: z.boolean(),
  level: z.number().min(1).max(100),
  colorTemp: z.number().min(1_000).max(20_000),
  color: z.strictObject({ hue: z.number().min(0).max(360), saturation: z.number().min(0).max(100) }),
  power: z.number(),
  energy: z.number(),
  voltage: z.number(),
  current: z.number(),
  press: z.number(),
} as const satisfies Record<ThingTrait, z.ZodType>;
export type PlainValue<Trait extends ThingTrait = ThingTrait> = z.infer<(typeof PLAIN_VALUES)[Trait]>;

const MIREDS_OF_A_KELVIN = 1_000_000;
/** Kelvin are said by the ten, as on a bulb's box: finer is no difference that anybody sees. */
const KELVIN_STEP = 10;
const share = (value: number, of: number, to: number): number => Math.round((value / of) * to);

const PLAIN: { readonly [Trait in ThingTrait]: (value: ThingValue<Trait>) => PlainValue<Trait> } = {
  onOff: (on) => on,
  // The dimmest there is is on, and so never nothing.
  level: (level) => Math.max(1, share(level, BYTE_MAX, 100)),
  colorTemp: (mireds) => Math.round(MIREDS_OF_A_KELVIN / mireds / KELVIN_STEP) * KELVIN_STEP,
  color: ({ hue, saturation }) => ({ hue: share(hue, BYTE_MAX, 360), saturation: share(saturation, BYTE_MAX, 100) }),
  power: (milliwatts) => milliwatts / 1_000,
  energy: (milliwattHours) => milliwattHours / 1_000_000,
  voltage: (millivolts) => millivolts / 1_000,
  current: (milliamperes) => milliamperes / 1_000,
  press: (position) => position,
};
const KEPT: { readonly [Trait in SetTrait]: (value: PlainValue<Trait>) => ThingValue<Trait> } = {
  onOff: (on) => on,
  level: (percent) => Math.max(1, share(percent, 100, BYTE_MAX)),
  colorTemp: (kelvin) => Math.round(MIREDS_OF_A_KELVIN / kelvin),
  color: ({ hue, saturation }) => ({ hue: share(hue, 360, BYTE_MAX), saturation: share(saturation, 100, BYTE_MAX) }),
};
/** What the standard's number says in plain units. */
export const plainOf = <Trait extends ThingTrait>(trait: Trait, value: ThingValue<Trait>): PlainValue<Trait> => PLAIN[trait](value);
/** What a person or a model asks for, as the standard has it. */
export const keptOf = <Trait extends SetTrait>(trait: Trait, value: PlainValue<Trait>): ThingValue<Trait> => KEPT[trait](value);

/** Values of a trait that are the same thing to a person: what a lamp reports is what it rounded to. */
const NEAR = 3;
const HUES = BYTE_MAX + 1;
export function isSameValue<Trait extends ThingTrait>(trait: Trait, one: ThingValue<Trait>, other: ThingValue<Trait>): boolean {
  if (trait === "colorTemp") return Math.abs(Number(one) - Number(other)) <= Math.max(NEAR, Number(one) / 50);
  if (trait !== "color") return trait === "onOff" ? one === other : Math.abs(Number(one) - Number(other)) <= (trait === "level" ? NEAR : 0);
  const [a, b] = [one, other] as [ThingValue<"color">, ThingValue<"color">];
  const apart = Math.abs(a.hue - b.hue);
  // Hue goes round. With hardly any colour in it, it is no hue at all.
  const hues = Math.min(a.saturation, b.saturation) <= NEAR ? 0 : Math.min(apart, HUES - apart);
  return hues <= NEAR && Math.abs(a.saturation - b.saturation) <= NEAR;
}

/**
 * How careful Tavi is before it sets something: `free` asks nobody, `once` until a person says that it is always allowed for
 * that one, `each` asks every time.
 */
export type ThingCare = "free" | "once" | "each";
interface Careful {
  readonly kind: ThingKind;
  readonly holds?: PlugHolds | undefined;
}
const FREE_HOLDS: ReadonlySet<PlugHolds> = new Set(["lamp", "screen", "charger"]);
/** What starts to heat or to pump is asked about, and what is to stay on before it stops. */
export function careOf({ kind, holds }: Careful, trait: SetTrait, value: ThingValue): ThingCare {
  if (kind === "light") return "free";
  const isOff = trait === "onOff" && value === false;
  if (holds === "alwaysOn") return isOff ? "each" : "free";
  if (holds === "heater" || holds === "pump") return isOff ? "free" : "each";
  return holds !== undefined && FREE_HOLDS.has(holds) ? "free" : "once";
}
/** What is said of a room, or of the whole home, does not mean this one. */
export const isLeftOut = ({ holds }: Careful, trait: SetTrait, value: ThingValue): boolean =>
  holds === "alwaysOn" && trait === "onOff" && value === false;

/** The part of a thing that has a trait, as its way in names it: an outlet of a strip, or a plug's meter beside its switch. */
export const ThingPartNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);

/** The warmest and the coldest that a light's white goes to, in mireds: where its maker says. */
export const MiredsSchema = z.tuple([THING_VALUES.colorTemp, THING_VALUES.colorTemp]).refine(([low, high]) => low <= high);

/** A trait of one part of a thing. */
export interface ThingHas {
  readonly part: string;
  readonly trait: ThingTrait;
  /** Of `colorTemp`. */
  readonly mireds?: readonly [number, number];
}

/** What a part of a thing senses: a plug's thermometer, or all that a sensor is there for. */
export interface ThingReads {
  readonly part: string;
  readonly is: HomeSensorKind;
  /** Of a kind of reading that Tavi has no word for. */
  readonly measure?: HomeMeasure;
}

/** What a way in says of a thing it brings. */
export interface ThingDescription {
  /** `HomeThingIdSchema`: which way in, which server there, and its id there. */
  readonly id: string;
  readonly kind: ThingKind;
  /** What its maker or another system calls it: text of somebody else's, until a person gives it a name. */
  readonly title?: string;
  readonly maker?: string;
  /** The room that another system has it in: a first guess, and somebody else's text too. */
  readonly area?: string;
  readonly has: readonly ThingHas[];
  readonly reads?: readonly ThingReads[];
  /** The part that says how full its battery is. */
  readonly battery?: string;
  /** What brings it with others, as a bridge does: all of those are let go of together. */
  readonly behind?: string;
  /** It answers now. */
  readonly there: boolean;
}

/** Something on the network, or near a server with Bluetooth, that waits to be added. */
export interface ThingCandidate {
  /** Its own of this search; it is nothing's id. */
  readonly key: string;
  readonly title?: string;
  readonly maker?: string;
  readonly kind?: ThingKind;
  readonly by: "network" | "bluetooth";
}

/** The stages of adding, in their order, by which one that failed is named. */
export const THING_ADD_STAGES = ["finding", "securing", "joining", "finishing"] as const;
export type ThingAddStage = (typeof THING_ADD_STAGES)[number];
/** Why adding failed, as far as its way in can tell. */
export const THING_ADD_FAILS = ["notFound", "badCode", "full", "noBluetooth", "notJoined", "stopped", "failed"] as const;
export type ThingAddFail = (typeof THING_ADD_FAILS)[number];
export type ThingAdded =
  /**
   * `byWifi`: it was on no network, and came onto the home's by the Wi-Fi it was given. `missing`: so many of a pack that has one
   * code for all of it did not come.
   */
  | { readonly ok: true; readonly things: readonly ThingDescription[]; readonly byWifi?: true; readonly missing?: number }
  | { readonly ok: false; readonly stage: ThingAddStage; readonly why: ThingAddFail };

/** One that a phone brought onto the home's network itself: the number that lets the home in, good for some minutes, and where it is there. */
export interface ThingHandedOver {
  readonly passcode: number;
  readonly address: string;
}

/** What a new thing is let in by. The home's Wi-Fi is given only for one that is on no network yet. */
export type ThingSecret =
  | { readonly code: string; readonly wifi?: { readonly name: string; readonly password: string } }
  | { readonly handed: ThingHandedOver };

/** Why something was not sent to a thing. */
export const THING_REFUSALS = ["down", "gone", "notThere", "cannot", "failed"] as const;
export type ThingRefusal = (typeof THING_REFUSALS)[number];
/** Whether a value went out, of each part of each thing; that it took is said by `ThingHears.value` alone. */
export interface ThingSent {
  readonly id: string;
  readonly part: string;
  readonly refused?: ThingRefusal;
}

/** What a way in tells the owner. */
export interface ThingHears {
  /** It brings this one, or what it says of it is another now. */
  readonly thing: (thing: ThingDescription) => void;
  /** A value in the standard's numbers, and how long ago it was so where that is known. */
  readonly value: <Trait extends ThingTrait>(
    of: { readonly id: string; readonly part: string; readonly trait: Trait },
    value: ThingValue<Trait>,
    ageMs?: number,
  ) => void;
  /** What a part senses is so now, and was `ageMs` ago where that is known; and for how long it has been so. */
  readonly senses: (of: { readonly id: string; readonly part: string }, fact: HomeSensorFact, ageMs?: number, sinceMs?: number) => void;
  /** A part does not know how it is or what is drawn, while its thing answers: what it said last is so no more. */
  readonly unsure: (of: { readonly id: string; readonly part: string }) => void;
  /** Somebody pressed it: over before anything of it could be read. `isDoorbell`: they stand at the door. */
  readonly pressed: (of: { readonly id: string; readonly part: string; readonly isDoorbell?: true }) => void;
  /** It does not answer any more: a bulb switched off at the wall. */
  readonly away: (id: string) => void;
  /** It was taken out where it came from. */
  readonly gone: (id: string) => void;
  /** The way in itself cannot be reached, and can again. */
  readonly down: (reason: string) => void;
  readonly back: () => void;
}

/**
 * One way for things to come into a home. It translates and does nothing else: rooms, names, who may set what, whether a
 * value took, how often and what is remembered are the owner's, the same for each.
 */
export interface ThingProvider {
  /** What the ids of its things begin with. */
  readonly id: string;
  /** What waits to be added now. */
  find(signal: AbortSignal): Promise<readonly ThingCandidate[]>;
  /** Adds what `secret` is the code of; `says` hears each stage as it begins. */
  add(secret: ThingSecret, says: (stage: ThingAddStage) => void, signal: AbortSignal): Promise<ThingAdded>;
  /** Tells of its things until `signal`, reconnecting by itself. */
  start(hears: ThingHears, signal: AbortSignal): Promise<void>;
  /** Sends one value to all of these at once. A lamp that is off is lit by a level, a white or a colour. */
  set<Trait extends SetTrait>(
    to: readonly { readonly id: string; readonly part: string }[],
    trait: Trait,
    value: ThingValue<Trait>,
  ): Promise<readonly ThingSent[]>;
  /** Has it show which one it is; false where it cannot. */
  blink(id: string): Promise<boolean>;
  /** Lets go of it, and frees the place it had for this home; false where it did not answer to be told. */
  remove(id: string): Promise<boolean>;
}
