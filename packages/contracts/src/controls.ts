import { z } from "zod";

import {
  CAPABILITIES_MAX,
  CAPABILITY_SORTS,
  CAPABILITY_TYPES,
  CapabilityRefSchema,
  CapabilitySchema,
  CapabilityValueSchema,
  CatalogueEntrySchema,
  DAYS_AT_ONCE,
  deviceEntryId,
  isDeviceEntry,
  READ_AT_ONCE,
  refKey,
  refOf,
  type Capability,
  type CapabilityRef,
  type CapabilityValue,
  type CatalogueEntry,
} from "./catalogue.js";
import { isSetFromAfar, type ShownDeviceSetting } from "./device-settings.js";
import { HOME_STATE_KINDS, type HomeStateKind } from "./device-states.js";
import { aboutHowLong, figureWords, isTimeUnit, readingTitle } from "./figure-words.js";
import { HOME_CHART_STEPS } from "./home-charts.js";
import { deviceOfSensor } from "./home-sensors.js";
import type { Locale } from "./i18n.js";
import type { CanvasCoreT } from "./locales/core-canvas.js";
import { THING_STATES, ThingsSetSchema } from "./things-ipc.js";
import type { Shown } from "./shown.js";
import { isThingTrait, THING_KINDS } from "./things.js";
import { definedOnly } from "./util.js";

/**
 * What a capability of the home looks like, wherever it is shown: a page, a chat, a phone, a bench, and a board's own glass.
 * One list of rules chooses among a few kinds of control by the capability's data alone (its sort, the form of its value, its
 * bounds and its unit), so that a device of a kind nobody wrote code for gets a control like any other, and the same one
 * everywhere. Whoever shows it draws the kind that it is given, and decides nothing.
 */

/**
 * `reading`: a number it says. `state`: a yes or no, or one of several named values, that it says. `toggle`: a yes or no to
 * choose. `figure`: a number to type, or a length of time to choose among the usual ones. `level`: a number between a least
 * and a most. `choice`: one of several named values. `colour`: a hue with how strong it is. `command`: something it does when
 * it is told, which takes nothing.
 */
export const CONTROL_KINDS = ["reading", "state", "toggle", "figure", "level", "choice", "colour", "command"] as const;
export type ControlKind = (typeof CONTROL_KINDS)[number];

/**
 * One rule: the kind, and what a capability has to be for it. All that a rule can ask is here, and none of it is what the
 * capability is called, what it measures or whose it is.
 */
export const ControlRuleSchema = z.strictObject({
  kind: z.enum(CONTROL_KINDS),
  sort: z.enum(CAPABILITY_SORTS),
  /** Its value has one of these forms. */
  types: z.array(z.enum(CAPABILITY_TYPES)).min(1).readonly().optional(),
  /** Whether it has both a least and a most. */
  bounded: z.boolean().optional(),
  /** Whether its unit counts a length of time. */
  timed: z.boolean().optional(),
  /** Whether it takes values when it is told. */
  takes: z.boolean().optional(),
});
export type ControlRule = Readonly<z.infer<typeof ControlRuleSchema>>;

const FIGURES = ["integer", "number"] as const;

/** The rules, in the order they are tried: the first that a capability fits decides. */
export const CONTROL_RULES = [
  { kind: "command", sort: "do", takes: false },
  { kind: "reading", sort: "read", types: FIGURES },
  { kind: "state", sort: "read", types: ["boolean", "choice", "colour"] },
  { kind: "toggle", sort: "set", types: ["boolean"] },
  { kind: "choice", sort: "set", types: ["choice"] },
  { kind: "colour", sort: "set", types: ["colour"] },
  // Nobody finds an hour on a slider of seconds: a length of time is chosen among the usual ones, or typed.
  { kind: "figure", sort: "set", types: FIGURES, timed: true },
  { kind: "level", sort: "set", types: FIGURES, bounded: true },
  { kind: "figure", sort: "set", types: FIGURES },
] as const satisfies readonly ControlRule[];

/** All of a capability that a rule is shown. */
export type RuledBy = Pick<Capability, "sort" | "type" | "min" | "max" | "step" | "unit" | "takes">;

/** The kind of control that a capability is; undefined of one that is none: a tool that takes values, which a model calls. */
export function controlOf(capability: RuledBy, rules: readonly ControlRule[] = CONTROL_RULES): ControlKind | undefined {
  const { sort, type, min, max, unit, takes } = capability;
  const fits = (rule: ControlRule): boolean =>
    rule.sort === sort &&
    (rule.types === undefined || (type !== undefined && rule.types.includes(type))) &&
    (rule.bounded === undefined || rule.bounded === (min !== undefined && max !== undefined)) &&
    (rule.timed === undefined || rule.timed === isTimeUnit(unit)) &&
    (rule.takes === undefined || rule.takes === (takes !== undefined && takes.length > 0));
  return rules.find(fits)?.kind;
}

/** Why whoever looks may not set something: it is an admin's, it is set at the device itself, the device's program is not approved, or it is done in a chat. */
export const CONTROL_REFUSALS = ["admin", "device", "unapproved", "chat"] as const;
export type ControlRefusal = (typeof CONTROL_REFUSALS)[number];

/**
 * What a surface is given to show one capability: which it is, the kind of control, and the data that the control is drawn
 * from. Its value is not in it: that is read when it is shown.
 */
export const ControlViewSchema = z.strictObject({
  ref: CapabilityRefSchema,
  kind: z.enum(CONTROL_KINDS),
  ...CapabilitySchema.pick({
    type: true,
    of: true,
    title: true,
    called: true,
    unit: true,
    min: true,
    max: true,
    step: true,
    default: true,
    values: true,
    room: true,
    remembered: true,
    restarts: true,
  }).shape,
  /** Whoever looks may not set it, and why; of a yes or no that they may set one way, `only` is the way that they may not. */
  cannot: z.strictObject({ why: z.enum(CONTROL_REFUSALS), only: z.enum(["on", "off"]).optional() }).optional(),
});
export type ControlView = Readonly<z.infer<typeof ControlViewSchema>>;

function viewAs(entry: Pick<CatalogueEntry, "id">, capability: Capability, kind: ControlKind): ControlView {
  const { type, of, title, called, unit, min, max, step, values, room, remembered, restarts } = capability;
  return {
    ref: refOf(entry, capability),
    kind,
    ...definedOnly({ type, of, title, called, unit, min, max, step, default: capability.default, values, room, remembered, restarts }),
  };
}

/** The view of one capability of `entry`; undefined of one that is no control. */
export function viewOf(entry: Pick<CatalogueEntry, "id">, capability: Capability): ControlView | undefined {
  const kind = controlOf(capability);
  return kind === undefined ? undefined : viewAs(entry, capability, kind);
}

/** The view with why whoever looks may not set it, where they may not. */
export const heldView = (view: ControlView, cannot: ControlView["cannot"]): ControlView =>
  cannot === undefined ? view : { ...view, cannot };

/**
 * Why somebody who is no admin may not set a thing's trait, by what its own request asks an admin for: something that
 * somebody is asked about. Of a switch, one way where only that way is.
 */
export function caredCannot({ name, care = "free", careOff = care }: Pick<Capability, "name" | "care" | "careOff">): ControlView["cannot"] {
  const [on, off] = [care !== "free", careOff !== "free"];
  if (name !== "onOff" || on === off) return on ? { why: "admin" } : undefined;
  return { why: "admin", only: on ? "on" : "off" };
}

/** Why a device's setting cannot be set from a page: it is set at the device itself, or its new firmware is not approved. */
export function settingCannot({ level, held }: Pick<ShownDeviceSetting, "level" | "held">): ControlView["cannot"] {
  if (!isSetFromAfar(level)) return { why: "device" };
  return held ? { why: "unapproved" } : undefined;
}

/**
 * A device's setting as its own page has it, as the control that the catalogue makes of it: the same rule chooses, so that a
 * setting looks the same on the device's page, in a room and in a chat.
 */
export function settingView(device: string, setting: ShownDeviceSetting): ControlView {
  const { board, id, type, title, min, max, step, unit, values, restarts } = setting;
  const capability: Capability = {
    ...{ name: id, sort: "set", type: type === "string" ? "choice" : type },
    ...definedOnly({ title, min, max, step, unit, values, default: setting.default, restarts: restarts ? (true as const) : undefined }),
  };
  // Every form of a value that is set has a rule: a figure is the plainest of them.
  const view = viewAs({ id: deviceEntryId(device, board) }, capability, controlOf(capability) ?? "figure");
  return heldView(view, settingCannot(setting));
}

/** The device and the board that an entry's id names; undefined of one that is no device's. */
export function boardOfEntry(entry: string): { readonly device: string; readonly board: string | null } | undefined {
  const device = deviceOfSensor(entry);
  if (!isDeviceEntry(entry) || device === undefined) return undefined;
  const cut = entry.indexOf("/");
  return { device, board: cut < 0 ? null : entry.slice(cut + 1) };
}

/** A request of today that sets something, as its own command checks and answers it. */
export interface ControlRequest {
  readonly command: "things" | "hardware";
  readonly payload: Readonly<Record<string, unknown>> & { readonly action: "set" };
}

/**
 * The request that sets `ref` today; undefined of a group that is none of `entries`. A group goes as a room goes, by the room
 * and the kind, and by the name that its things share where it has one. One that is none of `entries` goes to its own
 * request all the same, which says what is wrong with it.
 */
export function requestOf(
  entries: readonly CatalogueEntry[],
  { entry: id, name, part }: CapabilityRef,
  value: CapabilityValue,
): ControlRequest | undefined {
  const entry = entries.find((one) => one.id === id);
  if (entry?.is === "group") {
    const [kind] = entry.types;
    return {
      command: "things",
      payload: { action: "set", ...definedOnly({ thing: entry.name }), room: entry.room, kind, trait: name, value },
    };
  }
  if (id.startsWith("group:")) return undefined;
  const at = entry?.is === "thing" ? undefined : boardOfEntry(id);
  if (at !== undefined) {
    const board = definedOnly({ board: at.board ?? undefined });
    return { command: "hardware", payload: { action: "set", id: at.device, ...board, setting: name, value } };
  }
  return { command: "things", payload: { action: "set", id, ...definedOnly({ part }), trait: name, value } };
}

/**
 * The step of a slider of `view`: its own, else one for a whole number, and for any other a hundredth of what lies between its
 * ends, so that an amount from 0 to 1 is not a slider of two places.
 */
export function sliderStep({ type, min = 0, max = 0, step }: Pick<ControlView, "type" | "min" | "max" | "step">): number {
  if (step !== undefined) return step;
  return type === "integer" || max <= min ? 1 : (max - min) / 100;
}

/** The colours that people name, as a page offers them to press: a hue in degrees, with how strong it is in percent. */
export const CONTROL_COLOURS = [
  { id: "red", hue: 0, saturation: 100 },
  { id: "orange", hue: 30, saturation: 100 },
  { id: "yellow", hue: 55, saturation: 100 },
  { id: "green", hue: 120, saturation: 100 },
  { id: "turquoise", hue: 175, saturation: 100 },
  { id: "blue", hue: 235, saturation: 100 },
  { id: "purple", hue: 275, saturation: 100 },
  { id: "pink", hue: 325, saturation: 65 },
] as const;
export type ControlColour = (typeof CONTROL_COLOURS)[number];

/** The views of an entry, in the order of its capabilities. */
export const viewsOf = (entry: Pick<CatalogueEntry, "id" | "capabilities">): readonly ControlView[] =>
  entry.capabilities.flatMap((capability) => viewOf(entry, capability) ?? []);

const isStateKind = (of: string | undefined): of is HomeStateKind =>
  of !== undefined && (HOME_STATE_KINDS as readonly string[]).includes(of);
/** Whether it is what a light, a plug or a meter has, which Tavi has words for: a board may call a reading of its own the same. */
const traitOf = ({ ref }: Pick<ControlView, "ref">) => (!isDeviceEntry(ref.entry) && isThingTrait(ref.name) ? ref.name : undefined);

/**
 * What a control is called: as a person called it, else in Tavi's words where it has them (a trait, a quantity, what is
 * watched), else as its maker called it, and with none of these its name in words.
 */
export function controlTitle(core: CanvasCoreT, locale: Locale, view: ControlView): string {
  if (view.called !== undefined) return view.called;
  const trait = traitOf(view);
  if (trait !== undefined) return core(`control.trait.${trait}`);
  if (isStateKind(view.of)) return core(`control.is.${view.of}`);
  if (view.of !== undefined) return readingTitle(locale, view.of, view.title);
  if (view.title !== undefined) return view.title;
  const words = view.ref.name.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const isColour = (value: unknown): value is { readonly hue: number; readonly saturation: number } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { hue?: unknown }).hue === "number" &&
  typeof (value as { saturation?: unknown }).saturation === "number";

/** Which of the colours that people name `value` is; undefined of one that is none of them, or no colour. */
export const namedColour = (value: unknown): ControlColour | undefined =>
  isColour(value) ? CONTROL_COLOURS.find((one) => one.hue === value.hue && one.saturation === value.saturation) : undefined;

/**
 * How `value` of a control is said: "on", "open", "21.4 °C", "3 days", "warm". A yes or no goes by what is watched, where Tavi
 * has words for that, and is a plain yes or no of anything else that is only read. A value that nobody knows is said so.
 */
export function valueWords(core: CanvasCoreT, locale: Locale, view: ControlView, value: unknown): string {
  if (typeof value === "boolean") {
    const way = value ? "on" : "off";
    if (view.kind === "toggle") return core(`control.${way}`);
    return isStateKind(view.of) ? core(`control.state.${view.of}.${way}`) : core(value ? "control.yes" : "control.no");
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    // How long something has run is said about; how long it is set to, as it is.
    return (view.kind === "reading" ? aboutHowLong(locale, value, view.unit) : undefined) ?? figureWords(locale, value, view.unit);
  }
  if (typeof value === "string" && value !== "") return value;
  if (isColour(value)) {
    return core("control.colour", { hue: figureWords(locale, value.hue, "deg"), saturation: figureWords(locale, value.saturation, "%") });
  }
  return core("control.unknown");
}

/** A control with how it is now; `value` is absent of one that is only named. */
export interface ControlShown {
  readonly view: ControlView;
  readonly value?: unknown;
}

/**
 * The controls of one entry as a line: "Floor lamp: on, 40%", "Air sensor: temperature 21.4 °C, humidity 45%", and what a
 * person named by that name, "Back door: open". Without `values`, what they are and not how: "Floor lamp: switch, brightness".
 * A value is said without its title where it says what it is of: what a light or a plug has, and first in the line a state
 * that Tavi has words for. Something that is only told to do is named, with or without values.
 */
export function controlWords(
  core: CanvasCoreT,
  locale: Locale,
  name: string | undefined,
  shown: readonly ControlShown[],
  { values = true }: { readonly values?: boolean } = {},
): string {
  const said = ({ view, value }: ControlShown): string => valueWords(core, locale, view, value);
  const title = (view: ControlView): string => controlTitle(core, locale, view);
  const own = shown.filter(({ view }) => view.called === undefined);
  // A title inside a line begins small where it begins with a plain word: "CO₂" and "Wi-Fi signal" stay as they are.
  const inLine = (words: string): string =>
    /^\p{Lu}\p{Ll}*(?:\s|$)/u.test(words) ? `${words.charAt(0).toLocaleLowerCase(locale)}${words.slice(1)}` : words;
  const parts = own.map((one, at) => {
    if (!values || one.view.kind === "command") return inLine(title(one.view));
    const bare = traitOf(one.view) !== undefined || (at === 0 && one.view.kind === "state" && isStateKind(one.view.of));
    return bare ? said(one) : core("control.named", { title: inLine(title(one.view)), value: said(one) });
  });
  const named = shown.flatMap((one) =>
    one.view.called === undefined ? [] : [values ? core("control.line", { name: one.view.called, values: said(one) }) : one.view.called],
  );
  const lines = [
    ...(parts.length === 0 ? [] : [name === undefined ? parts.join(", ") : core("control.line", { name, values: parts.join(", ") })]),
    ...named,
  ];
  return lines.join(" · ");
}

/**
 * What an entry is called where its controls are shown: its name; and of what nobody named, what it is with the room it
 * is in: "Light, Kitchen", and of all of one kind in a room, which are one to set, "All lights, Kitchen". Undefined of
 * what is none of these.
 */
export function entryTitle(
  core: CanvasCoreT,
  { name, is, types, room }: Pick<CatalogueEntry, "name" | "is" | "types" | "room">,
): string | undefined {
  if (name !== undefined) return name;
  const kind = is === "device" ? undefined : THING_KINDS.find((one) => types.includes(one));
  if (kind === undefined) return undefined;
  const what = core(is === "group" ? `control.all.${kind}` : `things.kind.${kind}`);
  return room === undefined ? what : core("control.where", { what, room });
}

/**
 * The entry of `ref` among `entries` and its control there; undefined where whoever looked has no such thing. An entry may
 * be among them in parts, as when it was looked at with several requests.
 */
export function viewAt<Entry extends Pick<CatalogueEntry, "id"> & { readonly views: readonly ControlView[] }>(
  entries: readonly Entry[],
  ref: CapabilityRef,
): { readonly entry: Entry; readonly view: ControlView } | undefined {
  const key = refKey(ref);
  for (const entry of entries) {
    if (entry.id !== ref.entry) continue;
    const view = entry.views.find((one) => refKey(one.ref) === key);
    if (view !== undefined) return { entry, view };
  }
  return undefined;
}

/**
 * What a chat showed of the home, in words: a line an entry, in the order it was shown. `now` is how each is, in the order
 * of `shown` (`catalogue` `read`); without it the line says what they are and not how, as a chat saved as a file does. A
 * value that is too old to go by is not said as how it is. What is not among `entries` is left out: it is there no more,
 * or it is not theirs who reads.
 */
export function shownWords(
  core: CanvasCoreT,
  locale: Locale,
  entries: readonly (Pick<CatalogueEntry, "id" | "name" | "is" | "types" | "room"> & { readonly views: readonly ControlView[] })[],
  shown: readonly Shown[],
  now?: readonly Pick<ControlNow, "value" | "stale">[],
): string {
  const byEntry = new Map<string, { readonly name: string | undefined; readonly its: ControlShown[] }>();
  shown.forEach(({ ref }, at) => {
    const shownAs = viewAt(entries, ref);
    if (shownAs === undefined) return;
    const { entry, view } = shownAs;
    const line = byEntry.get(entry.id) ?? { name: entryTitle(core, entry), its: [] };
    byEntry.set(entry.id, line);
    const value = now?.[at]?.stale === true ? undefined : now?.[at]?.value;
    line.its.push(value === undefined ? { view } : { view, value });
  });
  return [...byEntry.values()].map(({ name, its }) => controlWords(core, locale, name, its, { values: now !== undefined })).join(" · ");
}

/** An entry as it is sent to whoever looks: what it can be read for, set to and told to do, and each of those that is a control as a view. */
export const LookedEntrySchema = CatalogueEntrySchema.extend({ views: z.array(ControlViewSchema).max(CAPABILITIES_MAX) });
export type LookedEntry = Readonly<z.infer<typeof LookedEntrySchema>>;
/** The catalogue as it is sent to whoever asks to look. */
export const CatalogueSchema = z.strictObject({ entries: z.array(LookedEntrySchema).max(4_096) });
export type Catalogue = Readonly<z.infer<typeof CatalogueSchema>>;

/**
 * Why how something is now is not told to whoever asks: it is told to admins; it is told to no page, as who is in a room;
 * or they have no such thing, which is also what is said of one that is somebody else's.
 */
export const CONTROL_UNTOLD = ["admin", "nobody", "gone"] as const;
export type ControlUntold = (typeof CONTROL_UNTOLD)[number];

/**
 * How one capability is now, for whoever asks. Which one it is of is not said again: an answer names nothing, so that it is
 * the same of what is somebody else's as of what is not there.
 */
export const ControlNowSchema = z.strictObject({
  /** In the unit its view says: of a setting, what is in force. Absent while nobody has said it, and where it is not told. */
  value: CapabilityValueSchema.optional(),
  /** How long ago it was said, where that is known. */
  ageMs: z.number().int().nonnegative().optional(),
  /** Of a state: how long it has been so. */
  sinceMs: z.number().int().nonnegative().optional(),
  /** Too old to go by, or of something that is not heard any more. */
  stale: z.literal(true).optional(),
  /** Whether its entry answers now, where that is known. */
  state: z.enum(THING_STATES).optional(),
  /** Of a setting: what somebody chose, where the device has not said that it is in force. */
  wanted: CapabilityValueSchema.optional(),
  /** Of a setting: the device has not said yet what it made of what is wanted. */
  waits: z.literal(true).optional(),
  untold: z.enum(CONTROL_UNTOLD).optional(),
});
export type ControlNow = Readonly<z.infer<typeof ControlNowSchema>>;

/** What `read` answers: one of each that was asked for, in the order asked. */
export const CatalogueReadSchema = z.strictObject({ now: z.array(ControlNowSchema).max(READ_AT_ONCE) });
export type CatalogueRead = Readonly<z.infer<typeof CatalogueReadSchema>>;

/**
 * The last 24 hours of one capability: what the home kept of it, and no figure of anybody's making. Without `steps` where it
 * is not remembered, or nothing of it was heard in them; `untold` as a `read` of it says.
 */
export const ControlDaySchema = z.strictObject({
  /**
   * Each ten minutes, the oldest first, in the unit its view says: the lowest, the average and the highest that were heard in
   * it, and null where nothing was.
   */
  steps: z
    .array(z.tuple([z.number(), z.number(), z.number()]).nullable())
    .length(HOME_CHART_STEPS)
    .optional(),
  untold: z.enum(CONTROL_UNTOLD).optional(),
});
export type ControlDay = Readonly<z.infer<typeof ControlDaySchema>>;

/**
 * What `day` answers: when the first ten minutes began, in milliseconds since 1970, how long each is, and one day of each
 * that was asked for, in the order asked.
 */
export const CatalogueDaysSchema = z.strictObject({
  from: z.number().int().nonnegative(),
  stepMs: z.number().int().positive(),
  days: z.array(ControlDaySchema).max(DAYS_AT_ONCE),
});
export type CatalogueDays = Readonly<z.infer<typeof CatalogueDaysSchema>>;

/** What `do` answers: how it is now, and of things what became of each, as `things` `set` says it. */
export const CatalogueDoneSchema = z.strictObject({ now: ControlNowSchema, things: ThingsSetSchema.optional() });
export type CatalogueDone = Readonly<z.infer<typeof CatalogueDoneSchema>>;
