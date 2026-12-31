import { z } from "zod";

import { canonicalJson } from "./canonical-json.js";
import { OWN_CLUSTERS_MAX, PART_TAGS, QUANTITY_FORM, UNIT_FORM, type PartTag } from "./clusters.js";
import { SETTING_LEVELS } from "./device-settings.js";
import {
  DEVICE_KINDS,
  LinkNameSchema,
  MANIFEST_CALL_MAX_MS,
  MANIFEST_COUNTS,
  MANIFEST_MAX_BYTES,
  MANIFEST_STRING_MAX,
  ManifestPartIdSchema,
} from "./link-manifest.js";
import { describeManifest, type DeviceDescription } from "./device-description.js";
import { Refused, resolveParts } from "./manifest-parts.js";
import { ENV_QUANTITIES } from "./sensor-kinds.js";
import { shownText } from "./shown-text.js";
import { isRecord } from "./util.js";

/**
 * A device's manifest: what a model of device is and what it is made of, written by its maker and the same on every unit
 * of that model at one firmware version. It has the shape of the standard for home devices: a list of parts, each of one
 * or more types, whose clusters (`clusters.ts`) say what there is to read, to set and to call.
 *
 * Nothing in it is a household's: no name or place a person gave it, no network, no server, no credential, no language.
 * Those are given when a device joins and are kept apart from it (`MANIFEST_HOUSEHOLD_FIELDS` are refused by name).
 *
 * It is sent, hashed and pinned as bytes: the canonical form of RFC 8785 (`canonicalJson`), whose SHA-256 is its digest.
 * What builds a firmware computes both; a board sends the bytes it was given and never makes the form itself, and
 * `readDeviceManifest` refuses anything else.
 *
 * It is read strictly, but for anything under `ext`, which is passed over and never shown to a model.
 */

export const MANIFEST_VERSION = 2;
/** The standard whose types and clusters it names, and which of its versions. */
export const MANIFEST_MODEL = "matter";
export const MANIFEST_REVISION = "1.6.1";
/** The lengths of its texts, in characters (code points). */
export const MANIFEST_TEXT = { about: 240, description: 200, title: 40 } as const;

type Path = readonly PropertyKey[];
/** Invisible and bidirectional characters are taken out wherever a manifest's texts are shown. */
const title = shownText(MANIFEST_TEXT.title);
const says = shownText(MANIFEST_TEXT.description);
/** An id the maker gives a stage or a value: a reviewed name, never a sentence. */
const id = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);
/** The name of an element: `ShowReading`. As a plain name (`show_reading`) it fits what a model's tool may be called. */
const elementName = z.string().regex(/^[A-Z][A-Za-z0-9]{0,23}$/);
const design = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const listOf = <Item extends z.ZodType>(item: Item, most: number) => z.array(item).min(1).max(most);
/** A unit as UCUM writes it (`Cel`, `%`, `m/s2`, `[degF]`): its characters, and none that could open a tag. */
export const UnitSchema = z.string().regex(new RegExp(UNIT_FORM));
/** One of `ENV_QUANTITIES` where one fits; else a name in the same form. */
export const QuantitySchema = z.string().regex(new RegExp(QUANTITY_FORM));

/** What the thing is. Everything but `model` is optional, and none of it is a source of capability. */
export const ManifestDeviceSchema = z.strictObject({
  /** The design's id. */
  model: design,
  /** What its maker calls it; a server makes a first handle from it. */
  title: title.optional(),
  /** Who made it, as they say: shown to a person, never trusted. */
  maker: title.optional(),
  board: design.optional(),
  firmware: z
    .string()
    .regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/)
    .optional(),
});

const scalar = z.union([z.number(), z.boolean(), z.string().min(1).max(MANIFEST_TEXT.about)]);
/** What an element is, for good; or, of one that can be set, or of what a command takes, how far it goes. */
const elementIs = z.union([
  scalar,
  listOf(scalar, MANIFEST_COUNTS.values),
  z.strictObject({
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().positive().optional(),
    default: scalar.optional(),
  }),
]);
export type ManifestElementIs = z.infer<typeof elementIs>;
/** `Cluster.Element`, or `Cluster.Command.Field`. */
const elementPath = z.string().regex(/^[A-Z][A-Za-z0-9]{0,47}(\.[A-Z][A-Za-z0-9]{0,31}){1,2}$/);
const body = {
  /** What it is: types of the standard's, Tavi's as `Tavi.Measure`, and the board's own clusters as `Own.Billboard`. */
  types: listOf(z.string().regex(/^(Tavi\.|Own\.)?[A-Z][A-Za-z0-9]{0,31}$/), 8).optional(),
  /** What it has of what is optional, or of a cluster that none of its types has. */
  has: listOf(elementPath, MANIFEST_COUNTS.elements).optional(),
  /** To say what an element is is to say that it is there. */
  is: z
    .record(elementPath, elementIs)
    .refine((all) => Object.keys(all).length <= MANIFEST_COUNTS.elements, { message: `at most ${String(MANIFEST_COUNTS.elements)} keys` })
    .optional(),
};

/** One part. Its number on the wire is its place, from 1. */
export const ManifestPartSchema = z.strictObject({
  id: ManifestPartIdSchema,
  /** What a person calls it, where its type does not say. */
  title: title.optional(),
  /** What there is to know before it is used, which its type cannot say: how much it pumps in a second, how long it rests. */
  says: says.optional(),
  tags: listOf(z.enum(Object.keys(PART_TAGS) as [PartTag, ...PartTag[]]), 1).optional(),
  ...body,
  types: listOf(z.string().regex(/^(Tavi\.|Own\.)?[A-Z][A-Za-z0-9]{0,31}$/), 8),
});

/** A string held to one set of characters, repeated: a pattern a server can run on any input. */
const setPattern = z.string().regex(/^\^\[(?:(?:a-z|A-Z|0-9|[ _.,:+])+-?|-)\](?:\+|\*|\{[0-9]{1,3}(?:,[0-9]{0,3})?\})\$$/);
const integer = { min: z.number().int().optional(), max: z.number().int().optional(), unit: UnitSchema.optional() };
const number = { min: z.number().optional(), max: z.number().optional(), unit: UnitSchema.optional() };
/** What a command of the board's own takes: a few typed values. */
export const OwnFieldSchema = z.discriminatedUnion("type", [
  z.strictObject({ id: elementName, optional: z.literal(true).optional(), type: z.literal("integer"), ...integer }),
  z.strictObject({ id: elementName, optional: z.literal(true).optional(), type: z.literal("number"), ...number }),
  z.strictObject({ id: elementName, optional: z.literal(true).optional(), type: z.literal("boolean") }),
  z.strictObject({
    ...{ id: elementName, optional: z.literal(true).optional(), type: z.literal("enum") },
    values: listOf(LinkNameSchema, MANIFEST_COUNTS.ids),
  }),
  z.strictObject({
    ...{ id: elementName, optional: z.literal(true).optional(), type: z.literal("text") },
    max: z.number().int().min(1).max(MANIFEST_STRING_MAX),
    pattern: setPattern.optional(),
    /** One of what this list of the same cluster holds now, and no other words. */
    from: elementName.optional(),
  }),
]);
/** What it answers: a number, a yes or no, or one of a list. */
const OwnAnswerSchema = z.discriminatedUnion("type", [
  z.strictObject({ id: elementName, type: z.literal("integer"), unit: UnitSchema.optional() }),
  z.strictObject({ id: elementName, type: z.literal("number"), unit: UnitSchema.optional() }),
  z.strictObject({ id: elementName, type: z.literal("boolean") }),
  z.strictObject({ id: elementName, type: z.literal("enum"), values: listOf(LinkNameSchema, MANIFEST_COUNTS.ids) }),
]);
/** Something that only this board does. One that does not say `again` is not to be repeated blindly. */
export const OwnCommandSchema = z.strictObject({
  id: elementName,
  title: title.optional(),
  says,
  /** `gesture`: a bounded movement in place. `move`: any other. */
  does: z.enum(["read", "write", "gesture", "move"]),
  again: z.literal(true).optional(),
  /** Whether a call under way can be cancelled. */
  cancel: z.literal(true).optional(),
  maxMs: z.number().int().min(100).max(MANIFEST_CALL_MAX_MS).optional(),
  /** The stages it may say it is at. */
  stages: listOf(id, MANIFEST_COUNTS.stages).optional(),
  /** Never offered to a model. */
  audience: z.literal("person").optional(),
  fields: listOf(OwnFieldSchema, MANIFEST_COUNTS.properties).optional(),
  answers: listOf(OwnAnswerSchema, MANIFEST_COUNTS.properties).optional(),
});
const setting = { id: elementName, title, level: z.enum(SETTING_LEVELS), applies: z.literal("restart").optional() };
/** A value that others may choose, with its range and its default and never free text; or a list that the device fills while it is connected. */
export const OwnAttributeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...{ ...setting, type: z.literal("integer"), min: z.number().int(), max: z.number().int() },
    ...{ step: z.number().int().positive().optional(), default: z.number().int(), unit: UnitSchema.optional() },
  }),
  z.strictObject({
    ...{ ...setting, type: z.literal("number"), min: z.number(), max: z.number() },
    ...{ step: z.number().positive().optional(), default: z.number(), unit: UnitSchema.optional() },
  }),
  z.strictObject({ ...setting, type: z.literal("boolean"), default: z.boolean() }),
  z.strictObject({ ...setting, type: z.literal("enum"), values: listOf(id, MANIFEST_COUNTS.values), default: id }),
  z.strictObject({
    ...{ id: elementName, title: title.optional(), type: z.literal("list") },
    max: z.number().int().min(1).max(MANIFEST_COUNTS.entries),
  }),
]);
/** A cluster of the board's own, numbered in the order written, as the elements in it are. */
export const OwnClusterSchema = z.strictObject({
  id: elementName,
  title: title.optional(),
  attributes: listOf(OwnAttributeSchema, MANIFEST_COUNTS.settings).optional(),
  commands: listOf(OwnCommandSchema, MANIFEST_COUNTS.tools).optional(),
});

/** What a rule that a manifest suggests may do. */
export const MANIFEST_SUGGESTED_ACTS = ["ask", "tell", "say", "show", "stop"] as const;
/**
 * A part of its own that something happens at, by its id, one thing to do then, and what kind of device to do it at. It has no
 * words and names no device: both are the household's. One that names nothing that happens is passed over.
 */
const ManifestSuggestionSchema = z.strictObject({
  on: ManifestPartIdSchema,
  do: z.enum(MANIFEST_SUGGESTED_ACTS),
  to: z.enum(DEVICE_KINDS).optional(),
});

/** A manifest as its bytes say it, before its types are looked up. */
export const ManifestShapeSchema = z.strictObject({
  manifest: z.literal(MANIFEST_VERSION),
  model: z.literal(MANIFEST_MODEL),
  revision: z.literal(MANIFEST_REVISION),
  device: ManifestDeviceSchema,
  /** One sentence on what the thing is or does, for a model and a person. Never where it is. */
  about: shownText(MANIFEST_TEXT.about).optional(),
  /** What the board itself is and has: part 0. */
  ...body,
  parts: listOf(ManifestPartSchema, MANIFEST_COUNTS.parts).optional(),
  clusters: listOf(OwnClusterSchema, OWN_CLUSTERS_MAX).optional(),
  /** What its maker would have it set off by itself: a person who agrees makes a rule of it, with a device of theirs. */
  suggests: listOf(ManifestSuggestionSchema, MANIFEST_COUNTS.suggests).optional(),
  /** Anything else, under names of its maker's choosing. Passed over. */
  ext: z.record(z.string(), z.unknown()).optional(),
});
export type ManifestShape = Readonly<z.infer<typeof ManifestShapeSchema>>;
export type ManifestPart = NonNullable<ManifestShape["parts"]>[number];
export type OwnCluster = NonNullable<ManifestShape["clusters"]>[number];

export type DeviceManifest = ManifestShape;
type Described =
  | { readonly ok: true; readonly description: DeviceDescription }
  | { readonly ok: false; readonly at: Path; readonly why: string };
/** What it says of its device, every type, element and value in it held to the clusters. */
function described(manifest: DeviceManifest): Described {
  try {
    return { ok: true, description: describeManifest(manifest, resolveParts(manifest)) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, at: error.at, why: error.message };
    throw error;
  }
}
export const MANIFEST_CLUSTERS_MESSAGE =
  "each type, element and value is one that the clusters know, and none that a type must have is missing";
/** The same shape with all of that held to it. Marked pure: a bundle that reads no manifest leaves out it and the clusters. */
export const DeviceManifestSchema = /* @__PURE__ */ ManifestShapeSchema.refine(
  (manifest) => described(manifest).ok,
  MANIFEST_CLUSTERS_MESSAGE,
);

/** Whether a reading's quantity is one the server already keeps for a room. */
export const isRoomQuantity = (quantity: string): quantity is (typeof ENV_QUANTITIES)[number] =>
  (ENV_QUANTITIES as readonly string[]).includes(quantity);

/** How UCUM, or a maker in a hurry, writes the one unit that each of a room's quantities is kept in. */
const ROOM_UNITS: Readonly<Record<(typeof ENV_QUANTITIES)[number], readonly string[]>> = {
  temperatureC: ["Cel"],
  humidityPct: ["%"],
  illuminanceLux: ["lx"],
  co2Ppm: ["[ppm]", "ppm"],
  airQualityIndex: ["1"],
  noiseDb: ["dB", "dB[SPL]", "dBA", "dB(A)"],
  pressureHpa: ["hPa", "mbar"],
};
/** The unit that one of a room's quantities is kept in, as UCUM writes it; nothing for a quantity that is none of them. */
export const roomUnitOf = (quantity: string): string | undefined => (isRoomQuantity(quantity) ? ROOM_UNITS[quantity][0] : undefined);
/** Whether a figure in `unit` is one of `quantity` as it stands: 70 in `[degF]` is not 70 °C. */
export const isRoomUnit = (quantity: (typeof ENV_QUANTITIES)[number], unit: string): boolean => ROOM_UNITS[quantity].includes(unit);

/** A figure of a maker's own as anybody is told it: to four digits that count, and with no unit where UCUM writes `1`. */
export function makersFigure(value: number, unit: string | undefined): { readonly value: number; readonly unit?: string } {
  const figure = Math.abs(value) >= 1_000 ? Math.round(value) : Number(value.toPrecision(4));
  return { value: figure, ...(unit === undefined || unit === "" || unit === "1" ? {} : { unit }) };
}

/**
 * What a household gives a device and a manifest never holds: what it is called and where it is, its network, its
 * server and what proves it to it, its languages and its clock. Refused by name anywhere a manifest has a field, `ext`
 * included, where nothing else would. A key is compared in lower case with every
 * character but `a` to `z` and `0` to `9` left out.
 */
export const MANIFEST_HOUSEHOLD_FIELDS = [
  "handle",
  "name",
  "alias",
  "aliases",
  "area",
  "areas",
  "room",
  "rooms",
  "place",
  "places",
  "location",
  "latitude",
  "longitude",
  "address",
  "household",
  "owner",
  "network",
  "networks",
  "wifi",
  "server",
  "serverurl",
  "hub",
  "huburl",
  "host",
  "hostname",
  "url",
  "ip",
  "cert",
  "certs",
  "certificate",
  "certificates",
  "apikey",
  "pair",
  "setupcode",
  "peers",
  "language",
  "languages",
  "lang",
  "locale",
  "timezone",
  "tz",
] as const;
/** Refused as a part of a longer key too (`wifiPassword`): what opens a household's network or server. */
export const MANIFEST_HOUSEHOLD_WORDS = ["ssid", "psk", "password", "passphrase", "secret", "credential", "token"] as const;
const HOUSEHOLD: ReadonlySet<string> = new Set(MANIFEST_HOUSEHOLD_FIELDS);
function isHouseholdKey(key: string): boolean {
  const plain = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return HOUSEHOLD.has(plain) || MANIFEST_HOUSEHOLD_WORDS.some((word) => plain.includes(word));
}

const pointer = (path: readonly PropertyKey[]): string =>
  path.map((step) => `/${String(step).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/**
 * Where the first key is that `bad` says is one, as a JSON pointer: first in the order of the canonical bytes, whose
 * keys are sorted by UTF-16 code units (JavaScript's own order puts whole numbers first).
 */
function findKey(node: unknown, bad: (key: string, path: Path) => boolean, path: Path = []): string | undefined {
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries()) {
      const found = findKey(item, bad, [...path, index]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(node)) return undefined;
  for (const key of Object.keys(node).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (bad(key, path)) return pointer([...path, key]);
    const found = findKey(node[key], bad, [...path, key]);
    if (found !== undefined) return found;
  }
  return undefined;
}
/** Whether the object at `path` is the values of the board's or of a part's elements. */
const isValues = (path: Path): boolean => (path.length === 1 || (path.length === 3 && path[0] === "parts")) && path.at(-1) === "is";
/** The first field of a household's. An element's name under `is` is one of the clusters', which are looked up. */
const householdField = (manifest: unknown): string | undefined =>
  findKey(manifest, (key, path) => (isValues(path) && /^[A-Z][A-Za-z0-9]*\./.test(key) ? false : isHouseholdKey(key)));

type Issue = z.core.$ZodIssue;
/** What is wrong, and where: inside a union, in the one of its shapes that the value is nearest to. */
function innermost(issue: Issue): { readonly path: Path; readonly why: string } {
  if (issue.code === "invalid_union") {
    const [nearest] = issue.errors
      .filter((branch) => !branch.some(({ path }) => path[0] === "type"))
      .sort((one, other) => one.length - other.length);
    const [inner] = nearest ?? [];
    if (inner !== undefined) {
      const found = innermost(inner);
      return { path: [...issue.path, ...found.path], why: found.why };
    }
  }
  return { path: issue.path, why: issue.message };
}

/**
 * Why a manifest is refused: longer than `MANIFEST_MAX_BYTES`; not a JSON object in UTF-8, or nested past `MANIFEST_MAX_DEPTH`; not in its
 * canonical form; of a version this server does not read; holding a household's field; or against the schema or what the clusters say.
 */
export const MANIFEST_ERRORS = ["too-large", "malformed", "not-canonical", "version", "household", "invalid"] as const;
export type ManifestErrorCode = (typeof MANIFEST_ERRORS)[number];
export type ReadDeviceManifest =
  | { readonly ok: true; readonly manifest: DeviceManifest; readonly description: DeviceDescription }
  /** `at`: where, as a JSON pointer, for `household` and `invalid`; `why`: the first thing wrong there. */
  | { readonly ok: false; readonly error: ManifestErrorCode; readonly at?: string; readonly why?: string };

/** How deep a manifest nests at most, `ext` included. */
export const MANIFEST_MAX_DEPTH = 32;

/** How deep the objects and arrays of a JSON text nest, read without recursion. */
function depthOf(json: string): number {
  let depth = 0;
  let deepest = 0;
  for (const [mark] of json.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}]/g)) {
    if (mark === "[" || mark === "{") deepest = Math.max(deepest, (depth += 1));
    else if (mark === "]" || mark === "}") depth -= 1;
  }
  return deepest;
}

/** A manifest as it was sent. The checks run in the order of `MANIFEST_ERRORS`, and the first that fails is the answer. */
export function readDeviceManifest(bytes: Uint8Array): ReadDeviceManifest {
  if (bytes.byteLength > MANIFEST_MAX_BYTES) return { ok: false, error: "too-large" };
  let sent: string;
  let value: unknown;
  let canonical: string;
  try {
    sent = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (depthOf(sent) > MANIFEST_MAX_DEPTH) return { ok: false, error: "malformed" };
    value = JSON.parse(sent);
    canonical = canonicalJson(value);
  } catch {
    return { ok: false, error: "malformed" };
  }
  // Half of a surrogate pair is no character: JSON can spell one and RFC 8785 has no form for it.
  if (!isRecord(value) || /(?<!\\)(?:\\\\)*\\ud[89a-f]/i.test(canonical)) return { ok: false, error: "malformed" };
  if (canonical !== sent) return { ok: false, error: "not-canonical" };
  if (value["manifest"] !== MANIFEST_VERSION) return { ok: false, error: "version" };
  const household = householdField(value);
  if (household !== undefined) return { ok: false, error: "household", at: household };
  // JavaScript's own word: a parsed record drops it without saying so, and another language's would not.
  const reserved = findKey(value, (key) => key === "__proto__");
  if (reserved !== undefined) return { ok: false, error: "invalid", at: reserved, why: "no key is __proto__" };
  const shape = ManifestShapeSchema.safeParse(value);
  if (!shape.success) {
    const [issue] = shape.error.issues;
    const { path, why } = issue === undefined ? { path: [], why: "" } : innermost(issue);
    return { ok: false, error: "invalid", at: pointer(path), why };
  }
  const says = described(shape.data);
  if (!says.ok) return { ok: false, error: "invalid", at: pointer(says.at), why: says.why };
  return { ok: true, manifest: shape.data, description: says.description };
}
