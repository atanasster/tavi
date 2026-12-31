import {
  CLUSTERS,
  clusterPath,
  isClusterName,
  OWN_CLUSTER_FIRST,
  OWN_TYPE_PREFIX,
  PART_TYPES,
  type Cluster,
  type ClusterAttribute,
  type ClusterCommand,
  type ClusterField,
  type ClusterValue,
  type PartTag,
} from "./clusters.js";
import { definedOnly } from "./util.js";
import type { ManifestElementIs, ManifestPart, ManifestShape, OwnCluster } from "./device-manifest.js";

/**
 * What each part of a manifest has, by the clusters of its types: every attribute, command and event with its path on the
 * wire, its limits and its fixed value. A type or an element that there is none of, a value that does not fit and one that
 * is missing refuse the manifest, with the place and the reason.
 */

/** A value that a manifest gives, or a default. */
type Fixed = number | boolean | string | readonly (number | boolean | string)[];
export interface PartAttribute extends ClusterAttribute {
  readonly path: string;
  /** What it is for good, of one that is not sent. */
  readonly is?: Fixed;
  readonly title?: string;
  /** It changes only once the device has started again. */
  readonly restarts?: true;
}
export interface PartField extends ClusterField {
  /** What its words are held to. */
  readonly pattern?: string;
}
export interface PartCommand extends Omit<ClusterCommand, "fields"> {
  readonly path: string;
  readonly title?: string;
  readonly says?: string;
  readonly stages?: readonly string[];
  readonly audience?: "person";
  readonly fields: ReadonlyMap<string, PartField>;
  readonly answers?: ReadonlyMap<string, ClusterField>;
}
export interface PartEvent {
  readonly path: string;
  readonly fields: ReadonlyMap<string, ClusterField>;
}
/** A part, its elements by `Cluster.Element`. The board itself is the first, with the number 0 and no id. */
export interface ResolvedPart {
  readonly number: number;
  readonly id: string | undefined;
  readonly title: string | undefined;
  readonly says: string | undefined;
  readonly tag: PartTag | undefined;
  readonly types: ReadonlySet<string>;
  readonly attributes: ReadonlyMap<string, PartAttribute>;
  readonly commands: ReadonlyMap<string, PartCommand>;
  readonly events: ReadonlyMap<string, PartEvent>;
}
type Path = readonly PropertyKey[];
/** Thrown while a manifest is read, and by nothing else: the first thing that is wrong ends the reading. */
export class Refused extends Error {
  readonly at: Path;
  constructor(at: Path, why: string) {
    super(why);
    this.at = at;
  }
}

/** `ShowReading` as a plain name: `show_reading`. */
export const plainName = (name: string): string => name.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, "_").toLowerCase();

const isWithin = (value: number, { min, max }: Pick<ClusterValue, "min" | "max">): boolean =>
  (min === undefined || value >= min) && (max === undefined || value <= max);
/** Whether one value is one of `form`, a list's own aside. */
function isOne(form: ClusterValue, type: ClusterValue["type"] | NonNullable<ClusterValue["of"]>, value: unknown): boolean {
  switch (type) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value) && isWithin(value as number, form);
    case "number":
      return typeof value === "number" && isWithin(value, form);
    case "enum":
      return typeof value === "string" && form.values?.includes(value) === true;
    case "text":
      return (
        typeof value === "string" &&
        Array.from(value).length <= (form.max ?? Number.POSITIVE_INFINITY) &&
        !/[\u0000-\u001f\u007f-\u009f]/.test(value) &&
        (form.form === undefined || new RegExp(form.form).test(value))
      );
    default:
      return false;
  }
}
export const isValueOf = (form: ClusterValue, value: unknown): boolean =>
  form.type === "list"
    ? Array.isArray(value) &&
      value.every((one) => isOne(form, form.of ?? "entry", one)) &&
      (form.of !== "enum" || new Set(value).size === value.length)
    : isOne(form, form.type, value);
/** What a value has to be, for whoever wrote another. */
export function wantedOf({ type, values, min, max, of, form }: ClusterValue): string {
  const range = min === undefined && max === undefined ? "" : ` from ${String(min ?? "any")} to ${String(max ?? "any")}`;
  if (type === "enum") return `one of ${(values ?? []).join(", ")}`;
  if (type === "list") return of === "enum" ? `a list of ${(values ?? []).join(", ")}, each once` : `a list of whole numbers${range}`;
  if (type === "text") return `${form === undefined ? "words" : "a word of its form"}, of at most ${String(max)} characters`;
  return { boolean: "true or false", integer: `a whole number${range}`, number: `a number${range}` }[type];
}

/** What there is for good and what is left to say, of one that a manifest gives a range or a default of its own. */
function narrowed(form: ClusterAttribute | ClusterField, is: ManifestElementIs, at: Path, name: string): ClusterAttribute | ClusterField {
  if (typeof is !== "object" || Array.isArray(is)) throw new Refused(at, `${name} is set or filled in: say its min, max, step or default`);
  const { min = form.min, max = form.max, step = form.step } = is;
  const usual = is.default ?? ("default" in form ? form.default : undefined);
  if (form.type !== "integer" && form.type !== "number" && (is.min ?? is.max ?? is.step) !== undefined)
    throw new Refused(at, `${name} has no range`);
  for (const limit of [is.min, is.max])
    if (limit !== undefined && !isValueOf(form, limit)) throw new Refused(at, `${name} takes ${wantedOf(form)}`);
  if (min !== undefined && max !== undefined && min > max) throw new Refused(at, "a least value is not above its greatest");
  const next = {
    ...form,
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(step === undefined ? {} : { step }),
  };
  if (is.default !== undefined && !("level" in form)) throw new Refused(at, `${name} has no default`);
  if (usual === undefined) return next;
  if (!isValueOf(next, usual)) throw new Refused(at, `the default of ${name} is not ${wantedOf(next)}`);
  return { ...next, default: usual as number | boolean | string };
}

type Own = Cluster & { readonly from: OwnCluster };
/** A cluster of the board's own, in the form of the others. */
function ownCluster(from: OwnCluster, index: number): Own {
  return {
    id: OWN_CLUSTER_FIRST + index,
    from,
    attributes: Object.fromEntries(
      (from.attributes ?? []).map((one, id): readonly [string, ClusterAttribute] => [
        one.id,
        one.type === "list"
          ? { id, type: "list", of: "entry", max: one.max }
          : (({ title: _title, applies: _applies, ...form }) => ({ ...definedOnly(form), id, word: plainName(one.id) }))(one),
      ]),
    ),
    commands: Object.fromEntries(
      (from.commands ?? []).map((one, id): readonly [string, ClusterCommand] => [
        one.id,
        {
          ...{ id, word: plainName(one.id), does: one.does },
          ...(one.again === undefined ? {} : { again: one.again }),
          ...(one.cancel === undefined ? {} : { cancel: one.cancel }),
          ...(one.maxMs === undefined ? {} : { maxMs: one.maxMs }),
          fields: Object.fromEntries(
            (one.fields ?? []).map((field, at) => [field.id, { ...definedOnly(field), id: at, word: plainName(field.id) }]),
          ),
        },
      ]),
    ),
  };
}
/** What only a command of the board's own says. */
function ownWords({ from }: Own, name: string): Pick<PartCommand, "title" | "says" | "stages" | "audience" | "answers"> {
  const command = from.commands?.find((one) => one.id === name);
  if (command === undefined) return {};
  const { title, says, stages, audience, answers } = command;
  return {
    says,
    ...(title === undefined ? {} : { title }),
    ...(stages === undefined ? {} : { stages }),
    ...(audience === undefined ? {} : { audience }),
    ...(answers === undefined
      ? {}
      : { answers: new Map(answers.map((answer, id) => [answer.id, { ...definedOnly(answer), id, word: plainName(answer.id) }])) }),
  };
}

type Body = Pick<ManifestShape, "types" | "has" | "is">;
interface PartMade {
  readonly attributes: Map<string, PartAttribute>;
  readonly commands: Map<string, PartCommand>;
  readonly events: Map<string, PartEvent>;
}

function bodyOf(
  body: Body,
  number: number,
  at: Path,
  own: ReadonlyMap<string, Own>,
  always: readonly string[],
): PartMade & { readonly types: Set<string> } {
  const made: PartMade = { attributes: new Map(), commands: new Map(), events: new Map() };
  const clusterOf = (name: string): Cluster | undefined => own.get(name) ?? (isClusterName(name) ? CLUSTERS[name] : undefined);
  /** Puts an element in, if its cluster has one of that name. */
  const put = (cluster: Cluster, inCluster: string, element: string): boolean => {
    const name = `${inCluster}.${element}`;
    const path = (id: number): string => clusterPath(number, cluster.id, id);
    const mine = own.get(inCluster);
    const attribute = cluster.attributes?.[element];
    if (attribute !== undefined) {
      const said = mine?.from.attributes?.find((one) => one.id === element);
      made.attributes.set(name, {
        ...attribute,
        path: path(attribute.id),
        ...(attribute.fixed === true && attribute.default !== undefined ? { is: attribute.default } : {}),
        ...(said?.title === undefined ? {} : { title: said.title }),
        ...(said !== undefined && "applies" in said && said.applies === "restart" ? { restarts: true as const } : {}),
      });
      return true;
    }
    const command = cluster.commands?.[element];
    if (command !== undefined) {
      const words = mine === undefined ? {} : ownWords(mine, element);
      made.commands.set(name, { ...command, ...words, path: path(command.id), fields: new Map(Object.entries(command.fields ?? {})) });
      return true;
    }
    const event = cluster.events?.[element];
    if (event !== undefined) made.events.set(name, { path: path(event.id), fields: new Map(Object.entries(event.fields ?? {})) });
    return event !== undefined;
  };
  const has = (name: string): boolean => made.attributes.has(name) || made.commands.has(name) || made.events.has(name);

  const types = new Set<string>();
  const needs = new Set<string>();
  const add = (cluster: string): void => {
    const its = clusterOf(cluster);
    if (its === undefined || needs.has(cluster)) return;
    needs.add(cluster);
    for (const elements of [its.attributes, its.commands, its.events])
      for (const [element, { optional }] of Object.entries(elements ?? {}) as [string, { readonly optional?: true }][])
        if (optional !== true) put(its, cluster, element);
  };
  for (const cluster of always) add(cluster);
  for (const [index, type] of (body.types ?? []).entries()) {
    const where = [...at, "types", index];
    if (types.has(type)) throw new Refused(where, "each type is there once");
    types.add(type);
    if (type.startsWith(OWN_TYPE_PREFIX)) {
      const name = type.slice(OWN_TYPE_PREFIX.length);
      if (!own.has(name)) throw new Refused(where, `the manifest has no cluster ${name} of its own`);
      add(name);
      continue;
    }
    const known = PART_TYPES.get(type);
    if (known === undefined) throw new Refused(where, `there is no type ${type}`);
    for (const cluster of known.clusters) add(cluster);
  }

  for (const [index, name] of (body.has ?? []).entries()) {
    const where = [...at, "has", index];
    const [cluster = "", element = "", more] = name.split(".");
    const its = clusterOf(cluster);
    if (its === undefined || more !== undefined || (!has(name) && !put(its, cluster, element)))
      throw new Refused(where, `there is no ${name}`);
    if ((body.has ?? []).indexOf(name) !== index) throw new Refused(where, "each element is there once");
    if (made.attributes.get(name)?.fixed === true && made.attributes.get(name)?.is === undefined && body.is?.[name] === undefined)
      throw new Refused(where, `${name} is given under is, with its value`);
  }
  for (const [name, is] of Object.entries(body.is ?? {})) {
    const where = [...at, "is", name];
    const [cluster = "", element = "", field] = name.split(".");
    const its = clusterOf(cluster);
    const whole = `${cluster}.${element}`;
    if (its === undefined || (!has(whole) && !put(its, cluster, element))) throw new Refused(where, `there is no ${name}`);
    if (field !== undefined) {
      const command = made.commands.get(whole);
      const form = command?.fields.get(field);
      if (command === undefined || form === undefined) throw new Refused(where, `there is no ${name}`);
      made.commands.set(whole, { ...command, fields: new Map([...command.fields, [field, narrowed(form, is, where, name)]]) });
      continue;
    }
    const attribute = made.attributes.get(whole);
    if (attribute === undefined) throw new Refused(where, `${name} has nothing to be said of it: name it under has`);
    if (attribute.fixed === true) {
      if (!isValueOf(attribute, is)) throw new Refused(where, `${name} is ${wantedOf(attribute)}`);
      made.attributes.set(whole, { ...attribute, is: is as Fixed });
      continue;
    }
    if (attribute.level === undefined) throw new Refused(where, `${name} is what the device says, not its manifest: name it under has`);
    made.attributes.set(whole, { ...attribute, ...narrowed(attribute, is, where, name) });
  }

  for (const [name, { fixed, optional, is }] of made.attributes)
    if (fixed === true && optional !== true && is === undefined && needs.has(name.split(".")[0] ?? ""))
      throw new Refused(at, `${name} is missing`);
  for (const type of types) {
    const { oneOf } = PART_TYPES.get(type) ?? {};
    if (oneOf !== undefined && !oneOf.some(has)) throw new Refused(at, `${type} has one of ${oneOf.join(", ")}`);
  }
  return { ...made, types };
}

/** Where a board measures, by its attribute. */
export const MEASURED = {
  "TemperatureMeasurement.MeasuredValue": { word: "temperature", quantity: "temperatureC" },
  "RelativeHumidityMeasurement.MeasuredValue": { word: "humidity", quantity: "humidityPct" },
  "IlluminanceMeasurement.MeasuredValue": { word: "light", quantity: "illuminanceLux" },
  "PressureMeasurement.MeasuredValue": { word: "pressure", quantity: "pressureHpa" },
  "CarbonDioxideConcentrationMeasurement.MeasuredValue": { word: "co2", quantity: "co2Ppm" },
  "SoilMeasurement.SoilMoistureMeasuredValue": { word: "soil", quantity: "soilMoisturePct", title: "Soil moisture" },
  "ElectricalPowerMeasurement.ActivePower": { word: "power", quantity: "powerW", title: "Power" },
  "ElectricalEnergyMeasurement.CumulativeEnergyImported": { word: "energy", quantity: "energyKwh", title: "Energy used" },
} as const satisfies Readonly<Record<string, { readonly word: string; readonly quantity: string; readonly title?: string }>>;
/** What a part measures, by its attributes. */
export const measuresOf = ({ attributes }: Pick<ResolvedPart, "attributes">): readonly string[] =>
  [...attributes.keys()].filter((name) => name === "Measure.Value" || Object.hasOwn(MEASURED, name));

/** What a device has one of: a server hears it, answers on it and draws on it as one. */
const ONCE = { "Hearing.Trigger": "hears", "Speech.Duplex": "speaks", "Screen.Width": "shows", "Pages.Fills": "has pages" } as const;

/** What no part can say alone. */
function checkTogether(parts: readonly ResolvedPart[], manifest: ManifestShape, own: ReadonlyMap<string, Own>): void {
  const [board] = parts;
  const placeOf = ({ number }: ResolvedPart): Path => (number === 0 ? [] : ["parts", number - 1]);
  const ids = new Set<string>();
  for (const part of parts) {
    const at = placeOf(part);
    if (part.id !== undefined && ids.has(part.id)) throw new Refused([...at, "id"], "no two parts have one id");
    if (part.id !== undefined) ids.add(part.id);
    const measures = measuresOf(part);
    for (const name of measures) {
      const cluster = name.split(".")[0] ?? "";
      const [least, most] = (cluster === "Measure" ? ["Min", "Max"] : ["MinMeasuredValue", "MaxMeasuredValue"]).map(
        (end) => part.attributes.get(`${cluster}.${end}`)?.is,
      );
      if (typeof least === "number" && typeof most === "number" && least > most)
        throw new Refused([...at, "is"], `${name} has its least value above its greatest`);
    }
    if (part.types.has("Tavi.Sampler") && measures.length === 0) throw new Refused(at, "a sampler is beside a measurement");
    if (part.attributes.has("Sampling.Offset") && measures.length !== 1)
      throw new Refused(at, "a correction is of one measurement: give each a part of its own");
    const by = part.attributes.get("Sampling.With")?.is;
    if (by !== undefined && parts.find(({ id }) => id === by)?.attributes.has("Sampling.Every") !== true)
      throw new Refused([...at, "is", "Sampling.With"], "it names a part that has Sampling.Every");
    const within = part.attributes.get("Sampling.Within")?.is;
    if (Array.isArray(within) && (within.length !== 2 || within[0] > within[1]))
      throw new Refused([...at, "is", "Sampling.Within"], "it is the least and the most seconds between two reports");
    const sizes = part.attributes.get("Screen.Sizes")?.is;
    if (Array.isArray(sizes) && sizes.length % 3 !== 0)
      throw new Refused([...at, "is", "Screen.Sizes"], "each size is its height, its lines and its columns");
    if (part.types.has("ContactSensor") !== (part.tag !== undefined))
      throw new Refused([...at, "tags"], "a contact sensor, and nothing else, is tagged Door or Window");
    for (const [name, { fields }] of part.commands)
      for (const [field, { from }] of fields)
        if (from !== undefined && part.attributes.get(`${name.split(".")[0] ?? ""}.${from}`)?.type !== "list")
          throw new Refused(at, `${name}.${field} is from ${from}, which this part has no list of`);
    // While it is away nobody would hear it, and nobody would be told so.
    if (board?.attributes.get("Board.Reach")?.is === "comes" && (part.types.has("WaterLeakDetector") || part.types.has("SmokeCoAlarm")))
      throw new Refused(at, "a device that comes and goes has no leak, smoke or carbon monoxide sensor");
  }
  for (const [name, does] of Object.entries(ONCE)) {
    const [, second] = parts.filter(({ attributes }) => attributes.has(name));
    if (second !== undefined) throw new Refused(placeOf(second), `a device has one part that ${does}`);
  }
  for (const [index, { id }] of (manifest.clusters ?? []).entries()) {
    const at = ["clusters", index, "id"];
    if (isClusterName(id)) throw new Refused(at, `there is a cluster ${id} already`);
    if ([...own.keys()].indexOf(id) !== index) throw new Refused(at, "no two clusters have one id");
    if (!parts.some(({ types }) => types.has(`${OWN_TYPE_PREFIX}${id}`))) throw new Refused(at, "no part has it");
  }
}

/** Names in a cluster of the board's own that come twice, or that are at odds with themselves. */
function checkOwn({ attributes = [], commands = [] }: OwnCluster, index: number): void {
  const at = ["clusters", index];
  const names = new Set<string>();
  for (const [list, all] of Object.entries({ attributes, commands }))
    for (const [place, { id }] of all.entries()) {
      if (names.has(plainName(id))) throw new Refused([...at, list, place, "id"], "no two elements of a cluster have one name");
      names.add(plainName(id));
    }
  for (const [place, one] of attributes.entries()) {
    const where = [...at, "attributes", place];
    if (one.type === "list") continue;
    if ("min" in one && one.min > one.max) throw new Refused(where, "a least value is not above its greatest");
    if ("values" in one && new Set(one.values).size !== one.values.length)
      throw new Refused([...where, "values"], "each value is there once");
    const form = definedOnly(one);
    if (!isValueOf(form, one.default)) throw new Refused([...where, "default"], `it is not ${wantedOf(form)}`);
  }
  for (const [place, { fields = [], answers = [], stages = [] }] of commands.entries()) {
    const where = [...at, "commands", place];
    for (const [list, all] of Object.entries({ fields, answers }))
      for (const [nth, one] of all.entries()) {
        if (all.findIndex((other) => plainName(other.id) === plainName(one.id)) !== nth)
          throw new Refused([...where, list, nth, "id"], "each name is there once");
        if ("values" in one && one.values !== undefined && new Set(one.values).size !== one.values.length)
          throw new Refused([...where, list, nth, "values"], "each value is there once");
      }
    if (new Set(stages).size !== stages.length) throw new Refused([...where, "stages"], "each stage is there once");
    for (const [nth, field] of fields.entries()) {
      if ("min" in field && field.min !== undefined && field.max !== undefined && field.min > field.max)
        throw new Refused([...where, "fields", nth], "a least value is not above its greatest");
      const [, least, most] = /\{(\d+),(\d+)\}\$$/.exec("pattern" in field ? (field.pattern ?? "") : "") ?? [];
      if (least !== undefined && most !== undefined && Number(least) > Number(most))
        throw new Refused([...where, "fields", nth, "pattern"], "a least value is not above its greatest");
    }
  }
}

/** The board, then its parts in their order. Throws `Refused` at the first thing that the clusters do not know, or do not allow. */
export function resolveParts(manifest: ManifestShape): readonly ResolvedPart[] {
  for (const [index, cluster] of (manifest.clusters ?? []).entries()) checkOwn(cluster, index);
  const own = new Map((manifest.clusters ?? []).map((cluster, index) => [cluster.id, ownCluster(cluster, index)]));
  const board: Partial<ManifestPart> = definedOnly({ types: manifest.types, has: manifest.has, is: manifest.is });
  const parts = [board, ...(manifest.parts ?? [])].map(
    (body, number): ResolvedPart => ({
      ...{ number, id: body.id, title: body.title, says: body.says, tag: body.tags?.[0] },
      ...bodyOf(body, number, number === 0 ? [] : ["parts", number - 1], own, number === 0 ? ["Board", "GeneralDiagnostics"] : []),
    }),
  );
  checkTogether(parts, manifest, own);
  return parts;
}
