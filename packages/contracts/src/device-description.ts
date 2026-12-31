import { VOLUME_TITLE, COMMAND_WORDS, OFFSET_TITLE, OFFSET_TITLES, SETTING_TITLES } from "./cluster-words.js";
import { fromScale, type ClusterField, type ClusterScale } from "./clusters.js";
import type { SettingLevel } from "./device-settings.js";
import type { DeviceReach, DeviceStateKind } from "./device-states.js";
import type { DisplayCapabilities } from "./display.js";
import type { FaultLevel } from "./device-faults.js";
import type { DeviceManifest } from "./device-manifest.js";
import { LinkNameSchema, MANIFEST_CALL_DEFAULT_MS, MANIFEST_CALL_MAX_MS, MANIFEST_COUNTS } from "./link-manifest.js";
import { MEASURED, measuresOf, plainName, Refused, type PartAttribute, type PartCommand, type ResolvedPart } from "./manifest-parts.js";
import type { MotionLimits } from "./motion-protocol.js";
import type { SensorKind } from "./sensor-kinds.js";
import { definedOnly } from "./util.js";

/**
 * A device as the rest of Tavi goes by it, worked out of its manifest and the clusters: what it hears, shows and measures,
 * its settings and its tools, each under one plain name (`volume`, `water`) with its path on the wire. A chat, a rule, a
 * permit and a page go by those names and know nothing of numbers.
 *
 * Two parts that would have one name have their part's id before it: `left_brightness`.
 */

/** How a device answers a person: it speaks, it shows, it is typed to, or it has no answer of its own. */
export type DeviceChannel = "speech" | "screen" | "text" | "none";

/** What of a manifest its maker wrote in words, at its place there, a JSON pointer. */
export interface MakersText {
  readonly pointer: string;
  readonly text: string;
  /** A token, such as a unit or a model's id, and no sentence. */
  readonly token?: true;
}
interface Placed {
  /** The object in the manifest that its maker's words for it are in, a JSON pointer. */
  readonly at: string;
}

export interface DeviceCapabilities {
  readonly hears?: {
    /** The part that hears. */
    readonly id: string;
    readonly mics: number;
    readonly rateHz: number;
    readonly trigger: "push" | "wake" | "open";
    readonly echo: "board" | "none";
    /** The wake word that it hears itself. */
    readonly word?: string;
    /** It says whether it is muted, by a switch of its own. */
    readonly mutes?: true;
  };
  readonly speaks?: { readonly id: string; readonly rateHz: number; readonly duplex: "half" | "full" };
  /** Its screen, as a screen declares itself, and what becomes of text that does not fit. */
  readonly shows?: DisplayCapabilities & { readonly id: string; readonly overflow?: "truncate" | "page" | "scroll"; readonly draws?: true };
  /** What it is told to draw, where it draws pages. */
  readonly pages?: { readonly fills: readonly string[]; readonly holds?: number };
  /** It shows cards that ask, and reminders. */
  readonly cards?: true;
  readonly clock?: true;
  readonly sees?: readonly DeviceCamera[];
  /** Each part that moves: a base that an arm stands on is two. */
  readonly moves?: readonly DeviceMotion[];
  readonly inputs?: readonly DeviceInput[];
  /** Lights that say what the device is doing; `confirm`: one of them says a person's yes is waited for. */
  readonly lights?: { readonly confirm: boolean };
  readonly power?: { readonly source: "battery" | "mains" | "usb"; readonly gauge?: true };
  readonly reach?: DeviceReach;
  /** Radars, range finders, floor sensors and motion units, whose samples it sends. */
  readonly senses?: readonly DeviceSense[];
  /** How many boards on a cable it carries the lines of. */
  readonly carries?: number;
}
export interface DeviceCamera {
  readonly id: string;
  readonly facing?: "front" | "back" | "up" | "down";
  readonly fovDeg?: number;
  readonly rotation?: 0 | 90 | 180 | 270;
  readonly maxEdge?: number;
  readonly privacyShutter?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
}
export interface DeviceMotion {
  readonly id: string;
  readonly kind: "head" | "base" | "arm";
  /** The built-in goals it takes; an arm has none and is moved by tools. */
  readonly goals: readonly ("look_at" | "turn" | "move")[];
  readonly limits?: Partial<MotionLimits>;
  readonly stopMs?: number;
  readonly detectsPeople?: boolean;
  readonly warnS?: number;
  /** Its controller's own lines are carried to it. */
  readonly lines?: true;
}
/** A button. */
export interface DeviceInput {
  readonly id: string;
  /** It is held to talk. */
  readonly talks?: true;
  /** It is meant to answer an approval. Whether it may is the server's to say. */
  readonly approves?: true;
}
export interface DeviceSense {
  readonly id: string;
  readonly family: "presence" | "range" | "floor" | "motion";
  readonly rateHz?: number;
  readonly bearingDeg?: number;
  readonly pitchDeg?: number;
  readonly fieldDeg?: number;
}

/** A number it measures. With no `everyS` it is stale a minute after it came. */
export interface ManifestReading extends Placed {
  readonly id: string;
  /** One of `ENV_QUANTITIES` where one fits; else a name in the same form. */
  readonly quantity: string;
  readonly title?: string;
  readonly unit: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** The least and the most time between two reports; `setting` says how long it is now, in seconds. */
  readonly everyS?: { readonly min: number; readonly max: number; readonly setting?: string };
  /** The setting that is added to what its sensor says before the device sends it. */
  readonly correctedBy?: string;
  /** The tool that measures it now. */
  readonly refreshedBy?: string;
  readonly path: string;
  readonly scale?: ClusterScale;
}
/** Something it reports that happened, or a sensor of its own that says a state and no number. */
export interface ManifestEvent {
  readonly id: string;
  readonly kind: DeviceStateKind | SensorKind;
  /** Of a sensor that says a state: where it is, and which values mean that it is so. */
  readonly state?: { readonly path: string; readonly on: readonly (number | boolean)[] };
}
interface SettingBase extends Placed {
  readonly id: string;
  readonly title?: string;
  /** Who may change it over the wire: nobody, for `safety` and `private`. A server may raise it and never lower it. */
  readonly level: SettingLevel;
  readonly applies?: "restart";
  readonly path: string;
  readonly scale?: ClusterScale;
}
/** A value others may choose, with its range and its default. Never free text. */
export type ManifestSetting =
  | (SettingBase & {
      readonly type: "integer" | "number";
      readonly min: number;
      readonly max: number;
      readonly step?: number;
      readonly default: number;
      readonly unit?: string;
    })
  | (SettingBase & { readonly type: "boolean"; readonly default: boolean })
  | (SettingBase & { readonly type: "string"; readonly values: readonly string[]; readonly default: string });

/** One thing a tool takes. */
export type ManifestProperty =
  | { readonly type: "integer" | "number"; readonly minimum?: number; readonly maximum?: number; readonly unit?: string }
  | { readonly type: "boolean" }
  | { readonly type: "string"; readonly enum: readonly string[] }
  | { readonly type: "string"; readonly maxLength: number; readonly pattern?: string }
  | { readonly type: "string"; readonly from: string };
export interface ManifestTool extends Placed {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** What it takes: a flat object of a few typed values, a small subset of JSON Schema. */
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, ManifestProperty>>;
    readonly required?: readonly string[];
  };
  readonly annotations: { readonly readOnlyHint: boolean; readonly idempotentHint: boolean };
  /** How it runs, which its schema cannot say. */
  readonly exec: {
    readonly class: "read" | "write" | "gesture" | "move";
    /** The part it is of: one mover at a time for each. */
    readonly part?: string;
    readonly maxMs: number;
    readonly cancel?: true;
    readonly audience?: "person";
    readonly stages?: readonly string[];
  };
  readonly path: string;
  /** What it takes and what it answers, by their plain names, as the wire has them. */
  readonly takes: ReadonlyMap<string, ClusterField>;
  readonly answers: ReadonlyMap<string, ClusterField>;
}
/** A list the device fills while it is connected (its poses, its rooms). */
export interface ManifestCatalog extends Placed {
  readonly id: string;
  readonly title?: string;
  readonly max: number;
  readonly path: string;
}
/** A list the device keeps codes of its faults in. */
export interface ManifestFaultList extends Placed {
  readonly id: string;
  readonly title: string;
  /** How much a new code in it matters, until a person says otherwise. */
  readonly level: FaultLevel;
  readonly about?: string;
  readonly path: string;
}

export interface DeviceDescription {
  readonly device: DeviceManifest["device"];
  readonly about?: string;
  readonly channel?: DeviceChannel;
  readonly capabilities: DeviceCapabilities;
  readonly readings: readonly ManifestReading[];
  readonly events: readonly ManifestEvent[];
  readonly settings: readonly ManifestSetting[];
  readonly tools: readonly ManifestTool[];
  readonly catalogs: readonly ManifestCatalog[];
  readonly faults: readonly ManifestFaultList[];
  readonly suggests: NonNullable<DeviceManifest["suggests"]>;
  /** All that its maker wrote in words. */
  readonly texts: readonly MakersText[];
  /** Its parts, whose elements the wire goes by. */
  readonly parts: readonly ResolvedPart[];
}

/** A part's id as a word of a longer name. */
const inName = (id: string | undefined): string => (id ?? "board").replace(/-/g, "_");
const pointerOf = ({ number }: ResolvedPart): string => (number === 0 ? "" : `/parts/${String(number - 1)}`);

/** Gives each its name, with its part's id before it where another part has one of that name. */
function named<Item>(items: readonly { readonly part: ResolvedPart; readonly word: string; readonly item: Item }[]) {
  const count = new Map<string, number>();
  for (const { word } of items) count.set(word, (count.get(word) ?? 0) + 1);
  return items.map(({ part, word, item }) => ({
    part,
    item,
    name: (count.get(word) ?? 0) > 1 ? `${inName(part.id)}_${word}` : word,
    shared: (count.get(word) ?? 0) > 1,
  }));
}
type FixedOf = (name: string) => unknown;
const fixedOf =
  ({ attributes }: ResolvedPart): FixedOf =>
  (name) =>
    attributes.get(name)?.is;
const asNumber = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const asText = <Text extends string>(value: unknown): Text | undefined => (typeof value === "string" ? (value as Text) : undefined);
const asList = <Item>(value: unknown): readonly Item[] => (Array.isArray(value) ? (value as Item[]) : []);
const isTrue = (value: unknown): true | undefined => (value === true ? true : undefined);

function powerOf({ attributes }: ResolvedPart): DeviceCapabilities["power"] {
  const has = (name: string): boolean => attributes.has(`PowerSource.${name}`);
  if (has("BatPercentRemaining")) return { source: "battery", gauge: true };
  if (has("BatVoltage")) return { source: "battery" };
  return { source: attributes.get("PowerSource.WiredCurrentType")?.is === "AC" ? "mains" : "usb" };
}
function screenOf(part: ResolvedPart, id: string): NonNullable<DeviceCapabilities["shows"]> {
  const is = fixedOf(part);
  const sizes = asList<number>(is("Screen.Sizes"));
  const grid = { lines: Number(is("Screen.Lines")), columns: Number(is("Screen.Columns")) };
  return {
    id,
    catalog: [...asList<DisplayCapabilities["catalog"][number]>(is("Screen.Shows"))],
    face: asText<DisplayCapabilities["face"]>(is("Screen.Face")) ?? "none",
    width: Number(is("Screen.Width")),
    height: Number(is("Screen.Height")),
    shape: asText<DisplayCapabilities["shape"]>(is("Screen.Shape")) ?? "rect",
    color: asText<DisplayCapabilities["color"]>(is("Screen.Colour")) ?? "mono",
    update: asText<DisplayCapabilities["update"]>(is("Screen.Update")) ?? "fast",
    pointer: asText<DisplayCapabilities["pointer"]>(is("Screen.Pointer")) ?? "none",
    buttons: Number(is("Screen.Buttons")),
    text: {
      scripts: [...asList<DisplayCapabilities["text"]["scripts"][number]>(is("Screen.Scripts"))],
      ...grid,
      ...(sizes.length === 0
        ? {}
        : {
            sizes: Array.from({ length: sizes.length / 3 }, (_, at) => {
              const [px = 0, lines = 0, columns = 0] = sizes.slice(3 * at, 3 * at + 3);
              return { px, lines, columns };
            }),
          }),
    },
    ...definedOnly({
      widthMm: asNumber(is("Screen.WidthMm")),
      mouthShapes: isTrue(is("Screen.MouthShapes")),
      preferences: isTrue(is("Screen.TakesPrefs")),
      overflow: asText<"truncate" | "page" | "scroll">(is("Screen.Overflow")),
      draws: isTrue(is("Screen.Draws")),
    }),
  };
}
function cameraOf(part: ResolvedPart, id: string): DeviceCamera {
  const is = fixedOf(part);
  return {
    id,
    ...definedOnly({
      facing: asText<NonNullable<DeviceCamera["facing"]>>(is("Look.Facing")),
      fovDeg: asNumber(is("Look.FovDeg")),
      rotation: asNumber(is("Look.Rotation")) as DeviceCamera["rotation"],
      maxEdge: asNumber(is("Look.MaxEdge")),
      privacyShutter: isTrue(is("Look.Shutter")),
      width: asNumber(is("Look.Width")),
      height: asNumber(is("Look.Height")),
      fps: asNumber(is("Look.Fps")),
    }),
  };
}
function motionOf(part: ResolvedPart, id: string): DeviceMotion {
  const is = fixedOf(part);
  const limits = definedOnly({
    panDeg: asNumber(is("Move.PanDeg")),
    tiltDeg: asNumber(is("Move.TiltDeg")),
    turnDeg: asNumber(is("Move.TurnDeg")),
    moveCm: asNumber(is("Move.MoveCm")),
  });
  return {
    id,
    kind: asText<DeviceMotion["kind"]>(is("Move.Kind")) ?? "arm",
    goals: asList<DeviceMotion["goals"][number]>(is("Move.Goals")),
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
    ...definedOnly({
      stopMs: asNumber(is("Move.StopMs")),
      detectsPeople: isTrue(is("Move.DetectsPeople")),
      warnS: asNumber(is("Move.WarnS")),
      lines: isTrue(is("Move.Lines")),
    }),
  };
}

/** What the parts are, a feature each: the first of those that a device has one of. */
function capabilitiesOf(parts: readonly ResolvedPart[]): DeviceCapabilities {
  const withOne = (name: string): readonly ResolvedPart[] => parts.filter(({ attributes }) => attributes.has(name));
  const idOf = ({ id }: ResolvedPart): string => id ?? "board";
  const [board] = parts;
  const [ear] = withOne("Hearing.Trigger");
  const [mouth] = withOne("Speech.Duplex");
  const [screen] = withOne("Screen.Width");
  const [pages] = parts.filter(({ types }) => types.has("Tavi.Pages"));
  const movers = withOne("Move.Kind");
  const lights = withOne("Cue.Follows").filter(({ attributes }) => attributes.get("Cue.Follows")?.is === true);
  // One with a cable and a battery is a device that can run empty.
  const supplies = parts.filter(({ attributes }) => [...attributes.keys()].some((name) => name.startsWith("PowerSource."))).map(powerOf);
  const power = supplies.find((supply) => supply?.source === "battery") ?? supplies[0];
  const cameras = parts.filter(({ commands }) => commands.has("Look.Look"));
  const inputs = parts.filter(({ events }) => events.has("Switch.InitialPress"));
  const senses = withOne("Sensing.Family");
  const mode = asText<DeviceReach["mode"]>(board?.attributes.get("Board.Reach")?.is) ?? "always";
  const idle = asNumber(board?.attributes.get("IcdManagement.IdleModeDuration")?.is);
  return definedOnly({
    hears:
      ear === undefined
        ? undefined
        : {
            id: idOf(ear),
            mics: Number(fixedOf(ear)("Hearing.Mics")),
            rateHz: Number(fixedOf(ear)("Hearing.RateHz")),
            trigger: asText<"push" | "wake" | "open">(fixedOf(ear)("Hearing.Trigger")) ?? "open",
            echo: asText<"board" | "none">(fixedOf(ear)("Hearing.Echo")) ?? "none",
            ...definedOnly({
              word: asText(fixedOf(ear)("Hearing.Word")),
              mutes: ear.attributes.has("Hearing.Muted") ? (true as const) : undefined,
            }),
          },
    speaks:
      mouth === undefined
        ? undefined
        : {
            id: idOf(mouth),
            rateHz: Number(fixedOf(mouth)("Speech.RateHz")),
            duplex: asText<"half" | "full">(fixedOf(mouth)("Speech.Duplex")) ?? "half",
          },
    shows: screen === undefined ? undefined : screenOf(screen, idOf(screen)),
    pages:
      pages === undefined
        ? undefined
        : {
            fills: asList<string>(fixedOf(pages)("Pages.Fills")),
            ...definedOnly({ holds: asNumber(fixedOf(pages)("Pages.Holds")) }),
          },
    cards: parts.some(({ commands }) => commands.has("Messages.PresentMessagesRequest")) ? (true as const) : undefined,
    clock: parts.some(({ commands }) => commands.has("TimeSynchronization.SetUtcTime")) ? (true as const) : undefined,
    sees: cameras.length === 0 ? undefined : cameras.map((part) => cameraOf(part, idOf(part))),
    moves: movers.length === 0 ? undefined : movers.map((part) => motionOf(part, idOf(part))),
    inputs:
      inputs.length === 0
        ? undefined
        : inputs.map((part) => ({
            id: idOf(part),
            ...definedOnly({ talks: isTrue(fixedOf(part)("Button.Talks")), approves: isTrue(fixedOf(part)("Button.Approves")) }),
          })),
    lights: lights.length === 0 ? undefined : { confirm: lights.some((part) => fixedOf(part)("Cue.Confirms") === true) },
    power,
    reach: mode === "always" ? undefined : { mode, ...(idle === undefined ? {} : { wakes: { everyS: idle } }) },
    senses:
      senses.length === 0
        ? undefined
        : senses.map((part) => ({
            id: idOf(part),
            family: asText<DeviceSense["family"]>(fixedOf(part)("Sensing.Family")) ?? "presence",
            ...definedOnly({
              rateHz: asNumber(fixedOf(part)("Sensing.RateHz")),
              bearingDeg: asNumber(fixedOf(part)("Sensing.BearingDeg")),
              pitchDeg: asNumber(fixedOf(part)("Sensing.PitchDeg")),
              fieldDeg: asNumber(fixedOf(part)("Sensing.FieldDeg")),
            }),
          })),
    carries: asNumber(board?.attributes.get("Board.Carries")?.is),
  });
}

/** What of a sensor's readings is told as having happened, by the family it is of. */
export const SENSE_KINDS = {
  presence: ["presence.entered", "presence.left"],
  range: ["range.distance"],
  floor: ["range.cliff"],
  motion: ["motion.fall", "motion.pickup", "motion.tap", "motion.tilt"],
} as const satisfies Readonly<Record<DeviceSense["family"], readonly SensorKind[]>>;
const HAPPENS = {
  "Hearing.Heard": "audio.event",
  "Hearing.Direction": "audio.direction",
  "Look.Objects": "visual.objects",
  "Look.SceneChanged": "visual.scene_changed",
} as const satisfies Readonly<Record<string, SensorKind>>;

function eventsOf(parts: readonly ResolvedPart[]): readonly ManifestEvent[] {
  return parts.flatMap((part) => {
    const { attributes, events, types, tag } = part;
    const id = part.id ?? "board";
    const found: ManifestEvent[] = [];
    const contact = attributes.get("BooleanState.StateValue");
    // The standard's true is closed, or wet: a person is told that a door is open.
    if (contact !== undefined)
      found.push(
        types.has("WaterLeakDetector")
          ? { id, kind: "safety.water", state: { path: contact.path, on: [true] } }
          : { id, kind: tag === "Window" ? "contact.window" : "contact.door", state: { path: contact.path, on: [false] } },
      );
    const smoke = attributes.get("SmokeCoAlarm.SmokeState");
    const co = attributes.get("SmokeCoAlarm.CoState");
    if (smoke !== undefined) found.push({ id, kind: "safety.smoke", state: { path: smoke.path, on: [1, 2] } });
    if (co !== undefined)
      found.push({ id: smoke === undefined ? id : `${id}.co`, kind: "safety.co", state: { path: co.path, on: [1, 2] } });
    const there = attributes.get("OccupancySensing.Occupancy");
    if (there !== undefined) found.push({ id, kind: "presence.room", state: { path: there.path, on: [1] } });
    const family = asText<DeviceSense["family"]>(attributes.get("Sensing.Family")?.is);
    if (family !== undefined) found.push(...SENSE_KINDS[family].map((kind) => ({ id, kind })));
    for (const [name, kind] of Object.entries(HAPPENS)) if (events.has(name)) found.push({ id, kind });
    return found;
  });
}

const EVERY = "Sampling.Every";
interface Sampled {
  readonly every: ReadonlyMap<ResolvedPart, string>;
  readonly offset: ReadonlyMap<ResolvedPart, string>;
  readonly now: string | undefined;
}
const wordOfMeasure = (name: string, part: ResolvedPart): string =>
  Object.hasOwn(MEASURED, name) ? MEASURED[name as keyof typeof MEASURED].word : (part.id ?? "board");

function readingsOf(parts: readonly ResolvedPart[], { every, offset, now }: Sampled): readonly ManifestReading[] {
  const all = parts.flatMap((part) => measuresOf(part).map((item) => ({ part, item, word: wordOfMeasure(item, part) })));
  return named(all).map(({ part, item, name, shared }): ManifestReading => {
    const is = fixedOf(part);
    const attribute = part.attributes.get(item);
    const { path = "", unit = "1", scale } = attribute ?? {};
    const cluster = item.split(".")[0] ?? "";
    const isOwn = item === "Measure.Value";
    const known = isOwn ? undefined : MEASURED[item as keyof typeof MEASURED];
    const limit = (which: "Min" | "Max"): number | undefined => {
      const value = asNumber(is(isOwn ? `Measure.${which}` : `${cluster}.${which}MeasuredValue`));
      return value === undefined ? undefined : fromScale(scale, value);
    };
    // One that is measured with another says so, and has its times.
    const by = asText(is("Sampling.With"));
    const timed = by === undefined ? part : (parts.find(({ id }) => id === by) ?? part);
    const setting = every.get(timed);
    const interval = timed.attributes.get(EVERY);
    const [least, most] = asList<number>(is("Sampling.Within"));
    const everyS =
      setting !== undefined && interval !== undefined
        ? { min: interval.min ?? 1, max: interval.max ?? 1, setting }
        : least !== undefined && most !== undefined
          ? { min: least, max: most }
          : undefined;
    const title = part.title ?? (known !== undefined && "title" in known ? known.title : undefined);
    return {
      at: pointerOf(part),
      id: isOwn ? (part.id ?? "board") : name,
      quantity: known?.quantity ?? asText(is("Measure.Quantity")) ?? "",
      unit: isOwn ? (asText(is("Measure.Unit")) ?? "1") : unit,
      path,
      ...definedOnly({
        // Several figures of one part are told apart by what they are.
        title: isOwn || shared || measuresOf(part).length === 1 ? title : undefined,
        min: limit("Min"),
        max: limit("Max"),
        step: asNumber(is("Measure.Step")),
        everyS,
        correctedBy: offset.get(part),
        refreshedBy: part.commands.has(NOW) ? now : undefined,
        scale,
      }),
    };
  });
}

const isSpeaker = ({ types }: ResolvedPart): boolean => types.has("Speaker");
function wordOfSetting(name: string, { word = "" }: PartAttribute, part: ResolvedPart): string {
  if (name === "LevelControl.CurrentLevel" && isSpeaker(part)) return "volume";
  if (name === "Sampling.Offset") return `${inName(wordOfMeasure(measuresOf(part)[0] ?? "", part))}_offset`;
  return word;
}
function titleOfSetting(name: string, { title }: PartAttribute, part: ResolvedPart): string | undefined {
  if (title !== undefined) return title;
  if (name === "LevelControl.CurrentLevel" && isSpeaker(part)) return VOLUME_TITLE;
  if (name === "Sampling.Offset") return OFFSET_TITLES[wordOfMeasure(measuresOf(part)[0] ?? "", part)] ?? OFFSET_TITLE;
  return SETTING_TITLES[name];
}
function settingsOf(
  parts: readonly ResolvedPart[],
  ownAt: (name: string) => string | undefined,
): readonly { readonly part: ResolvedPart; readonly element: string; readonly setting: ManifestSetting }[] {
  const all = parts.flatMap((part) =>
    [...part.attributes].flatMap(([element, attribute]) =>
      attribute.level === undefined ? [] : [{ part, item: { element, attribute }, word: wordOfSetting(element, attribute, part) }],
    ),
  );
  return named(all).map(({ part, item: { element, attribute }, name, shared }) => {
    const { level = "private", path, scale, type, unit, step } = attribute;
    const words = titleOfSetting(element, attribute, part);
    const title = words === undefined ? undefined : shared ? `${part.title ?? part.id ?? ""}: ${words}` : words;
    const base = {
      at: ownAt(element) ?? pointerOf(part),
      id: name,
      level,
      path,
      ...definedOnly({ title, scale, applies: attribute.restarts === true ? ("restart" as const) : undefined }),
    };
    if (type === "boolean") return { part, element, setting: { ...base, type, default: attribute.default === true } };
    if (type === "enum")
      return {
        part,
        element,
        setting: { ...base, type: "string", values: attribute.values ?? [], default: String(attribute.default) },
      };
    // A correction is in the unit of what it corrects.
    const own = element === "Sampling.Offset" ? unitOfMeasure(part) : unit;
    return {
      part,
      element,
      setting: {
        ...base,
        type: type === "integer" ? "integer" : "number",
        min: fromScale(scale, attribute.min ?? 0),
        max: fromScale(scale, attribute.max ?? 0),
        default: fromScale(scale, Number(attribute.default)),
        ...definedOnly({ step: step === undefined ? undefined : fromScale(scale, step), unit: own }),
      },
    };
  });
}
const unitOfMeasure = (part: ResolvedPart): string | undefined => {
  const [measure = ""] = measuresOf(part);
  return measure === "Measure.Value" ? asText(fixedOf(part)("Measure.Unit")) : part.attributes.get(measure)?.unit;
};

function propertyOf({ type, values, min, max, unit, from }: ClusterField, pattern: string | undefined): ManifestProperty {
  if (type === "boolean") return { type };
  if (type === "integer" || type === "number") return { type, ...definedOnly({ minimum: min, maximum: max, unit }) };
  if (type === "enum") return { type: "string", enum: values ?? [] };
  if (from !== undefined) return { type: "string", from: plainName(from) };
  return { type: "string", maxLength: max ?? 1, ...definedOnly({ pattern }) };
}
const fieldName = (name: string, { word }: ClusterField): string => word ?? plainName(name);

/** How long a call may take: as its command says, and longer by what it was asked to run for. */
function maxMsOf({ maxMs = MANIFEST_CALL_DEFAULT_MS, for: runs, fields }: PartCommand): number {
  const most = runs === undefined ? undefined : fields.get(runs)?.max;
  return Math.min(MANIFEST_CALL_MAX_MS, maxMs + (most ?? 0) * 1_000);
}
const NOW = "Sampling.Now";
/** Its tools, each with the element it is. */
function toolsOf(
  parts: readonly ResolvedPart[],
  ownAt: (name: string) => string | undefined,
): readonly { readonly element: string; readonly tool: ManifestTool }[] {
  const seen = new Set<string>();
  const all = parts.flatMap((part) =>
    [...part.commands].flatMap(([element, command]) => {
      if (command.word === undefined) return [];
      // To measure now is one tool, called at the first part that has it: the board then measures them all.
      if (element === NOW && seen.has(element)) return [];
      seen.add(element);
      return [{ part, item: { element, command }, word: command.word }];
    }),
  );
  return named(all).map(({ part, item: { element, command }, name }) => {
    const words = COMMAND_WORDS[element];
    const { fields, does = "write", path } = command;
    // What moves is held to the part it moves; what is read or written needs no turn.
    const moves = does === "gesture" || does === "move";
    const required = [...fields].flatMap(([field, form]) => (form.optional === true ? [] : [fieldName(field, form)]));
    const tool: ManifestTool = {
      at: ownAt(element) ?? pointerOf(part),
      name,
      title: command.title ?? part.title ?? words?.title ?? name,
      description: command.says ?? [words?.says, part.says].filter((text) => text !== undefined).join(" "),
      inputSchema: {
        type: "object",
        properties: Object.fromEntries([...fields].map(([field, form]) => [fieldName(field, form), propertyOf(form, form.pattern)])),
        ...(required.length === 0 ? {} : { required }),
      },
      annotations: { readOnlyHint: does === "read", idempotentHint: does === "read" || command.again === true },
      exec: {
        class: does,
        maxMs: maxMsOf(command),
        ...definedOnly({
          part: moves ? part.id : undefined,
          cancel: command.cancel,
          audience: command.audience,
          stages: command.stages,
        }),
      },
      path,
      takes: new Map([...fields].map(([field, form]) => [fieldName(field, form), form])),
      answers: new Map([...(command.answers ?? [])].map(([field, form]) => [fieldName(field, form), form])),
    };
    return { element, tool };
  });
}

/** Every text in a manifest that a person or a model is shown, at its place. */
function textsOf(manifest: DeviceManifest): readonly MakersText[] {
  const found: MakersText[] = [];
  const add = (pointer: string, text: unknown, token?: true): void => {
    if (typeof text === "string") found.push({ pointer, text, ...(token === undefined ? {} : { token }) });
  };
  add("/device/model", manifest.device.model, true);
  add("/device/title", manifest.device.title);
  add("/device/maker", manifest.device.maker);
  add("/about", manifest.about);
  const values = (at: string, is: DeviceManifest["is"]): void => {
    for (const name of ["Measure.Quantity", "Measure.Unit"] as const) add(`${at}/is/${name}`, is?.[name], true);
    for (const name of ["Faults.About", "Hearing.Word"] as const) add(`${at}/is/${name}`, is?.[name]);
  };
  values("", manifest.is);
  for (const [index, { title, says, is }] of (manifest.parts ?? []).entries()) {
    const at = `/parts/${String(index)}`;
    add(`${at}/title`, title);
    add(`${at}/says`, says);
    values(at, is);
  }
  for (const [index, { title, attributes = [], commands = [] }] of (manifest.clusters ?? []).entries()) {
    const at = `/clusters/${String(index)}`;
    add(`${at}/title`, title);
    for (const [nth, one] of attributes.entries()) {
      add(`${at}/attributes/${String(nth)}/title`, one.title);
      if ("unit" in one) add(`${at}/attributes/${String(nth)}/unit`, one.unit, true);
    }
    for (const [nth, one] of commands.entries()) {
      const where = `${at}/commands/${String(nth)}`;
      add(`${where}/title`, one.title);
      add(`${where}/says`, one.says);
      for (const [list, all] of Object.entries({ fields: one.fields, answers: one.answers }))
        for (const [place, field] of (all ?? []).entries())
          if ("unit" in field) add(`${where}/${list}/${String(place)}/unit`, field.unit, true);
    }
  }
  return found;
}

/** The place in the manifest of an element of a cluster of its own. */
function ownPlaces(manifest: DeviceManifest): (name: string) => string | undefined {
  const places = new Map<string, string>(
    (manifest.clusters ?? []).flatMap(({ id, attributes = [], commands = [] }, index) =>
      Object.entries({ attributes, commands }).flatMap(([list, all]) =>
        all.map((one, nth) => [`${id}.${one.id}`, `/clusters/${String(index)}/${list}/${String(nth)}`] as const),
      ),
    ),
  );
  return (name) => places.get(name);
}

/** Refuses more of one thing than a device may have. */
function atMost(count: keyof typeof MANIFEST_COUNTS, all: readonly unknown[]): void {
  if (all.length > MANIFEST_COUNTS[count]) throw new Refused([], `it has more than ${String(MANIFEST_COUNTS[count])} ${count}`);
}

/** Refuses two things of one kind that have one name, and a name that is too long for a message to hold. */
function eachItsName(what: string, all: readonly { readonly id: string }[]): void {
  const known = new Set<string>();
  for (const { id } of all) {
    if (known.has(id)) throw new Refused([], `two of its ${what} are called ${id}: give the parts other ids, or the elements other names`);
    if (!LinkNameSchema.safeParse(id).success)
      throw new Refused([], `${id}, one of its ${what}, is longer than 32 characters: give the part a shorter id`);
    known.add(id);
  }
}

/** What `manifest`, whose parts are `parts`, says of its device. Refuses one that has too much of something, or two things of one name. */
export function describeManifest(manifest: DeviceManifest, parts: readonly ResolvedPart[]): DeviceDescription {
  const ownAt = ownPlaces(manifest);
  const commands = toolsOf(parts, ownAt);
  const tools = commands.map(({ tool }) => tool);
  const settings = settingsOf(parts, ownAt);
  const nameOf = (element: string): ReadonlyMap<ResolvedPart, string> =>
    new Map(settings.flatMap((one) => (one.element === element ? [[one.part, one.setting.id]] : [])));
  const readings = readingsOf(parts, {
    every: nameOf(EVERY),
    offset: nameOf("Sampling.Offset"),
    now: commands.find(({ element }) => element === NOW)?.tool.name,
  });
  const lists = named(
    parts.flatMap((part) =>
      [...part.attributes].flatMap(([element, attribute]) =>
        attribute.type === "list" && attribute.of === "entry" && element !== "Faults.Codes"
          ? [{ part, item: { element, attribute }, word: plainName(element.split(".")[1] ?? "") }]
          : [],
      ),
    ),
  );
  const description: DeviceDescription = {
    device: manifest.device,
    capabilities: capabilitiesOf(parts),
    readings,
    events: eventsOf(parts),
    settings: settings.map(({ setting }) => setting),
    tools,
    catalogs: lists.map(({ part, item: { element, attribute }, name }) => ({
      at: ownAt(element) ?? pointerOf(part),
      id: name,
      max: attribute.max ?? MANIFEST_COUNTS.entries,
      path: attribute.path,
      ...definedOnly({ title: attribute.title }),
    })),
    faults: parts.flatMap((part) => {
      const codes = part.attributes.get("Faults.Codes");
      if (codes === undefined) return [];
      const is = fixedOf(part);
      return [
        {
          at: pointerOf(part),
          id: inName(part.id),
          title: part.title ?? "Faults",
          level: asText<FaultLevel>(is("Faults.Level")) ?? "info",
          path: codes.path,
          ...definedOnly({ about: asText(is("Faults.About")) }),
        },
      ];
    }),
    suggests: manifest.suggests ?? [],
    texts: textsOf(manifest),
    parts,
    ...definedOnly({ about: manifest.about, channel: asText<DeviceChannel>(parts[0]?.attributes.get("Board.Channel")?.is) }),
  };
  atMost("readings", readings);
  atMost("events", description.events);
  atMost("settings", description.settings);
  atMost("tools", tools);
  atMost("faults", description.faults);
  atMost("catalogs", description.catalogs);
  // A home names readings and sensors alike, and would take one for the other.
  eachItsName("readings", [...readings, ...description.events.filter(({ state }) => state !== undefined)]);
  eachItsName("settings", description.settings);
  eachItsName(
    "tools",
    tools.map(({ name }) => ({ id: name })),
  );
  eachItsName("lists", description.catalogs);
  eachItsName("lists of faults", description.faults);
  return description;
}

/** Whether it says that the device comes and goes: that it is away is then no fault of its. */
export const comesAndGoes = (description: Pick<DeviceDescription, "capabilities"> | undefined): boolean =>
  description?.capabilities.reach?.mode === "comes";
