import { z } from "zod";

import { TOLD_TITLES } from "./cluster-words.js";
import { fromScale, type ClusterField } from "./clusters.js";
import type { DeviceDescription, ManifestSetting, ManifestTool } from "./device-description.js";
import { roomUnitOf } from "./device-manifest.js";
import { deviceKey } from "./device-registry.js";
import { homeKindOfState, isDeviceStateKind } from "./device-states.js";
import { SETTING_LEVELS } from "./device-settings.js";
import { BOARD_SENSOR_SOURCE, homeKindOf, homeQuantityOf, isOtherKind, isReadingKind, type HomeSensorKind } from "./home-sensors.js";
import type { HomeHistoryOf } from "./home-history.js";
import { partSensorId, type Home, type HomePart, type HomeThing } from "./home.js";
import { plainName, type PartAttribute } from "./manifest-parts.js";
import { THING_STATES } from "./things-ipc.js";
import {
  careOf,
  isLeftOut,
  isMeterTrait,
  isThingTrait,
  plainOf,
  THING_TRAITS,
  type SetTrait,
  type ThingCare,
  type ThingTrait,
} from "./things.js";
import { definedOnly } from "./util.js";

/**
 * What a home has, as one list: every board of every device and every thing is an entry, and what one can be read for, set
 * to or told to do is a capability of it. A capability says its data (a yes or no, a number with its unit and bounds, one of
 * several named values) and nothing of what kind of device it is of, so that whoever shows, says or decides something goes
 * by the data alone, and a device of a kind nobody wrote code for is in the list like any other.
 *
 * It is worked out, and never kept: of a device from its description, which names each reading, setting and tool as the rest
 * of Tavi does, and of a thing from what the home holds of it. How careful Tavi is with a capability is carried as each
 * source says it today: a setting's level, a tool's class, a trait's care.
 */

/** Read: a value it says. Set: a value others may choose, which it then holds and says. Do: something it is told to do. */
export const CAPABILITY_SORTS = ["read", "set", "do"] as const;
export type CapabilitySort = (typeof CAPABILITY_SORTS)[number];

/** The form of a value: `choice` is one of `values`, `colour` a hue in degrees with a saturation in percent. */
export const CAPABILITY_TYPES = ["boolean", "integer", "number", "choice", "colour"] as const;
export type CapabilityType = (typeof CAPABILITY_TYPES)[number];

const NAME_MAX = 64;
const TITLE_MAX = 128;
const UNIT_MAX = 32;
/** So many named values a choice has, and so many values a tool takes, at the most. */
const VALUES_MAX = 64;
const FIELDS_MAX = 32;
const name = z.string().min(1).max(NAME_MAX);
const figure = z.number().finite();

/** One value that a `do` takes. `text` is words or a name that no control chooses. */
export const CapabilityFieldSchema = z.strictObject({
  name,
  type: z.enum(["boolean", "integer", "number", "choice", "text"]),
  min: figure.optional(),
  max: figure.optional(),
  unit: z.string().min(1).max(UNIT_MAX).optional(),
  values: z.array(name).max(VALUES_MAX).optional(),
  optional: z.literal(true).optional(),
});
export type CapabilityField = Readonly<z.infer<typeof CapabilityFieldSchema>>;

const CARES = ["free", "once", "each"] as const satisfies readonly ThingCare[];

export const CapabilitySchema = z.strictObject({
  /** What the rest of Tavi calls it: a reading's, a setting's or a tool's name, a trait, or a kind of sensor. Its own of its sort and part. */
  name,
  sort: z.enum(CAPABILITY_SORTS),
  /** The part of its entry that it is of, where the entry has several: an outlet of a strip, a board's second lamp. */
  part: name.optional(),
  /** Absent of a `do`. */
  type: z.enum(CAPABILITY_TYPES).optional(),
  /** What it measures or watches, where its source says: a quantity (`temperatureC`), or what a home calls a state (`door`, `smoke`). */
  of: name.optional(),
  /** What its maker calls it. Somebody else's words. */
  title: z.string().min(1).max(TITLE_MAX).optional(),
  /** What a person calls it, where the home has it under a name of its own: a board's door that is "the back door". */
  called: z.string().min(1).max(TITLE_MAX).optional(),
  /** As UCUM writes it. Bounds, step and default are in this unit, as a person reads them. */
  unit: z.string().min(1).max(UNIT_MAX).optional(),
  min: figure.optional(),
  max: figure.optional(),
  step: figure.positive().optional(),
  default: z.union([figure, z.boolean(), name]).optional(),
  /** Of a `choice`. */
  values: z.array(name).max(VALUES_MAX).optional(),
  /** Of a `do`: what it takes. None: it takes nothing. */
  takes: z.array(CapabilityFieldSchema).max(FIELDS_MAX).optional(),
  /** Where it measures, when that is not where its entry stands. */
  room: z.string().min(1).max(NAME_MAX).optional(),
  /** What it said is kept, so that its day can be shown. */
  remembered: z.literal(true).optional(),
  /** Where the standard has it: a cluster and an element of it, by their numbers. */
  element: z.strictObject({ cluster: z.number().int().nonnegative(), id: z.number().int().nonnegative() }).optional(),
  /** Of a device's setting: who may change it from afar. */
  level: z.enum(SETTING_LEVELS).optional(),
  /** It is in force only once the device has started again. */
  restarts: z.literal(true).optional(),
  /** Of a device's tool: how it runs. */
  class: z.enum(["read", "write", "gesture", "move"]).optional(),
  /** Of a device's tool: it is a person's to start, and no model's. */
  audience: z.literal("person").optional(),
  /** Of a thing's trait: how careful Tavi is before it sets it; and before it switches it off, where that is another matter. */
  care: z.enum(CARES).optional(),
  careOff: z.enum(CARES).optional(),
});
export type Capability = Readonly<z.infer<typeof CapabilitySchema>>;

export const CATALOGUE_ENTRY_KINDS = ["device", "thing", "group"] as const;
const ENTRY_ID_MAX = 256;
export const CAPABILITIES_MAX = 256;
const MEMBERS_MAX = 512;

export const CatalogueEntrySchema = z.strictObject({
  /** A board: `device:<device>` or `device:<device>/<board>`. A thing: its id in the home. A group: `group:` and what makes it one. */
  id: z.string().min(1).max(ENTRY_ID_MAX),
  is: z.enum(CATALOGUE_ENTRY_KINDS),
  /** What a person calls it. */
  name: z.string().min(1).max(TITLE_MAX).optional(),
  /** Its name is its maker's or another system's, and no person wrote it. */
  foreign: z.literal(true).optional(),
  room: z.string().min(1).max(NAME_MAX).optional(),
  /** What it is, in the standard's words where it says them: the types of a board's parts, or the kind of a thing. */
  types: z.array(name).max(CAPABILITIES_MAX),
  capabilities: z.array(CapabilitySchema).max(CAPABILITIES_MAX),
  /** Of a group: the entries that it is. */
  members: z.array(z.string().min(1).max(ENTRY_ID_MAX)).max(MEMBERS_MAX).optional(),
  /** Whether it answers now, where whoever tells of it knows. */
  state: z.enum(THING_STATES).optional(),
});
export type CatalogueEntry = Readonly<z.infer<typeof CatalogueEntrySchema>>;

/** Which capability of which entry. */
export const CapabilityRefSchema = z.strictObject({
  entry: CatalogueEntrySchema.shape.id,
  sort: z.enum(CAPABILITY_SORTS),
  name,
  part: name.optional(),
});
export type CapabilityRef = Readonly<z.infer<typeof CapabilityRefSchema>>;

/** One string a reference, to tell two apart by. */
export const refKey = ({ entry, sort, name: named, part }: CapabilityRef): string => JSON.stringify([entry, sort, part ?? null, named]);
export const refOf = (entry: Pick<CatalogueEntry, "id">, { sort, name: named, part }: Capability): CapabilityRef => ({
  entry: entry.id,
  sort,
  name: named,
  ...definedOnly({ part }),
});
/** The capability that `ref` is of, among `entries`. */
export function capabilityAt(entries: readonly CatalogueEntry[], ref: CapabilityRef): Capability | undefined {
  const key = refKey(ref);
  return entries.find(({ id }) => id === ref.entry)?.capabilities.find((one) => refKey(refOf({ id: ref.entry }, one)) === key);
}

/** A board of a device served by name: `board` is null of a device that is one thing. */
export const deviceEntryId = (deviceId: string, board: string | null): string =>
  `${BOARD_SENSOR_SOURCE}:${deviceId}${board === null ? "" : `/${board}`}`;

/** Whether an id is a device's: a board of it, or a thing that one of its boards measures (`device:<device>/<reading>`), which the id alone does not tell from a board. */
export const isDeviceEntry = (id: string): boolean => id.startsWith(`${BOARD_SENSOR_SOURCE}:`);

/** A home as the catalogue needs it: its rooms, its things, and which kinds of reading it keeps. */
export interface CatalogueHome {
  readonly rooms: readonly Pick<Home["rooms"][number], "id" | "name">[];
  readonly things: readonly HomeThing[];
  readonly history?: Pick<NonNullable<Home["history"]>, "kinds"> | undefined;
}

/** A device as the catalogue needs it: who it is, where it stands, and what each of its boards says of itself. */
export interface CatalogueDevice {
  readonly id: string;
  readonly name: string;
  readonly room?: string | undefined;
  readonly boards: readonly { readonly board: string | null; readonly description: DeviceDescription }[];
}

const elementOf = (path: string): Capability["element"] => {
  const [, cluster, id] = path.split("/").map(Number);
  return cluster === undefined || id === undefined || !Number.isInteger(cluster) || !Number.isInteger(id) ? undefined : { cluster, id };
};
/** The part that an element is of, by its place in the manifest: none of the board itself. */
const partOf = ({ parts }: Pick<DeviceDescription, "parts">, path: string): string | undefined =>
  parts.find(({ number }) => String(number) === path.split("/")[0])?.id;

function settingOf(setting: ManifestSetting): Pick<Capability, "type" | "unit" | "min" | "max" | "step" | "default" | "values"> {
  if (setting.type === "boolean") return { type: "boolean", default: setting.default };
  if (setting.type === "string") return { type: "choice", values: [...setting.values], default: setting.default };
  const { type, min, max, step, unit } = setting;
  return { type, min, max, default: setting.default, ...definedOnly({ step, unit }) };
}

function fieldOf(named: string, { type, min, max, unit, values, optional }: ClusterField): CapabilityField {
  const shown = type === "enum" ? "choice" : type === "list" || type === "text" ? "text" : type;
  return {
    name: named,
    type: shown,
    // Of words, `max` is how long they may be, and no bound of a figure.
    ...(shown === "integer" || shown === "number" ? definedOnly({ min, max, unit }) : {}),
    ...definedOnly({ values: shown === "choice" && values !== undefined ? [...values] : undefined, optional }),
  };
}
const takesOf = ({ takes }: ManifestTool): CapabilityField[] => [...takes].map(([named, field]) => fieldOf(named, field));

/** A value that a board holds and says, which is no reading, no state and no setting of its description: how full its battery is, whether it was muted at its own button. */
function toldOf(
  element: string,
  { word, type, values, min, max, unit, scale }: PartAttribute,
): Pick<Capability, "name" | "title" | "type" | "unit" | "min" | "max" | "values"> | undefined {
  // Called in Tavi's words where it is the standard's, as a setting is.
  const called = { name: word ?? plainName(element.slice(element.indexOf(".") + 1)), ...definedOnly({ title: TOLD_TITLES[element] }) };
  if (type === "boolean") return { ...called, type };
  if (type === "enum") return values === undefined ? undefined : { ...called, type: "choice", values: [...values] };
  // A list and words are for no control to show.
  if (type !== "integer" && type !== "number") return undefined;
  const plain = (value: number | undefined): number | undefined => (value === undefined ? undefined : fromScale(scale, value));
  return {
    ...called,
    type: scale === undefined ? type : "number",
    ...definedOnly({ unit: unit === "1" ? undefined : unit, min: plain(min), max: plain(max) }),
  };
}

/** What one board says it can be read for, set to and told to do. */
function capabilitiesOf(description: DeviceDescription): Capability[] {
  const { readings, events, settings, tools } = description;
  const placed = (path: string): Pick<Capability, "part" | "element"> =>
    definedOnly({ part: partOf(description, path), element: elementOf(path) });
  const states = events.flatMap(({ id, kind, state }) => (state === undefined ? [] : [{ id, kind, path: state.path }]));
  /** What the description has under a name of its own already: by where it is, and by what it is called in its part. */
  const named = new Set([...readings, ...settings, ...states].map(({ path }) => path));
  const called = new Set([...readings, ...states].map(({ id, path }) => JSON.stringify([partOf(description, path) ?? null, id])));
  return [
    ...readings.map(
      ({ id, quantity, title, unit, min, max, step, path }): Capability => ({
        name: id,
        sort: "read",
        type: "number",
        ...placed(path),
        ...definedOnly({ of: quantity === "" ? undefined : quantity, title, unit: unit === "1" ? undefined : unit, min, max, step }),
      }),
    ),
    // One that only happens has nothing to read: it is told of as it comes. What it watches is said as a home says it.
    ...states.map(
      ({ id, kind, path }): Capability => ({
        ...{ name: id, sort: "read", type: "boolean" },
        of: isDeviceStateKind(kind) ? homeKindOfState(kind) : kind,
        ...placed(path),
      }),
    ),
    ...description.parts.flatMap((part) =>
      [...part.attributes].flatMap(([element, attribute]): readonly Capability[] => {
        const told = attribute.fixed === true || named.has(attribute.path) ? undefined : toldOf(element, attribute);
        // A reading or a state of the part that has the name already keeps it.
        return told === undefined || called.has(JSON.stringify([part.id ?? null, told.name]))
          ? []
          : [{ ...told, sort: "read", ...placed(attribute.path) }];
      }),
    ),
    ...settings.map(
      (setting): Capability => ({
        name: setting.id,
        sort: "set",
        ...settingOf(setting),
        ...placed(setting.path),
        level: setting.level,
        ...definedOnly({ title: setting.title, restarts: setting.applies === "restart" ? (true as const) : undefined }),
      }),
    ),
    ...tools.map((tool): Capability => {
      const takes = takesOf(tool);
      return {
        name: tool.name,
        sort: "do",
        title: tool.title,
        class: tool.exec.class,
        ...placed(tool.path),
        ...definedOnly({ takes: takes.length === 0 ? undefined : takes, audience: tool.exec.audience }),
      };
    }),
  ];
}

/** The entries of a device: one for each of its boards. */
export const deviceEntries = ({ id, name: named, room, boards }: CatalogueDevice): readonly CatalogueEntry[] =>
  boards.map(({ board, description }) => ({
    id: deviceEntryId(id, board),
    is: "device",
    name: named,
    ...definedOnly({ room }),
    types: [...new Set(description.parts.flatMap(({ types }) => [...types]))],
    capabilities: capabilitiesOf(description),
  }));

/**
 * A trait as a person reads it (`plainOf`): what form its value has, and its unit. What the standard counts in steps of 254
 * is percent here, and mireds are kelvin.
 */
const TRAIT_FORMS = {
  onOff: { type: "boolean" },
  level: { type: "integer", unit: "%", min: 1, max: 100, step: 1 },
  colorTemp: { type: "integer", unit: "K" },
  color: { type: "colour" },
  power: { type: "number", unit: "W" },
  energy: { type: "number", unit: "kWh" },
  voltage: { type: "number", unit: "V" },
  current: { type: "number", unit: "A" },
  press: { type: "integer", min: 0, max: 255 },
} as const satisfies Readonly<Record<ThingTrait, Pick<Capability, "type" | "unit" | "min" | "max" | "step">>>;

const careful = (thing: HomeThing, trait: SetTrait): Pick<Capability, "care" | "careOff"> => {
  const care = careOf(thing, trait, true);
  const careOff = trait === "onOff" ? careOf(thing, trait, false) : care;
  return { care, ...(careOff === care ? {} : { careOff }) };
};

function traitOf(thing: HomeThing, trait: ThingTrait, { part, mireds }: HomePart): Capability {
  const { cluster, attribute, isSet } = THING_TRAITS[trait];
  // The fewest mireds are the coldest white, and so the most kelvin.
  const [fewest, most] = mireds ?? [];
  const white = trait === "colorTemp" && fewest !== undefined && most !== undefined;
  return {
    name: trait,
    sort: isSet ? "set" : "read",
    ...TRAIT_FORMS[trait],
    ...(white ? { min: plainOf("colorTemp", most), max: plainOf("colorTemp", fewest) } : {}),
    // Of what a thing measures, only what it draws and what it used are kept.
    ...definedOnly({ part, remembered: isMeterTrait(trait) && thing.remember !== undefined ? (true as const) : undefined }),
    element: { cluster, id: attribute },
    ...(isSet ? careful(thing, trait as SetTrait) : {}),
  };
}

function sensedOf(home: Pick<CatalogueHome, "history">, kind: HomeSensorKind, { part, measure }: HomePart): Capability {
  if (!isReadingKind(kind)) return { name: kind, sort: "read", type: "boolean", of: kind, ...definedOnly({ part }) };
  const unit = measure?.unit ?? roomUnitOf(homeQuantityOf(kind));
  return {
    name: kind,
    sort: "read",
    type: "number",
    of: homeQuantityOf(kind),
    ...definedOnly({
      part,
      title: measure?.title,
      unit: unit === "1" ? undefined : unit,
      step: measure === undefined ? undefined : 10 ** -measure.digits,
      remembered: home.history?.kinds.includes(kind) === true ? (true as const) : undefined,
    }),
  };
}

/** One thing of the home, with what each of its parts has. */
export const thingEntry = (home: Pick<CatalogueHome, "history">, thing: HomeThing): CatalogueEntry => ({
  id: thing.id,
  is: "thing",
  ...definedOnly({ name: thing.name, foreign: thing.foreign, room: thing.room }),
  types: [thing.kind],
  capabilities: thing.has.map((part) => (isThingTrait(part.is) ? traitOf(thing, part.is, part) : sensedOf(home, part.is, part))),
});

const stricter = (one: ThingCare | undefined, other: ThingCare | undefined): ThingCare | undefined =>
  one === undefined || other === undefined ? (one ?? other) : CARES.indexOf(one) >= CARES.indexOf(other) ? one : other;

/**
 * What all of `members` can be set to, as the most careful part of them is. A bound that they do not share is none. `stay`:
 * those that a room's "off" leaves on, which its care is not judged by.
 */
function shared(members: readonly CatalogueEntry[], stay: ReadonlySet<string>): Capability[] {
  const sets = (entry: CatalogueEntry | undefined, name?: string): readonly Capability[] =>
    (entry?.capabilities ?? []).filter((one) => one.sort === "set" && (name === undefined || one.name === name));
  // One of several parts, such as a strip of outlets, has a name several times: it is one thing to set all the same.
  return [...new Set(sets(members[0]).map(({ name }) => name))].flatMap((name): readonly Capability[] => {
    const each = members.map((member) => sets(member, name));
    const all = each.flat();
    const [one] = all;
    if (one === undefined || each.some((its) => its.length === 0)) return [];
    const { part: _part, care: _care, careOff: _careOff, min, max, ...form } = one;
    const care = all.map((its) => its.care).reduce(stricter, undefined);
    const turnedOff = members.flatMap((member, at) => (stay.has(member.id) ? [] : (each[at] ?? [])));
    const careOff = turnedOff.length === 0 ? care : turnedOff.map((its) => its.careOff ?? its.care).reduce(stricter, undefined);
    const bounds = all.every((its) => its.min === min && its.max === max) ? { min, max } : {};
    return [{ ...form, ...definedOnly({ ...bounds, care, careOff: careOff === care ? undefined : careOff }) }];
  });
}

/**
 * The things that are one to say: those of a kind in a room, as "the lights of the kitchen", and those of them that a person
 * gave one name, as the three bulbs of a ceiling light. A group has what all its members can be set to.
 */
function groupsOf(
  home: Pick<CatalogueHome, "rooms">,
  things: readonly HomeThing[],
  entries: ReadonlyMap<string, CatalogueEntry>,
): readonly CatalogueEntry[] {
  const places = new Map(home.rooms.map((room) => [room.name, room.id]));
  const groups = new Map<string, { readonly room: string; readonly kind: string; readonly named?: string; readonly ids: string[] }>();
  const put = (id: string, room: string, kind: string, named: string | undefined, thing: string): void => {
    const group = groups.get(id) ?? { room, kind, ...definedOnly({ named }), ids: [] };
    group.ids.push(thing);
    groups.set(id, group);
  };
  for (const { id, kind, room, name: named, foreign } of things) {
    const place = room === undefined ? undefined : places.get(room);
    if (room === undefined || place === undefined || !entries.has(id)) continue;
    put(`group:${place}/${kind}`, room, kind, undefined, id);
    if (named !== undefined && foreign !== true) put(`group:${place}/${kind}/${deviceKey(named)}`, room, kind, named, id);
  }
  const stay = new Set(things.filter((thing) => isLeftOut(thing, "onOff", false)).map(({ id }) => id));
  const made = [...groups].flatMap(([id, { room, kind, named, ids }]): readonly CatalogueEntry[] => {
    const members = ids.flatMap((one) => entries.get(one) ?? []);
    // What goes by a name is one thing, which "off" turns off whatever it holds.
    const capabilities = shared(members, named === undefined ? stay : new Set());
    if (members.length < 2 || capabilities.length === 0) return [];
    return [{ id, is: "group", room, types: [kind], capabilities, members: ids, ...definedOnly({ name: named }) }];
  });
  // Several of one name that are all of their kind in the room are the room's group already.
  const known = new Set<string>();
  return made.filter(({ members = [], name: named }) => {
    const key = JSON.stringify([...members].sort());
    if (named !== undefined && known.has(key)) return false;
    known.add(key);
    return true;
  });
}

/**
 * What a board measures or watches that a home has as a thing of its own: which board, and which capability of it. What other
 * firmware measured under that name is not it: a number is the thing's kind, and in its unit where Tavi has no word for the
 * kind; a yes or no is anything a home watches, since a person may say of a door that it is a window.
 */
function boardReading(
  { id, has }: HomeThing,
  boards: ReadonlyMap<string, CatalogueEntry>,
): { readonly board: CatalogueEntry; readonly capability: Capability } | undefined {
  const cut = id.lastIndexOf("/");
  if (!isDeviceEntry(id) || cut < 0) return undefined;
  const board = boards.get(id.slice(0, cut));
  const reading = id.slice(cut + 1);
  const isIt = ({ type, of, unit }: Capability): boolean =>
    has.some(({ is, measure }) => {
      if (!isReadingKind(is)) return !isThingTrait(is) && type === "boolean";
      const said = measure?.unit === "1" ? undefined : measure?.unit;
      return type === "number" && of !== undefined && is === homeKindOf(of) && (!isOtherKind(is) || said === unit);
    });
  const capability = board?.capabilities.find((one) => one.sort === "read" && one.name === reading && isIt(one));
  return board === undefined || capability === undefined ? undefined : { board, capability };
}

/**
 * The reference of what a thing of the home has under `name`, among the entries of whoever asks: a capability of its own
 * entry, or, of what a board measures or watches that the home placed as a thing of its own, the board's, since the
 * catalogue has that once. Undefined where `entries` have no such capability, as of a thing that whoever asks is not shown.
 */
export function refOfThing(entries: readonly CatalogueEntry[], thing: HomeThing, name: string, part?: string): CapabilityRef | undefined {
  const own = entries.find((entry) => entry.is === "thing" && entry.id === thing.id);
  if (own !== undefined) {
    const capability = own.capabilities.find((one) => one.name === name && (part === undefined || one.part === part));
    return capability === undefined ? undefined : refOf(own, capability);
  }
  const at = boardReading(thing, new Map(entries.flatMap((entry) => (entry.is === "device" ? [[entry.id, entry] as const] : []))));
  return at === undefined ? undefined : refOf(at.board, at.capability);
}

/**
 * Whether what a home keeps of a capability is a course of its own figure, of which a day can be drawn. Not of one that is
 * not remembered, and not of a counter: what is kept of it is what was drawn while it went on.
 */
export function hasCourse(entry: CatalogueEntry, { remembered, name }: Pick<Capability, "remembered" | "name">): boolean {
  if (remembered !== true) return false;
  if (entry.is === "device") return true;
  return entry.is === "thing" && (isReadingKind(name) || (isMeterTrait(name) && name !== "energy"));
}

/**
 * The series that a home keeps of a capability it remembers: of a thing's own reading and of what it draws, its own; of what
 * a board measures and the home placed, that of the placed thing. Nothing of one that has no course of its own.
 */
export function seriesOf(entries: readonly CatalogueEntry[], things: readonly HomeThing[], ref: CapabilityRef): HomeHistoryOf | undefined {
  const entry = entries.find(({ id }) => id === ref.entry);
  const capability = entry === undefined ? undefined : capabilityAt([entry], ref);
  if (entry === undefined || capability === undefined || !hasCourse(entry, capability)) return undefined;
  if (entry.is === "thing") {
    const { name, part } = capability;
    return isReadingKind(name) || isMeterTrait(name) ? { sensor: partSensorId(entry.id, part), is: name } : undefined;
  }
  const boards = new Map([[entry.id, entry]]);
  for (const thing of things) {
    if (boardReading(thing, boards)?.capability !== capability) continue;
    const reading = thing.has.find(({ is }) => isReadingKind(is));
    return reading === undefined || !isReadingKind(reading.is)
      ? undefined
      : { sensor: partSensorId(thing.id, reading.part), is: reading.is };
  }
  return undefined;
}

/**
 * All that a home has. What a board measures or watches and the home has placed is one capability, the board's: it says where
 * the home has it when that is another room than the board's, whether it is remembered, and what a person calls it.
 */
export function catalogueOf({
  home,
  devices,
}: {
  readonly home: CatalogueHome;
  readonly devices: readonly CatalogueDevice[];
}): readonly CatalogueEntry[] {
  const boards = new Map(devices.flatMap(deviceEntries).map((entry) => [entry.id, entry]));
  const things: HomeThing[] = [];
  for (const thing of home.things) {
    const at = boardReading(thing, boards);
    if (at === undefined) {
      // One that goes by a board's own id would be taken for the board.
      if (!boards.has(thing.id)) things.push(thing);
      continue;
    }
    const { board, capability } = at;
    const watched = thing.has.find(({ is }) => !isReadingKind(is) && !isThingTrait(is))?.is;
    const remembered = thing.has.some(({ is }) => isReadingKind(is) && home.history?.kinds.includes(is) === true);
    const placed: Capability = {
      ...capability,
      ...definedOnly({
        // What a person said it is: a door, or a window.
        of: watched ?? capability.of,
        room: thing.room === board.room ? undefined : thing.room,
        remembered: remembered ? (true as const) : undefined,
        called: thing.name,
      }),
    };
    boards.set(board.id, { ...board, capabilities: board.capabilities.map((one) => (one === capability ? placed : one)) });
  }
  const own = new Map(things.map((thing) => [thing.id, thingEntry(home, thing)]));
  return [...boards.values(), ...own.values(), ...groupsOf(home, things, own)];
}

/**
 * Whether a capability of `entry` is a member's too: of a thing what it can be set to, and what it senses, since what the home
 * draws is the admins', as in their list of things.
 */
export const isMembers = ({ is }: Pick<CatalogueEntry, "is">, { name: named, sort }: Pick<Capability, "name" | "sort">): boolean =>
  is !== "thing" || sort === "set" || !isThingTrait(named);

/** What of the catalogue is looked at: a room, one entry, or given capabilities. Nothing: all of it. */
export interface CatalogueLook {
  readonly room?: string | undefined;
  readonly entry?: string | undefined;
  readonly refs?: readonly CapabilityRef[] | undefined;
}

/**
 * The entries that `look` asks for. Of a room: what stands in it, without what it measures somewhere else, and what a board
 * that stands elsewhere measures in it. Of given capabilities: their entries, with those capabilities alone.
 */
export function lookedAt(entries: readonly CatalogueEntry[], { room, entry, refs }: CatalogueLook): readonly CatalogueEntry[] {
  const wanted = refs === undefined ? undefined : new Set(refs.map(refKey));
  return entries.flatMap((one): readonly CatalogueEntry[] => {
    if (entry !== undefined && one.id !== entry) return [];
    const isIn = room === undefined || one.room === room;
    const capabilities = one.capabilities.filter(
      (capability) =>
        (room === undefined || (capability.room ?? one.room) === room) &&
        (wanted === undefined || wanted.has(refKey(refOf(one, capability)))),
    );
    // A group of a room is of it though it can be set to nothing that was asked for; a board elsewhere is of it by what it measures there.
    if (capabilities.length === 0 && (wanted !== undefined || !isIn)) return [];
    return [capabilities.length === one.capabilities.length ? one : { ...one, capabilities }];
  });
}

/** A value as a person reads and sets it, in the unit its capability says: a yes or no, a figure, one of its words, or a colour. */
export const CapabilityValueSchema = z.union([
  z.boolean(),
  z.number(),
  z.string().min(1).max(NAME_MAX),
  z.strictObject({ hue: z.number(), saturation: z.number() }),
]);
export type CapabilityValue = z.infer<typeof CapabilityValueSchema>;

/** The most capabilities that are read at once. */
export const READ_AT_ONCE = 256;
/** The most whose day is asked for at once. */
export const DAYS_AT_ONCE = 32;

/** What is asked of the catalogue. */
export const CataloguePayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("look"),
    room: z.string().min(1).max(NAME_MAX).optional(),
    entry: CatalogueEntrySchema.shape.id.optional(),
    refs: z.array(CapabilityRefSchema).min(1).max(CAPABILITIES_MAX).optional(),
  }),
  /** How given capabilities are now. */
  z.strictObject({ action: z.literal("read"), refs: z.array(CapabilityRefSchema).min(1).max(READ_AT_ONCE) }),
  /** The last 24 hours of given capabilities, as the home remembers them. */
  z.strictObject({ action: z.literal("day"), refs: z.array(CapabilityRefSchema).min(1).max(DAYS_AT_ONCE) }),
  /** Sets one to a value, as a person does at a control. */
  z.strictObject({ action: z.literal("do"), ref: CapabilityRefSchema, value: CapabilityValueSchema }),
]);
export type CataloguePayload = z.infer<typeof CataloguePayloadSchema>;
