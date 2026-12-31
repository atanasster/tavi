import {
  airPressure,
  homeKindOf,
  keptOf,
  plainOf,
  THING_VALUES,
  ThingPartNameSchema,
  type HomeMeasure,
  type HomeSensorFact,
  type HomeSensorKind,
  type SetTrait,
  type ThingDescription,
  type ThingHas,
  type ThingKind,
  type ThingReads,
  type ThingTrait,
  type ThingValue,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { recordOf } from "./record.js";

/**
 * What a Home Assistant holds, as Tavi's things: which there are, what each can do, and how it is. Its own words
 * (`brightness`, `hs_color`, `total_increasing`) are translated here, into the numbers that Tavi keeps, and nowhere else.
 */

export type Attributes = Readonly<Record<string, unknown>>;
export interface EntityState {
  readonly state: string;
  readonly attributes: Attributes;
  /** When it was last said, in ms since 1970, where that is known. */
  readonly saidAt?: number | undefined;
}
/** Its three lists, as it answers them. */
export interface Registries {
  readonly areas: readonly unknown[];
  readonly devices: readonly unknown[];
  readonly entities: readonly unknown[];
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
export const domainOf = (entity: string): string => entity.slice(0, entity.indexOf("."));
/** It cannot be reached, and Home Assistant says so; one that is `unknown` can, and has said nothing yet. */
export const isAway = (state: EntityState | undefined): boolean => state === undefined || state.state === "unavailable";
const classOf = ({ attributes }: EntityState): string => text(attributes["device_class"]) ?? "";

/** What a yes and a no of each class say. */
const WATCHES: Readonly<Record<string, HomeSensorKind>> = {
  ...{ occupancy: "presence", presence: "presence", motion: "presence" },
  ...{ door: "door", garage_door: "door", opening: "door", window: "window" },
  ...{ smoke: "smoke", carbon_monoxide: "co", moisture: "water" },
};
const READINGS: Readonly<Record<string, { readonly is: HomeSensorKind; readonly measure?: HomeMeasure }>> = {
  temperature: { is: "temperature" },
  humidity: { is: "humidity" },
  carbon_dioxide: { is: "co2" },
  sound_pressure: { is: "noise" },
  illuminance: { is: homeKindOf("illuminanceLux"), measure: { unit: "lx", digits: 0 } },
  aqi: { is: homeKindOf("airQualityIndex"), measure: { unit: "1", digits: 0 } },
};
const AIR_PRESSURE = { is: homeKindOf("pressureHpa"), measure: { unit: "hPa", digits: 0 } } as const;
/** How many hectopascals each unit is. */
const HECTOPASCALS: Readonly<Record<string, number>> = {
  ...{ hPa: 1, mbar: 1, Pa: 0.01, kPa: 10, cbar: 10, bar: 1000 },
  ...{ mmHg: 1.333_22, inHg: 33.863_9, psi: 68.947_6 },
};
/** What the air's pressure is said in: by its class alone it may be that of a boiler or a tyre, which are said in others. */
const SAID_OF_AIR: ReadonlySet<string> = new Set(["hPa", "mbar", "mmHg", "inHg"]);
/** How many of the standard's thousandths each unit is. */
const MILLIWATTS: Readonly<Record<string, number>> = { mW: 1, W: 1e3, kW: 1e6, MW: 1e9 };
const MILLIWATT_HOURS: Readonly<Record<string, number>> = { mWh: 1, Wh: 1e3, kWh: 1e6, MWh: 1e9 };
const unitOf = ({ attributes }: EntityState): string => text(attributes["unit_of_measurement"]) ?? "";
const numberOf = ({ state }: EntityState): number | undefined =>
  state.trim() === "" || !Number.isFinite(Number(state)) ? undefined : Number(state);
const rounded = (value: number): number => Math.round(value * 10) / 10;

/** What one entity is to Tavi, by itself. */
interface EntityOf {
  readonly has: readonly Omit<ThingHas, "part">[];
  readonly reads?: Omit<ThingReads, "part">;
  readonly isBattery?: true;
}
const NOTHING: EntityOf = { has: [] };

/** The ways a light says its colour in that are one. */
const COLORS: ReadonlySet<unknown> = new Set(["hs", "rgb", "xy", "rgbw", "rgbww"]);
const MIREDS_OF_A_KELVIN = 1_000_000;
const miredsOf = (kelvin: number): number => Math.round(MIREDS_OF_A_KELVIN / kelvin);

function lightHas({ attributes }: EntityState): EntityOf["has"] {
  const listed = attributes["supported_color_modes"];
  const modes: readonly unknown[] = Array.isArray(listed) ? listed : [];
  const [warmest, coldest] = [Number(attributes["min_color_temp_kelvin"]), Number(attributes["max_color_temp_kelvin"])];
  const mireds = warmest > 0 && coldest >= warmest ? ([miredsOf(coldest), miredsOf(warmest)] as const) : undefined;
  return [
    { trait: "onOff" },
    // Whatever it does more than that, it dims.
    ...(modes.some((mode) => mode !== "onoff" && mode !== "unknown") ? [{ trait: "level" } as const] : []),
    ...(modes.includes("color_temp") ? [{ trait: "colorTemp", ...definedOnly({ mireds }) } as const] : []),
    ...(modes.some((mode) => COLORS.has(mode)) ? [{ trait: "color" } as const] : []),
  ];
}

/** What an entity is to Tavi, by its domain, its class and its unit; nothing, of most. */
export function readEntity(entity: string, state: EntityState): EntityOf {
  const its = classOf(state);
  switch (domainOf(entity)) {
    case "light":
      return { has: lightHas(state) };
    case "switch":
      return { has: [{ trait: "onOff" }] };
    case "event":
      return its === "button" || its === "doorbell" ? { has: [{ trait: "press" }] } : NOTHING;
    case "binary_sensor": {
      const is = Object.hasOwn(WATCHES, its) ? WATCHES[its] : undefined;
      return is === undefined ? NOTHING : { has: [], reads: { is } };
    }
    case "sensor": {
      if (its === "battery") return { has: [], isBattery: true };
      if (its === "power" && Object.hasOwn(MILLIWATTS, unitOf(state))) return { has: [{ trait: "power" }] };
      // What is not counted up is what one day or one hour used.
      if (its === "energy" && Object.hasOwn(MILLIWATT_HOURS, unitOf(state)))
        return ["total", "total_increasing"].includes(String(state.attributes["state_class"])) ? { has: [{ trait: "energy" }] } : NOTHING;
      const isOfAir =
        (its === "atmospheric_pressure" && Object.hasOwn(HECTOPASCALS, unitOf(state))) ||
        (its === "pressure" && SAID_OF_AIR.has(unitOf(state)));
      const reads = isOfAir ? AIR_PRESSURE : Object.hasOwn(READINGS, its) ? READINGS[its] : undefined;
      return reads === undefined ? NOTHING : { has: [], reads };
    }
    default:
      return NOTHING;
  }
}

/** What is kept of a value that is one: a level of nothing, or "I do not know", is not. */
const kept = <Trait extends ThingTrait>(trait: Trait, value: unknown): ThingValue<Trait> | undefined => {
  const read = THING_VALUES[trait].safeParse(value);
  return read.success ? (read.data as ThingValue<Trait>) : undefined;
};
/** Home Assistant counts a light's brightness to 255, and the standard to 254. */
const BRIGHTEST = 255;
const MOST = 254;

/** How a trait of an entity is now, where it says. */
export function valueOf(trait: ThingTrait, state: EntityState): ThingValue | undefined {
  const { attributes } = state;
  switch (trait) {
    case "onOff":
      return state.state === "on" ? true : state.state === "off" ? false : undefined;
    case "level": {
      const brightness = attributes["brightness"];
      return typeof brightness === "number" && brightness > 0
        ? kept(trait, Math.max(1, Math.round((brightness * MOST) / BRIGHTEST)))
        : undefined;
    }
    case "colorTemp": {
      const kelvin = attributes["color_temp_kelvin"];
      return typeof kelvin === "number" && kelvin > 0 ? kept(trait, miredsOf(kelvin)) : undefined;
    }
    case "color": {
      const mode = attributes["color_mode"];
      // A light in white says a colour too, the one that comes nearest to it.
      if (typeof mode === "string" && !COLORS.has(mode)) return { hue: 0, saturation: 0 };
      const said = attributes["hs_color"];
      if (!Array.isArray(said)) return undefined;
      return kept(trait, keptOf("color", { hue: Number(said[0]), saturation: Number(said[1]) }));
    }
    case "power":
    case "energy": {
      const [value, times] = [numberOf(state), (trait === "power" ? MILLIWATTS : MILLIWATT_HOURS)[unitOf(state)]];
      return value === undefined || times === undefined ? undefined : kept(trait, Math.round(value * times));
    }
    default:
      return undefined;
  }
}

/** What an entity's state says of how it is now, an alarm that is over among it; undefined where it says nothing sure. */
export function factOf(entity: string, state: EntityState): HomeSensorFact | undefined {
  const { reads, isBattery } = readEntity(entity, state);
  if (isBattery === true) {
    const pct = numberOf(state);
    return pct === undefined || pct < 0 || pct > 100 ? undefined : { is: "battery", pct };
  }
  if (reads === undefined) return undefined;
  const { is } = reads;
  if (domainOf(entity) === "binary_sensor") {
    if (state.state !== "on" && state.state !== "off") return undefined;
    const on = state.state === "on";
    if (is === "smoke" || is === "co" || is === "water") return { is, on };
    return is === "presence" ? { is, there: on } : { is: "contact", open: on };
  }
  const value = numberOf(state);
  if (value === undefined || is === "door" || is === "window" || is === "presence" || is === "smoke" || is === "co" || is === "water")
    return undefined;
  if (is === AIR_PRESSURE.is) {
    const air = airPressure(rounded(value * (HECTOPASCALS[unitOf(state)] ?? 1)));
    return air === undefined ? undefined : { is, value: air };
  }
  return { is, value: rounded(is === "temperature" && unitOf(state) === "°F" ? ((value - 32) * 5) / 9 : value) };
}

/** One entity of its list, as far as Tavi asks about it. */
interface Listed {
  readonly entity: string;
  /** What it is called in a thing: the number that stays when somebody renames it, where it has one. */
  readonly part: string;
  readonly device?: string | undefined;
  readonly area?: string | undefined;
  readonly title?: string | undefined;
  readonly state: EntityState;
  readonly is: EntityOf;
}
/** A thing, and which entity each of its parts is. */
export interface HomeAssistantThing {
  readonly description: ThingDescription;
  readonly entities: ReadonlyMap<string, string>;
}

/** Of several counters or meters of one thing, those that say what a day or a phase of it used, or what it gave back. */
const A_PART_OF_IT = /today|daily|day|yesterday|week|month|year|last|tariff|return|export|produc|phase|_[abc]_|_l[123](?:_|$)/u;
/** The one that is of the whole thing. */
function wholeOf(all: readonly Listed[]): Listed | undefined {
  return all.toSorted(
    (one, other) =>
      Number(A_PART_OF_IT.test(one.entity)) - Number(A_PART_OF_IT.test(other.entity)) ||
      one.entity.length - other.entity.length ||
      one.entity.localeCompare(other.entity),
  )[0];
}
const nameOf = (entity: string): string => entity.slice(entity.indexOf(".") + 1);
const isMeterOf = (trait: ThingTrait) => (one: Listed) => one.is.has.some((has) => has.trait === trait);

const LOCAL = /^[A-Za-z0-9_-]{1,64}$/;
/** What people plug something into, where its maker says so and Home Assistant does not. */
const IS_PLUG = /plug|outlet|socket/iu;

/**
 * The things of a Home Assistant. Each light and each switch is one, as it is one there, with the meter and the sensors of its
 * device where it is the only one of that; what else a device senses or measures is one thing together. `idOf` is its id by
 * what it is there.
 */
export function homeAssistantThings(
  { areas, devices, entities }: Registries,
  states: ReadonlyMap<string, EntityState>,
  idOf: (local: string) => string,
): readonly HomeAssistantThing[] {
  const areaNames = new Map(areas.map(recordOf).map((area) => [text(area["area_id"]), text(area["name"])]));
  const byDevice = new Map(devices.map(recordOf).map((device) => [text(device["id"]), device]));
  /** A socket of a power strip is a device of its own, and stands where the strip does unless somebody said otherwise. */
  const roomOf = (device: Record<string, unknown> | undefined): string | undefined =>
    text(device?.["area_id"]) ?? text(byDevice.get(text(device?.["parent_device_id"]))?.["area_id"]);
  const listed = new Map(entities.map(recordOf).map((one) => [text(one["entity_id"]), one]));
  const all = [...states].flatMap(([entity, state]): Listed[] => {
    const entry = listed.get(entity) ?? {};
    const its = text(entry["device_id"]);
    const device = its === undefined ? undefined : byDevice.get(its);
    const is = readEntity(entity, state);
    const isEmpty = is.has.length === 0 && is.reads === undefined && is.isBattery === undefined;
    // What its maker counts as a setting is none of the home's, but for how full it is; nor is what a service says of the weather.
    const isApart = text(entry["entity_category"]) !== undefined && is.isBattery !== true;
    const isHidden = text(entry["hidden_by"]) !== undefined || text(entry["disabled_by"]) !== undefined;
    // A group switches others, which are there by themselves.
    const isGroup = Array.isArray(state.attributes["entity_id"]);
    if (isEmpty || isApart || isHidden || isGroup || text(device?.["entry_type"]) === "service") return [];
    const part = text(entry["id"]) ?? entity;
    if (!ThingPartNameSchema.safeParse(part).success) return [];
    return [
      {
        ...{ entity, part, state, is, device: device === undefined ? undefined : its },
        area: areaNames.get(text(entry["area_id"]) ?? roomOf(device)),
        title: text(entry["name"]) ?? text(state.attributes["friendly_name"]) ?? text(entry["original_name"]),
      },
    ];
  });
  const made = (local: string, kind: ThingKind, parts: readonly Listed[], title: string | undefined): readonly HomeAssistantThing[] => {
    const [first] = parts;
    if (first === undefined || !LOCAL.test(local)) return [];
    const has = parts.flatMap(({ part, is }) => is.has.map((one) => ({ part, ...one })));
    const reads = parts.flatMap(({ part, is }) => (is.reads === undefined ? [] : [{ part, ...is.reads }]));
    if (has.length === 0 && reads.length === 0) return [];
    const device = first.device === undefined ? undefined : byDevice.get(first.device);
    const battery = parts.find(({ is }) => is.isBattery === true)?.part;
    // One that switches is there where its switch is, whatever its other parts say.
    const isThere =
      kind === "light" || kind === "plug" || kind === "switch" ? !isAway(first.state) : !parts.every(({ state }) => isAway(state));
    return [
      {
        entities: new Map(parts.map(({ part, entity }) => [part, entity])),
        description: {
          id: idOf(local),
          kind,
          ...definedOnly({ title, maker: text(device?.["manufacturer"]), area: first.area, battery }),
          has,
          ...(reads.length === 0 ? {} : { reads }),
          there: isThere,
        },
      },
    ];
  };
  const isSwitch = ({ entity }: Listed): boolean => ["light", "switch"].includes(domainOf(entity));
  const groups = new Map<string, Listed[]>();
  for (const one of all) {
    // One of no device is a thing by itself.
    const of = one.device ?? one.entity;
    groups.set(of, [...(groups.get(of) ?? []), one]);
  }
  return [...groups.values()].flatMap((its) => {
    const [any] = its;
    if (any === undefined) return [];
    const device = any.device === undefined ? undefined : byDevice.get(any.device);
    const deviceTitle = text(device?.["name_by_user"]) ?? text(device?.["name"]);
    const switches = its.filter(isSwitch);
    const others = its.filter((one) => !isSwitch(one));
    const isMeter = (one: Listed): boolean => isMeterOf("power")(one) || isMeterOf("energy")(one);
    /** One that is of an outlet has that outlet's name at its beginning. */
    const metersOf = (of: string | undefined, among: readonly Listed[]): readonly Listed[] => {
      const some = among.filter((one) => isMeter(one) && (of === undefined || nameOf(one.entity).startsWith(`${nameOf(of)}_`)));
      return [wholeOf(some.filter(isMeterOf("power"))), wholeOf(some.filter(isMeterOf("energy")))].filter((one) => one !== undefined);
    };
    const local = (one: Listed): string => one.part.replace(".", "-");
    const kindOf = (one: Listed, meters: readonly Listed[]): ThingKind => {
      if (domainOf(one.entity) === "light") return "light";
      const says = [classOf(one.state) === "outlet" ? "outlet" : "", text(device?.["model"]) ?? "", deviceTitle ?? "", nameOf(one.entity)];
      return meters.length > 0 || IS_PLUG.test(says.join(" ")) ? "plug" : "switch";
    };
    const [only] = switches;
    if (switches.length === 1 && only !== undefined) {
      const meters = metersOf(undefined, others);
      return made(
        local(only),
        kindOf(only, meters),
        [only, ...meters, ...others.filter((one) => !isMeter(one))],
        deviceTitle ?? only.title,
      );
    }
    const taken = new Map(switches.map((one) => [one, metersOf(one.entity, others)]));
    const left = others.filter((one) => ![...taken.values()].some((meters) => meters.includes(one)));
    const rest = [...metersOf(undefined, left), ...left.filter((one) => !isMeter(one))];
    const restKind = rest.some(isMeter) ? "meter" : rest.some(isMeterOf("press")) ? "switch" : "sensor";
    return [
      ...switches.flatMap((one) => made(local(one), kindOf(one, taken.get(one) ?? []), [one, ...(taken.get(one) ?? [])], one.title)),
      ...made(any.device ?? local(any), restKind, rest, deviceTitle ?? any.title),
    ];
  });
}

/** What has an entity be so: a service of its domain, and its fields. */
export function serviceFor(
  entity: string,
  trait: SetTrait,
  value: ThingValue,
): { readonly service: string; readonly data: Attributes } | undefined {
  const domain = domainOf(entity);
  if (trait === "onOff") return { service: value === true ? "turn_on" : "turn_off", data: {} };
  if (domain !== "light") return undefined;
  const data = ((): Attributes => {
    if (trait === "level") return { brightness: Math.max(1, Math.round((Number(value) * BRIGHTEST) / MOST)) };
    if (trait === "colorTemp") return { color_temp_kelvin: Math.round(MIREDS_OF_A_KELVIN / Number(value)) };
    const { hue, saturation } = plainOf("color", value as ThingValue<"color">);
    return { hs_color: [hue, saturation] };
  })();
  return { service: "turn_on", data };
}

/** The bit of a light's abilities that says that it can flash. */
const FLASHES = 8;
export const canFlash = (entity: string, { attributes }: EntityState): boolean =>
  domainOf(entity) === "light" && (Number(attributes["supported_features"] ?? 0) & FLASHES) !== 0;
export const isDoorbell = (state: EntityState): boolean => classOf(state) === "doorbell";
