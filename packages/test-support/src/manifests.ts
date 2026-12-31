import {
  canonicalJson,
  MANIFEST_MODEL,
  MANIFEST_REVISION,
  MANIFEST_VERSION,
  readDeviceManifest,
  type DeviceCapabilities,
  type DeviceChannel,
  type DeviceDescription,
  type DeviceManifest,
  type DeviceMotion,
  type ManifestProperty,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * Manifests of made-up devices, for a test that is about what a server does with one: said in the words a server has for
 * what a device is, and made into the parts and clusters that a board sends. A test of the clusters themselves writes them
 * out.
 */

type Part = NonNullable<DeviceManifest["parts"]>[number];
type OwnCluster = NonNullable<DeviceManifest["clusters"]>[number];
type Is = NonNullable<DeviceManifest["is"]>;
type Capabilities = Omit<CapabilityList, "moves"> & {
  /** What moves it; a device with several has them among its `parts`. */
  readonly moves?: { readonly [Field in keyof DeviceMotion]?: unknown };
};
type CapabilityList = {
  readonly [Name in keyof DeviceCapabilities]?: NonNullable<DeviceCapabilities[Name]> extends readonly (infer One)[]
    ? readonly Partial<One>[]
    : NonNullable<DeviceCapabilities[Name]> extends object
      ? { readonly [Field in keyof NonNullable<DeviceCapabilities[Name]>]?: unknown }
      : NonNullable<DeviceCapabilities[Name]>;
};
export interface MadeReading {
  readonly id: string;
  readonly quantity: string;
  readonly unit: string;
  readonly title?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly everyS?: { readonly min: number; readonly max: number };
  /** How often it is measured can be set: `measure_every`, in seconds. */
  readonly every?: MadeRange;
  /** What is added to it can be set: `<its word>_offset`, in its unit. */
  readonly offset?: MadeRange;
  /** It can be measured at once: the reading's own command of the `Sampling` cluster. */
  readonly now?: true;
}
/** What of a cluster's own range a manifest narrows. */
interface MadeRange {
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly default?: number;
}
export interface MadeSetting {
  readonly id: string;
  readonly type: "integer" | "number" | "boolean" | "string";
  readonly level: "preference" | "behaviour" | "safety" | "private";
  readonly default: number | boolean | string;
  readonly title?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly values?: readonly string[];
  readonly applies?: "restart";
}
export interface MadeTool {
  readonly name: string;
  readonly description: string;
  readonly title?: string;
  readonly inputSchema?: {
    readonly type?: string;
    readonly properties: Readonly<Record<string, ManifestProperty>>;
    readonly required?: readonly string[];
  };
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly idempotentHint?: boolean };
  readonly exec: {
    readonly class: "read" | "write" | "gesture" | "move";
    readonly maxMs?: number;
    readonly cancel?: boolean;
    readonly audience?: "person";
    readonly stages?: readonly string[];
  };
}
export interface MadeDevice {
  readonly device?: Partial<DeviceManifest["device"]>;
  readonly about?: string;
  readonly channel?: DeviceChannel;
  readonly capabilities?: Capabilities;
  /** Of one that speaks: how loud can be set, as `volume`, in percent. */
  readonly volume?: true;
  readonly readings?: readonly MadeReading[];
  /** What it reports that has no number, by the kind a server has for it. */
  readonly events?: readonly { readonly id: string; readonly kind: string }[];
  readonly settings?: readonly MadeSetting[];
  readonly tools?: readonly MadeTool[];
  readonly catalogs?: readonly { readonly id: string; readonly max: number; readonly title?: string }[];
  readonly faults?: readonly { readonly id: string; readonly title: string; readonly level: string; readonly about?: string }[];
  readonly suggests?: DeviceManifest["suggests"];
  /** Of the board itself, and more parts and clusters, as they are sent. */
  readonly types?: readonly string[];
  readonly has?: readonly string[];
  readonly is?: Is;
  readonly parts?: readonly Part[];
  readonly clusters?: readonly OwnCluster[];
}

const upper = (word: string): string => word.replace(/(?:^|[_.-])([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
const partId = (id: string): string => id.replaceAll(/[._]/g, "-");
const isOf = (cluster: string, fields: Readonly<Record<string, unknown>>, names: Readonly<Record<string, string>> = {}): Is =>
  definedOnly(
    Object.fromEntries(Object.entries(fields).map(([name, value]) => [`${cluster}.${names[name] ?? upperFirst(name)}`, value])),
  ) as Is;
const upperFirst = (word: string): string => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;

/** The standard's sensors, by the quantity and the unit each measures in. */
const SENSORS: Readonly<Record<string, string>> = {
  "temperatureC Cel": "TemperatureSensor",
  "humidityPct %": "HumiditySensor",
  "illuminanceLux lx": "LightSensor",
  "pressureHpa hPa": "PressureSensor",
  "co2Ppm [ppm]": "Tavi.CarbonDioxideSensor",
  "co2Ppm ppm": "Tavi.CarbonDioxideSensor",
};
function readingPart({ id, quantity, unit, title, min, max, step, everyS, every, offset, now }: MadeReading): Part {
  const sensor = min === undefined && max === undefined && step === undefined ? SENSORS[`${quantity} ${unit}`] : undefined;
  const within: Is = everyS === undefined ? {} : { "Sampling.Within": [everyS.min, everyS.max] };
  const measure = sensor === undefined ? isOf("Measure", { quantity, unit, min, max, step }) : {};
  const is = { ...measure, ...within, ...isOf("Sampling", { every, offset }) };
  const isSampled = every !== undefined || offset !== undefined || now === true;
  return {
    id: partId(id),
    types: [sensor ?? "Tavi.Measure", ...(isSampled ? ["Tavi.Sampler"] : [])],
    ...definedOnly({ title }),
    ...(now === true ? { has: ["Sampling.Now"] } : {}),
    ...(Object.keys(is).length === 0 ? {} : { is }),
  };
}

const EVENT_PARTS: Readonly<Record<string, Omit<Part, "id">>> = {
  "safety.water": { types: ["WaterLeakDetector"] },
  "contact.door": { types: ["ContactSensor"], tags: ["Door"] },
  "contact.window": { types: ["ContactSensor"], tags: ["Window"] },
  "safety.smoke": { types: ["SmokeCoAlarm"], has: ["SmokeCoAlarm.SmokeState"] },
  "safety.co": { types: ["SmokeCoAlarm"], has: ["SmokeCoAlarm.CoState"] },
  "presence.room": { types: ["OccupancySensor"] },
  "button.pressed": { types: ["GenericSwitch"] },
};
const FAMILIES: Readonly<Record<string, string>> = { presence: "presence", motion: "motion", range: "range" };
function eventPart({ id, kind }: { readonly id: string; readonly kind: string }): Part {
  const known = EVENT_PARTS[kind];
  if (known !== undefined) return { id: partId(id), ...known };
  const family = kind === "range.cliff" ? "floor" : FAMILIES[kind.split(".")[0] ?? ""];
  if (family === undefined) throw new Error(`no part reports ${kind}`);
  return { id: partId(id), types: ["Tavi.Sensing"], is: { "Sensing.Family": family } };
}

const cameraNames = { fovDeg: "FovDeg", privacyShutter: "Shutter" };
function capabilityParts(
  { hears, speaks, shows, pages, sees, inputs, moves, lights, senses }: Capabilities,
  own: readonly string[],
  volume: true | undefined,
): Part[] {
  const parts: Part[] = [];
  if (hears !== undefined) {
    const { id = "mic", mutes, ...rest } = hears;
    const is = isOf("Hearing", { trigger: "push", echo: "none", ...rest });
    parts.push({ id: String(id), types: ["Tavi.Hearing"], is, ...(mutes === true ? { has: ["Hearing.Muted"] } : {}) });
  }
  if (speaks !== undefined) {
    const { id = "speaker", ...rest } = speaks;
    const types = [...(volume === true ? ["Speaker"] : []), "Tavi.Speech"];
    parts.push({ id: String(id), types, is: isOf("Speech", { duplex: "half", ...rest }) });
  }
  if (shows !== undefined) {
    const { id = "screen", text, ...rest } = shows;
    const { sizes, ...grid } = (text ?? {}) as { readonly sizes?: readonly { px: number; lines: number; columns: number }[] };
    const names = { catalog: "Shows", color: "Colour", preferences: "TakesPrefs" };
    const is = isOf(
      "Screen",
      {
        ...{ catalog: ["caption"], width: 128, height: 128, color: "mono", buttons: 0, lines: 4, columns: 20, scripts: ["latin"] },
        ...rest,
        ...grid,
        sizes: sizes?.flatMap(({ px, lines, columns }) => [px, lines, columns]),
      },
      names,
    );
    parts.push({ id: String(id), types: ["Tavi.Screen"], is });
  }
  if (pages !== undefined) parts.push({ id: "pages", types: ["Tavi.Pages"], is: isOf("Pages", pages) });
  for (const { id = "cam0", ...rest } of sees ?? []) {
    const is = isOf("Look", rest, cameraNames);
    parts.push({ id, types: ["Tavi.Camera"], ...(Object.keys(is).length === 0 ? {} : { is }) });
  }
  for (const { id = "button", ...rest } of inputs ?? []) {
    const is = isOf("Button", rest);
    parts.push({ id, ...(Object.keys(is).length === 0 ? { types: ["GenericSwitch"] } : { types: ["Tavi.Button"], is }) });
  }
  if (moves !== undefined) {
    const { id = "mover", limits, goals, ...rest } = moves;
    const is = isOf("Move", {
      ...rest,
      goals: (goals as readonly string[] | undefined)?.length === 0 ? undefined : goals,
      ...(limits ?? {}),
    });
    parts.push({ id: String(id), types: ["Tavi.Mover", ...own], is });
  }
  if (lights !== undefined) parts.push({ id: "led", types: ["Tavi.Cue"], is: isOf("Cue", { confirms: lights.confirm === true }) });
  for (const { id = "sense", ...rest } of senses ?? []) parts.push({ id, types: ["Tavi.Sensing"], is: isOf("Sensing", rest) });
  return parts;
}

type OwnField = NonNullable<NonNullable<OwnCluster["commands"]>[number]["fields"]>[number];
function fieldOf(name: string, property: ManifestProperty, isOptional: boolean): OwnField {
  const base = { id: upper(name), ...(isOptional ? { optional: true as const } : {}) };
  if (property.type === "boolean") return { ...base, type: "boolean" };
  if (property.type !== "string")
    return { ...base, type: property.type, ...definedOnly({ min: property.minimum, max: property.maximum, unit: property.unit }) };
  if ("enum" in property) return { ...base, type: "enum", values: [...property.enum] };
  if ("from" in property) return { ...base, type: "text", max: 32, from: upper(property.from) };
  return { ...base, type: "text", max: property.maxLength, ...definedOnly({ pattern: property.pattern }) };
}
/** What no cluster of Tavi's has, in one of the board's own. */
function ownCluster({ settings = [], tools = [], catalogs = [] }: MadeDevice): OwnCluster | undefined {
  if (settings.length + tools.length + catalogs.length === 0) return undefined;
  const attributes = [
    ...settings.map(({ id, type, title = upper(id), ...rest }) => ({
      ...rest,
      id: upper(id),
      title,
      type: type === "string" ? "enum" : type,
    })),
    ...catalogs.map(({ id, ...rest }) => ({ ...rest, id: upper(id), type: "list" })),
  ];
  const commands = tools.map(({ name, title, description, inputSchema, annotations, exec: { class: does, cancel, ...exec } }) => {
    const { properties = {}, required = [] } = inputSchema ?? {};
    const fields = Object.entries(properties).map(([field, property]) => fieldOf(field, property, !required.includes(field)));
    return {
      ...{ id: upper(name), says: description, does, ...exec },
      ...definedOnly({
        title,
        cancel: cancel === true ? true : undefined,
        again: annotations?.idempotentHint === true ? true : undefined,
        fields: fields.length === 0 ? undefined : fields,
      }),
    };
  });
  return {
    id: "Made",
    ...(attributes.length === 0 ? {} : { attributes }),
    ...(commands.length === 0 ? {} : { commands }),
  } as OwnCluster;
}

/** The manifest of such a device, as its board sends it. */
export function manifestOf(made: MadeDevice = {}): DeviceManifest {
  const { device, about, channel, capabilities = {}, readings = [], events = [], faults = [], suggests } = made;
  const { power, reach, cards, clock, carries } = capabilities;
  const own = ownCluster(made);
  const mine = own === undefined ? [] : [`Own.${own.id}`];
  const types = [
    ...(made.types ?? []),
    ...(power === undefined ? [] : ["PowerSource"]),
    ...(cards === true ? ["Tavi.Cards"] : []),
    ...(clock === true ? ["Tavi.Clock"] : []),
    ...(capabilities.moves === undefined ? mine : []),
  ];
  const has = [
    ...(made.has ?? []),
    ...(power?.source === "battery" ? [power.gauge === true ? "PowerSource.BatPercentRemaining" : "PowerSource.BatVoltage"] : []),
  ];
  const wired = { mains: "AC", usb: "DC" }[String(power?.source)];
  const everyS = (reach?.wakes as { readonly everyS?: number } | undefined)?.everyS;
  const is = {
    ...definedOnly({
      "Board.Channel": channel,
      "Board.Reach": reach?.mode as string | undefined,
      "Board.Carries": carries,
      "IcdManagement.IdleModeDuration": everyS,
      "PowerSource.WiredCurrentType": wired,
    }),
    ...made.is,
  };
  const parts = [
    ...capabilityParts(capabilities, mine, made.volume),
    ...readings.map(readingPart),
    ...events.map(eventPart),
    ...faults.map(
      ({ id, title, level, about: of }): Part => ({
        ...{ id: partId(id), title, types: ["Tavi.Faults"] },
        is: { "Faults.Level": level, ...definedOnly({ "Faults.About": of }) },
      }),
    ),
    ...(made.parts ?? []),
  ];
  const clusters = [...(own === undefined ? [] : [own]), ...(made.clusters ?? [])];
  return {
    ...{ manifest: MANIFEST_VERSION, model: MANIFEST_MODEL, revision: MANIFEST_REVISION, device: { model: "made-up", ...device } },
    ...definedOnly({ about, suggests }),
    ...(types.length === 0 ? {} : { types }),
    ...(has.length === 0 ? {} : { has }),
    ...(Object.keys(is).length === 0 ? {} : { is }),
    ...(parts.length === 0 ? {} : { parts }),
    ...(clusters.length === 0 ? {} : { clusters }),
  };
}
/** The same as its bytes say it. */
export const manifestText = (made?: MadeDevice): string => canonicalJson(manifestOf(made));
/** What a server makes of `text`. Throws, with the reason, for what is no manifest. */
export function describedBy(text: string): DeviceDescription {
  const read = readDeviceManifest(new TextEncoder().encode(text));
  if (!read.ok) throw new Error([read.error, read.at, read.why].filter((one) => one !== undefined).join(" "));
  return read.description;
}
/** What a server makes of such a device. */
export const descriptionOf = (made?: MadeDevice): DeviceDescription => describedBy(manifestText(made));
