import {
  airPressure,
  homeKindOf,
  THING_TRAITS,
  THING_VALUES,
  type HomeSensorFact,
  type HomeSensorKind,
  type ThingDescription,
  type ThingHas,
  type ThingKind,
  type ThingReads,
  type ThingTrait,
  type ThingValue,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * What a Matter server holds of a node, as Tavi's things: which there are in it, what each can do, and how it is. The
 * numbers are the standard's own (matter.js 0.18's model), and so are the values, which Tavi keeps as they are.
 */

/** A node's attributes by `<endpoint>/<cluster>/<attribute>`. */
export type Attributes = ReadonlyMap<string, unknown>;
export interface MatterNode {
  readonly id: string;
  /** The server reaches it. */
  readonly isThere: boolean;
  readonly attributes: Attributes;
}

export const CLUSTER = {
  ...{ identify: 3, onOff: 6, level: 8, descriptor: 29, node: 40, powerSource: 47, bridged: 57, switch: 59, booleanState: 69 },
  ...{ smokeCoAlarm: 92, color: 768, illuminance: 1024, temperature: 1026, pressure: 1027, humidity: 1029, occupancy: 1030, co2: 1037 },
} as const;
const { onOff, level, color, press } = THING_TRAITS;
/** Beside those that a trait is: a colour by its place in the standard's own space, and which of them is in force. */
const COLOR = { saturation: 1, x: 3, y: 4, mode: 8, features: 16394, warmest: 16396, coldest: 16395 } as const;
/** The features of a light's colour. */
const HAS_HUE = 1;
const HAS_XY = 8;
const HAS_WHITE = 16;
const MODE_WHITE = 2;

const TYPE = { bridgedNode: 19, waterLeak: 67, contact: 21 } as const;
const LIGHTS: ReadonlySet<number> = new Set([256, 257, 268, 269]);
const PLUGS: ReadonlySet<number> = new Set([266, 267]);
/** The endpoint of a node that is the node itself: its maker, its name, its battery. */
const ROOT = 0;

const at = (attributes: Attributes, endpoint: number, cluster: number, attribute: number): unknown =>
  attributes.get(`${String(endpoint)}/${String(cluster)}/${String(attribute)}`);
const numberAt = (attributes: Attributes, endpoint: number, cluster: number, attribute: number): number | undefined => {
  const value = at(attributes, endpoint, cluster, attribute);
  return typeof value === "number" ? value : undefined;
};
const textAt = (attributes: Attributes, endpoint: number, cluster: number, attribute: number): string | undefined => {
  const value = at(attributes, endpoint, cluster, attribute);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};
/** A field of a struct, which the server names by its number. */
const fieldOf = (struct: unknown, field: number, name: string): unknown =>
  struct !== null && typeof struct === "object"
    ? ((struct as Record<string, unknown>)[String(field)] ?? Reflect.get(struct, name))
    : undefined;

const endpointsOf = (attributes: Attributes): readonly number[] =>
  [...new Set([...attributes.keys()].map((path) => Number(path.split("/")[0])))].filter(Number.isInteger).toSorted((a, b) => a - b);

function typesOf(attributes: Attributes, endpoint: number): readonly number[] {
  const list = at(attributes, endpoint, CLUSTER.descriptor, 0);
  if (!Array.isArray(list)) return [];
  return list.map((entry: unknown) => fieldOf(entry, 0, "deviceType")).filter((type) => typeof type === "number");
}
const partsOf = (attributes: Attributes, endpoint: number): readonly number[] => {
  const list = at(attributes, endpoint, CLUSTER.descriptor, 3);
  return Array.isArray(list) ? list.filter((part) => typeof part === "number") : [];
};

/** What of its colour a light can be told. */
export const colorFeatures = (
  attributes: Attributes,
  endpoint: number,
): { readonly hue: boolean; readonly xy: boolean; readonly white: boolean } => {
  const features = numberAt(attributes, endpoint, CLUSTER.color, COLOR.features) ?? 0;
  return { hue: (features & HAS_HUE) !== 0, xy: (features & HAS_XY) !== 0, white: (features & HAS_WHITE) !== 0 };
};

/** The traits that one part has. */
function traitsOf(attributes: Attributes, endpoint: number): readonly ThingHas[] {
  const has = (cluster: number, attribute: number): boolean => at(attributes, endpoint, cluster, attribute) !== undefined;
  const part = String(endpoint);
  const colors = colorFeatures(attributes, endpoint);
  const coldest = numberAt(attributes, endpoint, CLUSTER.color, COLOR.coldest);
  const warmest = numberAt(attributes, endpoint, CLUSTER.color, COLOR.warmest);
  const mireds =
    coldest !== undefined && warmest !== undefined && coldest > 0 && coldest <= warmest ? ([coldest, warmest] as const) : undefined;
  return [
    ...(has(onOff.cluster, onOff.attribute) ? [{ part, trait: "onOff" } as const] : []),
    // A plug's level is what it dims by; a light's is how bright it is. Without a switch it is neither.
    ...(has(level.cluster, level.attribute) && has(onOff.cluster, onOff.attribute) ? [{ part, trait: "level" } as const] : []),
    ...(colors.white ? [{ part, trait: "colorTemp", ...definedOnly({ mireds }) } as const] : []),
    ...(colors.hue || colors.xy ? [{ part, trait: "color" } as const] : []),
    ...(["power", "energy", "voltage", "current"] as const).flatMap((trait) =>
      has(THING_TRAITS[trait].cluster, THING_TRAITS[trait].attribute) ? [{ part, trait }] : [],
    ),
    ...(has(press.cluster, press.attribute) ? [{ part, trait: "press" } as const] : []),
  ];
}

const LUX = { unit: "lx", digits: 0 } as const;
const HPA = { unit: "hPa", digits: 0 } as const;
/** What one part senses. */
function readsOf(attributes: Attributes, endpoint: number): readonly ThingReads[] {
  const has = (cluster: number, attribute = 0): boolean => at(attributes, endpoint, cluster, attribute) !== undefined;
  const types = typesOf(attributes, endpoint);
  const pressure = numberAt(attributes, endpoint, CLUSTER.pressure, 0);
  // One that has not measured yet may be the air's.
  const isOfAir = has(CLUSTER.pressure) && (pressure === undefined || airPressure(pressure) !== undefined);
  const kinds: readonly HomeSensorKind[] = [
    ...(has(CLUSTER.temperature) ? (["temperature"] as const) : []),
    ...(has(CLUSTER.humidity) ? (["humidity"] as const) : []),
    ...(has(CLUSTER.co2) ? (["co2"] as const) : []),
    ...(has(CLUSTER.occupancy) ? (["presence"] as const) : []),
    ...(has(CLUSTER.booleanState) && types.includes(TYPE.contact) ? (["door"] as const) : []),
    ...(has(CLUSTER.booleanState) && types.includes(TYPE.waterLeak) ? (["water"] as const) : []),
    ...(has(CLUSTER.smokeCoAlarm, 1) ? (["smoke"] as const) : []),
    ...(has(CLUSTER.smokeCoAlarm, 2) ? (["co"] as const) : []),
  ];
  const part = String(endpoint);
  return [
    ...kinds.map((is) => ({ part, is })),
    ...(has(CLUSTER.illuminance) ? [{ part, is: homeKindOf("illuminanceLux"), measure: LUX }] : []),
    ...(isOfAir ? [{ part, is: homeKindOf("pressureHpa"), measure: HPA }] : []),
  ];
}

/** One thing of a node, with the endpoints that are its parts. */
export interface MatterThing {
  readonly description: ThingDescription;
  readonly endpoints: readonly number[];
  /** Where it says its battery, where it has one. */
  readonly battery?: number;
}

function kindOf(types: ReadonlySet<number>, has: readonly ThingHas[]): ThingKind {
  if ([...types].some((type) => LIGHTS.has(type))) return "light";
  if ([...types].some((type) => PLUGS.has(type))) return "plug";
  // What is wired into a wall and turns on whatever hangs on it, or a button that is not wired to anything.
  if (has.some(({ trait }) => trait === "onOff" || trait === "press")) return "switch";
  return has.length > 0 ? "meter" : "sensor";
}

/**
 * The things in a node: it is one itself, and each that a bridge brings is another. `idOf` is its id by what it is on that
 * server.
 */
export function thingsOf(node: MatterNode, idOf: (local: string) => string): readonly MatterThing[] {
  const { attributes } = node;
  const all = endpointsOf(attributes);
  const bridged = new Set(all.filter((endpoint) => typesOf(attributes, endpoint).includes(TYPE.bridgedNode)));
  /** One that a bridge brings may itself have parts; what is behind another bridge's is not one of them. */
  const under = (endpoint: number, seen: Set<number>): Set<number> => {
    seen.add(endpoint);
    for (const part of partsOf(attributes, endpoint)) if (!seen.has(part) && !bridged.has(part)) under(part, seen);
    return seen;
  };
  const brought = [...bridged].map((endpoint) => ({ of: endpoint, endpoints: [...under(endpoint, new Set())] }));
  const behind = new Set(brought.flatMap(({ endpoints }) => endpoints));
  const made = (of: number, endpoints: readonly number[]): readonly MatterThing[] => {
    const has = endpoints.flatMap((endpoint) => traitsOf(attributes, endpoint));
    const reads = endpoints.flatMap((endpoint) => readsOf(attributes, endpoint));
    if (has.length === 0 && reads.length === 0) return [];
    const isNode = of === ROOT;
    const info = isNode ? CLUSTER.node : CLUSTER.bridged;
    const battery = [of, ...endpoints].find((endpoint) => at(attributes, endpoint, CLUSTER.powerSource, 12) !== undefined);
    const isReached = isNode || at(attributes, of, CLUSTER.bridged, 17) !== false;
    return [
      {
        endpoints,
        ...definedOnly({ battery }),
        description: {
          id: idOf(isNode ? node.id : `${node.id}-${String(of)}`),
          kind: kindOf(new Set(endpoints.flatMap((endpoint) => typesOf(attributes, endpoint))), has),
          ...definedOnly({
            title: textAt(attributes, of, info, 5) ?? textAt(attributes, of, info, 3),
            maker: textAt(attributes, of, info, 1),
          }),
          has,
          ...(reads.length === 0 ? {} : { reads }),
          ...(battery === undefined ? {} : { battery: String(battery) }),
          ...(isNode ? {} : { behind: idOf(node.id) }),
          there: node.isThere && isReached,
        },
      },
    ];
  };
  return [
    ...made(
      ROOT,
      all.filter((endpoint) => !behind.has(endpoint)),
    ),
    ...brought.flatMap(({ of, endpoints }) => made(of, endpoints)),
  ];
}

/** A hue and a saturation as the place of that colour in the standard's space, and back: a light may know only one of the two. */
export function xyOf({ hue, saturation }: ThingValue<"color">): { readonly x: number; readonly y: number } {
  const turn = (hue / 254) * 6;
  const [s, sector] = [saturation / 254, Math.floor(turn) % 6];
  const rest = turn - Math.floor(turn);
  const [low, down, up] = [1 - s, 1 - s * rest, 1 - s * (1 - rest)];
  const rgb = [
    [1, up, low],
    [down, 1, low],
    [low, 1, up],
    [low, down, 1],
    [up, low, 1],
    [1, low, down],
  ][sector] ?? [1, 1, 1];
  const [r = 1, g = 1, b = 1] = rgb.map((one) => (one > 0.04045 ? ((one + 0.055) / 1.055) ** 2.4 : one / 12.92));
  const X = r * 0.4124 + g * 0.3576 + b * 0.1805;
  const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const Z = r * 0.0193 + g * 0.1192 + b * 0.9505;
  const sum = X + Y + Z;
  return { x: X / sum, y: Y / sum };
}
export function hueOf({ x, y }: { readonly x: number; readonly y: number }): ThingValue<"color"> {
  if (y <= 0) return { hue: 0, saturation: 0 };
  const [X, Z] = [x / y, (1 - x - y) / y];
  const linear = [X * 3.2406 - 1.5372 - Z * 0.4986, -X * 0.9689 + 1.8758 + Z * 0.0415, X * 0.0557 - 0.204 + Z * 1.057].map((one) =>
    Math.max(0, one),
  );
  const most = Math.max(...linear, Number.EPSILON);
  const [r = 0, g = 0, b = 0] = linear.map((one) => {
    const part = one / most;
    return part > 0.0031308 ? 1.055 * part ** (1 / 2.4) - 0.055 : part * 12.92;
  });
  const [high, low] = [Math.max(r, g, b), Math.min(r, g, b)];
  const apart = high - low;
  if (apart <= 0) return { hue: 0, saturation: 0 };
  const turn = high === r ? ((g - b) / apart + 6) % 6 : high === g ? (b - r) / apart + 2 : (r - g) / apart + 4;
  return { hue: Math.round((turn / 6) * 254), saturation: Math.round((apart / high) * 254) };
}
/** The standard has a place in that space as a number of 65536 parts. */
export const XY_PARTS = 65_536;

/** A value of the standard's that is one: a level of nothing, or "I do not know", is not. */
const kept = <Trait extends ThingTrait>(trait: Trait, value: unknown): ThingValue<Trait> | undefined => {
  const read = THING_VALUES[trait].safeParse(typeof value === "bigint" ? Number(value) : value);
  return read.success ? (read.data as ThingValue<Trait>) : undefined;
};

/** How a trait of a part is now, where the node says. */
export function valueOf<Trait extends ThingTrait>(attributes: Attributes, endpoint: number, trait: Trait): ThingValue<Trait> | undefined {
  const { cluster, attribute } = THING_TRAITS[trait];
  if (trait === "energy") return kept(trait, fieldOf(at(attributes, endpoint, cluster, attribute), 0, "energy"));
  if (trait !== "color") return kept(trait, at(attributes, endpoint, cluster, attribute));
  // A light that shows a white still holds the colour it had.
  if (numberAt(attributes, endpoint, cluster, COLOR.mode) === MODE_WHITE) return kept(trait, { hue: 0, saturation: 0 });
  if (colorFeatures(attributes, endpoint).hue)
    return kept(trait, {
      hue: at(attributes, endpoint, cluster, color.attribute),
      saturation: at(attributes, endpoint, cluster, COLOR.saturation),
    });
  const x = numberAt(attributes, endpoint, cluster, COLOR.x);
  const y = numberAt(attributes, endpoint, cluster, COLOR.y);
  return x === undefined || y === undefined ? undefined : kept(trait, hueOf({ x: x / XY_PARTS, y: y / XY_PARTS }));
}

const rounded = (value: number): number => Math.round(value * 10) / 10;
/** What a part senses now, an alarm that is over among it. */
export function factsOf(attributes: Attributes, endpoint: number): readonly HomeSensorFact[] {
  const number = (cluster: number, attribute = 0): number | undefined => numberAt(attributes, endpoint, cluster, attribute);
  const types = typesOf(attributes, endpoint);
  const state = at(attributes, endpoint, CLUSTER.booleanState, 0);
  const [temperature, humidity, co2, lux, pressure] = [
    ...[CLUSTER.temperature, CLUSTER.humidity, CLUSTER.co2, CLUSTER.illuminance, CLUSTER.pressure],
  ].map((one) => number(one));
  const [occupancy, smoke, co] = [number(CLUSTER.occupancy), number(CLUSTER.smokeCoAlarm, 1), number(CLUSTER.smokeCoAlarm, 2)];
  const air = pressure === undefined ? undefined : airPressure(pressure);
  return [
    ...(temperature === undefined ? [] : [{ is: "temperature", value: rounded(temperature / 100) } as const]),
    ...(humidity === undefined ? [] : [{ is: "humidity", value: rounded(humidity / 100) } as const]),
    ...(co2 === undefined ? [] : [{ is: "co2", value: Math.round(co2) } as const]),
    // 10000 × log10(lux) + 1; nothing is too dark to measure.
    ...(lux === undefined ? [] : [{ is: homeKindOf("illuminanceLux"), value: lux === 0 ? 0 : rounded(10 ** ((lux - 1) / 10_000)) }]),
    // The standard counts it in tenths of a kilopascal, which are hectopascals.
    ...(air === undefined ? [] : [{ is: homeKindOf("pressureHpa"), value: air }]),
    ...(occupancy === undefined ? [] : [{ is: "presence", there: (occupancy & 1) === 1 } as const]),
    // Closed is true of a contact, and of a leak it is water. A rain or a freeze sensor's is neither, and says nothing here.
    ...(typeof state === "boolean" && types.includes(TYPE.contact) ? [{ is: "contact", open: !state } as const] : []),
    ...(typeof state === "boolean" && types.includes(TYPE.waterLeak) ? [{ is: "water", on: state } as const] : []),
    ...(smoke === undefined ? [] : [{ is: "smoke", on: smoke >= 1 } as const]),
    ...(co === undefined ? [] : [{ is: "co", on: co >= 1 } as const]),
  ];
}
/** How full a battery is: the standard counts it by halves of a percent. */
export const batteryOf = (attributes: Attributes, endpoint: number): number | undefined => {
  const halves = numberAt(attributes, endpoint, CLUSTER.powerSource, 12);
  return halves === undefined ? undefined : Math.round(halves / 2);
};
/** The part that shows which one it is, where one can. */
export const blinks = (attributes: Attributes, endpoints: readonly number[]): number | undefined =>
  endpoints.find((endpoint) => endpoint !== ROOT && at(attributes, endpoint, CLUSTER.identify, 0) !== undefined);
