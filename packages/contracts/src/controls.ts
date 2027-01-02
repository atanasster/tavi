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
import { SUPPORTED_LOCALES } from "./i18n.js";
import { HOME_CHART_STEPS } from "./home-charts.js";
import { deviceOfSensor, keptReading } from "./home-sensors.js";
import type { Locale } from "./i18n.js";
import type { CanvasCoreT } from "./locales/core-canvas.js";
import { THING_STATES, ThingsSetSchema } from "./things-ipc.js";
import { deafIn } from "./things-view.js";
import type { Shown } from "./shown.js";
import { isThingTrait, saidMeasured, THING_KINDS, type ThingTrait } from "./things.js";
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

/** So long at most is anything that the owner says in words of a control. */
const SAID_MAX = 512;
const SaidSchema = z.string().min(1).max(SAID_MAX);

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
  /**
   * Whoever looks may not set it, and why; of a yes or no that they may set one way, `only` is the way that they may not.
   * `says` is the why in words, as the owner says it to whoever looks.
   */
  cannot: z.strictObject({ why: z.enum(CONTROL_REFUSALS), only: z.enum(["on", "off"]).optional(), says: SaidSchema.optional() }).optional(),
  /**
   * What it is called, in the language of whoever looks: the owner says it (`wordedEntry`), so that a surface with no words
   * of its own calls it as every other does. Absent of a view that a page made for itself.
   */
  label: SaidSchema.optional(),
  /**
   * It stands in its entry's head, and is no row of its own: `switch`, what the entry is switched by; `amount`, what is said
   * beside that while it is on, as how bright a lamp is. The owner marks them of a whole entry, whatever part of it is
   * looked at: one outlet of a strip is no strip's switch.
   */
  head: z.enum(["switch", "amount"]).optional(),
  /** Of a colour: the colours that people name, to press, each with its word in the language of whoever looks. */
  colours: z
    .array(z.strictObject({ id: z.string().min(1).max(32), label: SaidSchema, hue: z.number(), saturation: z.number() }))
    .max(32)
    .optional(),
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
 * How a device's setting is, as any control's `now`: what is in force, what was chosen where that is something else, and
 * whether its device has yet to answer. A card, a settings page and a phone say the one sentence of it (`controlNote`).
 */
export const settingNow = ({
  said,
  wanted,
  waits,
}: Pick<ShownDeviceSetting, "said" | "wanted" | "waits">): Pick<ControlNow, "value" | "wanted" | "waits"> =>
  definedOnly({
    value: said?.value,
    wanted: wanted === undefined || wanted === said?.value ? undefined : wanted,
    waits: waits ? (true as const) : undefined,
  });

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

/** Under this many kelvin a white light is called warm here, and from this many cool; between them it is neither. */
const TONE_NEUTRAL_K = 3_500;
const TONE_COOL_K = 5_000;
/** How warm a white light of `kelvin` is, in a word. */
export const whiteTone = (kelvin: number): "warm" | "neutral" | "cool" =>
  kelvin < TONE_NEUTRAL_K ? "warm" : kelvin < TONE_COOL_K ? "neutral" : "cool";
/** Whether a lamp shows a colour: one in white says a colour with nothing in it, and the white that it had is not in use. */
export const isColoured = (colour: unknown): boolean => isColour(colour) && colour.saturation > 0;
/** Whether a control sets how warm a white light is: an amount in kelvin between a least and a most. */
export const isWhiteTone = ({ kind, unit }: Pick<ControlView, "kind" | "unit">): boolean => kind === "level" && unit === "K";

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
  return nameAsWords(view.ref.name);
}

/** A name that a program gave, as words where nobody wrote any for it: `new_network` is "New network". */
export function nameAsWords(name: string): string {
  const words = name.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export const isColour = (value: unknown): value is { readonly hue: number; readonly saturation: number } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { hue?: unknown }).hue === "number" &&
  typeof (value as { saturation?: unknown }).saturation === "number";

/** Which of the colours that people name `value` is; undefined of one that is none of them, or no colour. */
export const namedColour = (value: unknown): ControlColour | undefined =>
  isColour(value) ? CONTROL_COLOURS.find((one) => one.hue === value.hue && one.saturation === value.saturation) : undefined;

/** Words inside a line begin small where they begin with a plain word: "CO₂" and "Wi-Fi signal" stay as they are. */
const small = (locale: Locale, words: string): string =>
  /^\p{Lu}\p{Ll}*(?:\s|$)/u.test(words) ? `${words.charAt(0).toLocaleLowerCase(locale)}${words.slice(1)}` : words;

/**
 * How `value` of a control is said: "on", "open", "21.4 °C", "3 days", "warm". A yes or no goes by what is watched, where Tavi
 * has words for that, and is a plain yes or no of anything else that is only read. A value that nobody knows is said so.
 */
export function valueWords(
  core: CanvasCoreT,
  locale: Locale,
  view: ControlView,
  value: unknown,
  /** `inLine`: among other values in one line, where a word begins small and no dot stands inside a value. */
  { inLine = false }: { readonly inLine?: boolean } = {},
): string {
  if (typeof value === "boolean") {
    const way = value ? "on" : "off";
    if (view.kind === "toggle") return core(`control.${way}`);
    return isStateKind(view.of) ? core(`control.state.${view.of}.${way}`) : core(value ? "control.yes" : "control.no");
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    // Nobody knows which end of a scale of kelvin is the warm one: the word says it, and the figure follows.
    if (isWhiteTone(view)) {
      const tone = core(`control.tone.${whiteTone(value)}`);
      const figure = figureWords(locale, value, view.unit);
      return inLine
        ? core("control.toneInLine", { tone: small(locale, tone), value: figure })
        : core("control.tone", { tone, value: figure });
    }
    // What a thing's meter says, and what a board reads of a kind that the home keeps, is cut as an answer about it cuts
    // it, so that a card and the words above it say one figure. What is set is as it was set.
    const trait = traitOf(view);
    const figure = trait !== undefined ? saidMeasured(trait, value) : view.kind === "reading" ? keptReading(view.of, value) : value;
    // How long something has run is said about; how long it is set to, as it is.
    return (view.kind === "reading" ? aboutHowLong(locale, figure, view.unit) : undefined) ?? figureWords(locale, figure, view.unit);
  }
  if (typeof value === "string" && value !== "") return value;
  if (isColour(value)) {
    // One of the colours that people name is said by its name: nobody reads a hue in degrees.
    const named = namedColour(value);
    if (named !== undefined) return inLine ? small(locale, core(`control.colour.${named.id}`)) : core(`control.colour.${named.id}`);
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
 * that Tavi has words for. Something that is only told to do is named, with or without values. `reach` is why the entry
 * does not answer now, in the owner's words: then the line says that, "Floor lamp: cannot be reached", and no value, since
 * the last that was heard of it is not how it is.
 */
export function controlWords(
  core: CanvasCoreT,
  locale: Locale,
  name: string | undefined,
  shown: readonly ControlShown[],
  { values = true, reach }: { readonly values?: boolean; readonly reach?: string | undefined } = {},
): string {
  const said = ({ view, value }: ControlShown): string => valueWords(core, locale, view, value, { inLine: true });
  const title = (view: ControlView): string => controlTitle(core, locale, view);
  const own = shown.filter(({ view }) => view.called === undefined);
  const inLine = (words: string): string => small(locale, words);
  const away = reach === undefined || !values ? undefined : inLine(reach);
  const parts =
    away !== undefined
      ? own.length === 0
        ? []
        : [away]
      : own.map((one, at) => {
          if (!values || one.view.kind === "command") return inLine(title(one.view));
          const bare = traitOf(one.view) !== undefined || (at === 0 && one.view.kind === "state" && isStateKind(one.view.of));
          return bare ? said(one) : core("control.named", { title: inLine(title(one.view)), value: said(one) });
        });
  const named = shown.flatMap((one) =>
    one.view.called === undefined
      ? []
      : [values ? core("control.line", { name: one.view.called, values: away ?? said(one) }) : one.view.called],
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
 * value that is too old to go by is not said as how it is, and of an entry that does not answer the line says that and no
 * value. What is not among `entries` is left out: it is there no more, or it is not theirs who reads.
 */
export function shownWords(
  core: CanvasCoreT,
  locale: Locale,
  entries: readonly (Pick<CatalogueEntry, "id" | "name" | "is" | "types" | "room"> & { readonly views: readonly ControlView[] })[],
  shown: readonly Shown[],
  now?: readonly Pick<ControlNow, "value" | "stale" | "state" | "reach" | "idle">[],
): string {
  const byEntry = new Map<string, { readonly name: string | undefined; readonly its: ControlShown[]; reach?: string }>();
  shown.forEach(({ ref }, at) => {
    const shownAs = viewAt(entries, ref);
    if (shownAs === undefined) return;
    const { entry, view } = shownAs;
    const line = byEntry.get(entry.id) ?? { name: entryTitle(core, entry), its: [] };
    byEntry.set(entry.id, line);
    const told = now?.[at];
    // It does not answer: an entry is out of reach as a whole, whichever of its controls says so.
    const isOut = told?.state !== undefined && told.state !== "there";
    if (isOut) line.reach ??= told.reach ?? core(`things.reach.${told.state}`);
    // What is not how the thing is now has no place in a line of how it is: the white that a lamp in a colour had, and
    // the colour of a lamp in a white, which is none. Of one that does not answer it stays, so that the line says so.
    if (!isOut && (told?.idle === true || (isColour(told?.value) && !isColoured(told?.value)))) return;
    const value = told?.stale === true ? undefined : told?.value;
    line.its.push(value === undefined ? { view } : { view, value });
  });
  return [...byEntry.values()]
    .map(({ name, its, reach }) => controlWords(core, locale, name, its, { values: now !== undefined, reach }))
    .filter((words) => words !== "")
    .join(" · ");
}

/**
 * An entry as it is sent to whoever looks: what it can be read for, set to and told to do, and each of those that is a
 * control as a view. `label` is what it is called where its controls are shown, in the language of whoever looks
 * (`entryTitle`): absent of what has no name and is of no kind that Tavi has a word for.
 */
export const LookedEntrySchema = CatalogueEntrySchema.extend({
  views: z.array(ControlViewSchema).max(CAPABILITIES_MAX),
  label: SaidSchema.optional(),
});
export type LookedEntry = Readonly<z.infer<typeof LookedEntrySchema>>;
/**
 * The catalogue as it is sent to whoever asks to look. `written`: the language that its words are in, and the time zone
 * that the home's times are written in, each as `11:24` on a clock of 24 hours and a day as `Thu 31 Dec`: a surface that
 * writes a time of its own beside these words writes it so.
 */
export const CatalogueSchema = z.strictObject({
  entries: z.array(LookedEntrySchema).max(4_096),
  written: z.strictObject({ locale: z.enum(SUPPORTED_LOCALES), zone: z.string().min(1).max(64) }).optional(),
});
export type Catalogue = Readonly<z.infer<typeof CatalogueSchema>>;

/**
 * What of a thing or a group stands in the head of its card: what it is switched by, where it has one such and no more, and
 * with that how much it is on, where that is one too. A board's own entry has no head, whatever its settings are called:
 * `wordedEntry` asks of a control's trait first.
 */
function headOfEntry(whole: Pick<CatalogueEntry, "capabilities">): {
  readonly switch?: Capability;
  readonly amount?: Capability;
} {
  const only = (name: ThingTrait): Capability | undefined => {
    const all = whole.capabilities.filter((one) => one.sort === "set" && one.name === name);
    return all.length === 1 ? all[0] : undefined;
  };
  const lead = only("onOff");
  return definedOnly({ switch: lead, amount: lead === undefined ? undefined : only("level") });
}

/**
 * What `amount` of a thing or a group is switched by, where `amount` is how much it is on: the one switch of the same part.
 * How bright a lamp is says little of a lamp that may be off, so whoever shows the amount shows the switch before it; of a
 * dimmer of several channels, each channel's own. A board's settings are no thing's traits, and have none.
 */
export function switchOfAmount(whole: Pick<CatalogueEntry, "id" | "capabilities">, amount: Capability): Capability | undefined {
  if (isDeviceEntry(whole.id) || amount.sort !== "set" || amount.name !== "level") return undefined;
  const all = whole.capabilities.filter((one) => one.sort === "set" && one.name === "onOff" && (one.part ?? "") === (amount.part ?? ""));
  return all.length === 1 ? all[0] : undefined;
}

/**
 * An entry as the owner says it to whoever looks: what it is called, what each of its controls is called, why one is not
 * theirs to set, the colours that one offers by their names, and what of it stands in its head. What a light or a plug is
 * switched by is its head's where it has one such and no more, and so is how bright it is: the outlets of a strip are each
 * a row. `whole` is the entry with all that it has, where `entry` is a part that was looked at: what stands in a head is
 * counted there.
 */
export function wordedEntry(
  core: CanvasCoreT,
  locale: Locale,
  entry: LookedEntry,
  whole: Pick<CatalogueEntry, "capabilities"> = entry,
): LookedEntry {
  const heads = headOfEntry(whole);
  const headOf = (view: ControlView): NonNullable<ControlView["head"]> | undefined => {
    const trait = view.ref.sort === "set" && heads.switch !== undefined ? traitOf(view) : undefined;
    return trait === "onOff" ? "switch" : trait === "level" && heads.amount !== undefined ? "amount" : undefined;
  };
  const colours = CONTROL_COLOURS.map(({ id, hue, saturation }) => ({ id, label: core(`control.colour.${id}`), hue, saturation }));
  const label = entryTitle(core, entry);
  return {
    ...entry,
    ...(label === undefined ? {} : { label }),
    views: entry.views.map((view) => ({
      ...view,
      label: controlTitle(core, locale, view),
      ...definedOnly({ head: headOf(view), colours: view.kind === "colour" ? colours : undefined }),
      ...(view.cannot === undefined ? {} : { cannot: { ...view.cannot, says: core(`control.cannot.${view.cannot.why}`) } }),
    })),
  };
}

/**
 * Why how something is now is not told to whoever asks: it is told to admins; it is told to no page, as who is in a room;
 * they have no such thing, which is also what is said of one that is somebody else's; or the thing is theirs and has nothing
 * that is called so, which is not to say that it ever had.
 */
export const CONTROL_UNTOLD = ["admin", "nobody", "gone", "nothing"] as const;
export type ControlUntold = (typeof CONTROL_UNTOLD)[number];
/** Whether whoever asks has no such control to be shown: the thing is none of theirs, or has nothing that is called so. */
export const hasNoSuch = (now: { readonly untold?: ControlUntold | undefined } | undefined): boolean =>
  now?.untold === "gone" || now?.untold === "nothing";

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
  /**
   * Its value is the last that it had, and is not how the thing is now: something else of the same thing has taken its
   * place, as a lamp in a colour still says the white that it had. Setting it puts it in force again.
   */
  idle: z.literal(true).optional(),
  untold: z.enum(CONTROL_UNTOLD).optional(),
  /**
   * `value` in words, in the language of whoever asks: "on", "open", "2,000 W", and "not known" while nobody has said it.
   * The owner says it (`saidNow`), so that every surface says the same figure. Absent where it is not told, and of what is
   * only told to do.
   */
  said: SaidSchema.optional(),
  /**
   * What else there is to say of it now, in one line: why it is not told; what is in force where something else was
   * chosen; how long ago it was said, once that is too long to go by; for how long a state has been so.
   */
  note: SaidSchema.optional(),
  /** That its entry does not answer now, in the few words that stand in its head: "Cannot be reached". */
  reach: SaidSchema.optional(),
});
export type ControlNow = Readonly<z.infer<typeof ControlNowSchema>>;

/**
 * A time of day as the home writes it: "11:24", on a clock of 24 hours, in the time zone that its times are written in.
 * In a zone that nobody knows, as the clock of whoever reads has it.
 */
export function clockWords(zone: string | undefined, atMs: number): string {
  return clockOf(zone).format(atMs);
}

/** One for each zone: a card says a time at every drawing, and making one is not cheap. */
const clocks = new Map<string | undefined, Intl.DateTimeFormat>();
function clockOf(zone: string | undefined): Intl.DateTimeFormat {
  const kept = clocks.get(zone);
  if (kept !== undefined) return kept;
  const made = (timeZone: string | undefined): Intl.DateTimeFormat =>
    new Intl.DateTimeFormat("en-GB", { ...definedOnly({ timeZone }), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  let clock: Intl.DateTimeFormat;
  try {
    clock = made(zone);
  } catch {
    clock = made(undefined);
  }
  clocks.set(zone, clock);
  return clock;
}

/** What a press at a control did, and when: "Switched off here, 11:14", "Set to 40% here, 11:14". */
export function didWords(core: CanvasCoreT, locale: Locale, zone: string, view: ControlView, value: CapabilityValue, atMs: number): string {
  const time = clockWords(zone, atMs);
  if (view.kind === "toggle" && typeof value === "boolean") return core(value ? "control.did.on" : "control.did.off", { time });
  return core("control.did.set", { value: valueWords(core, locale, view, value, { inLine: true }), time });
}

/** The first letter large, as words stand at the head of a line: "On", "Включено". */
export const headWords = (locale: Locale, words: string): string => `${words.charAt(0).toLocaleUpperCase(locale)}${words.slice(1)}`;

/** How long ago `ms` was, about: "3 minutes". */
const aboutAgo = (locale: Locale, ms: number): string => aboutHowLong(locale, Math.round(ms / 1_000), "s") ?? "";

/** Whether two values are one: two colours of one hue and strength are, though each is an object of its own. */
const isSameValue = (one: CapabilityValue | undefined, other: CapabilityValue | undefined): boolean =>
  one === other || (isColour(one) && isColour(other) && one.hue === other.hue && one.saturation === other.saturation);

/** Round the circle of hues, and the most that a colour has of one. */
const HUE_SPAN = 360;
const SATURATION_SPAN = 100;
/** How near two amounts are that a device made one of: a fiftieth of what lies between their ends. */
const NEAR_PARTS = 50;

/**
 * Whether how it is now is what a press set it to. A device rounds what it is told to what it can do, so an amount is the
 * same within a fiftieth of its span, and a colour within as much of the circle of hues and of its strength.
 */
export function isAsSet(
  view: Pick<ControlView, "min" | "max"> | undefined,
  set: CapabilityValue,
  now: CapabilityValue | undefined,
): boolean {
  if (typeof set === "number" && typeof now === "number") {
    const near = view?.min === undefined || view.max === undefined ? 0 : (view.max - view.min) / NEAR_PARTS;
    return Math.abs(set - now) <= near;
  }
  if (!isColour(set) || !isColour(now)) return set === now;
  const apart = Math.abs(set.hue - now.hue) % HUE_SPAN;
  // Hue goes round.
  return (
    Math.min(apart, HUE_SPAN - apart) <= HUE_SPAN / NEAR_PARTS && Math.abs(set.saturation - now.saturation) <= SATURATION_SPAN / NEAR_PARTS
  );
}

/**
 * The one line that stands under a control for how it is now; undefined where there is nothing to add to its value. Of
 * what is not in the home any more there is no view, and the line says so all the same.
 */
export function controlNote(core: CanvasCoreT, locale: Locale, view: ControlView | undefined, now: ControlNow): string | undefined {
  if (now.untold !== undefined) return core(`control.untold.${now.untold}`);
  if (view === undefined) return undefined;
  const said = (value: CapabilityValue): string => valueWords(core, locale, view, value);
  if (now.wanted !== undefined && !isSameValue(now.wanted, now.value)) {
    // Only what a device has not answered yet is still to come: what it refused or made something else of is not.
    const key = now.waits === true ? "control.wanted" : "control.chosen";
    return now.value === undefined
      ? core(`${key}Alone`, { wanted: said(now.wanted) })
      : core(key, { value: said(now.value), wanted: said(now.wanted) });
  }
  if (now.stale === true && now.ageMs !== undefined) return core("control.old", { age: aboutAgo(locale, now.ageMs) });
  if (now.idle === true && isWhiteTone(view)) return core("control.idle.tone");
  if (view.kind === "state" && now.value !== undefined && now.sinceMs !== undefined)
    return core("control.since", { age: aboutAgo(locale, now.sinceMs) });
  return undefined;
}

/** How one control is now, with the owner's words for it: its value, what else there is to say, and why its entry does not answer. */
export function saidNow(core: CanvasCoreT, locale: Locale, view: ControlView | undefined, now: ControlNow): ControlNow {
  const isSaid = view !== undefined && view.kind !== "command" && now.untold === undefined;
  // Words that it came with are of how it was: none of them outlives what it says now.
  const { said: _said, note: _note, reach: _reach, ...told } = now;
  return {
    ...told,
    ...definedOnly({
      said: isSaid ? valueWords(core, locale, view, told.value) : undefined,
      note: controlNote(core, locale, view, told),
      reach: told.state === undefined || told.state === "there" ? undefined : core(`things.reach.${told.state}`),
    }),
  };
}

/** What `read` answers: one of each that was asked for, in the order asked. */
export const CatalogueReadSchema = z.strictObject({ now: z.array(ControlNowSchema).max(READ_AT_ONCE) });
export type CatalogueRead = Readonly<z.infer<typeof CatalogueReadSchema>>;

/**
 * The last 24 hours of one capability: what the home kept of it, and no figure of anybody's making. Without `steps` where it
 * is not remembered; with every one of them null where it is, and nothing of it was kept in them (it is remembered since a
 * moment ago, or was not heard of); `untold` as a `read` of it says.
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

/**
 * What `do` answers: how it is now (of a light switched off by a brightness of none, the brightness that it comes back
 * to, and `did` says the switching off), and of things what became of each, as `things` `set` says it. `wrong`: what is wrong
 * where one that was told did not do it, in the owner's words. `did`: what the press did and when, in one line that
 * stays under its control for as long as that is how it is; none where it was not done, or waits (`doneWords`).
 */
export const CatalogueDoneSchema = z.strictObject({
  now: ControlNowSchema,
  things: ThingsSetSchema.optional(),
  wrong: SaidSchema.optional(),
  did: SaidSchema.optional(),
});
export type CatalogueDone = Readonly<z.infer<typeof CatalogueDoneSchema>>;

/**
 * What `do` answers in words, by one rule for an owner and for whatever stands in for one: what is wrong where a thing
 * that was told did not do it, else what was done and when; and neither of what waits for its device, which its own
 * words say.
 */
export function doneWords(
  { core, locale, zone }: { readonly core: CanvasCoreT; readonly locale: Locale; readonly zone: string },
  view: ControlView | undefined,
  value: CapabilityValue,
  { now, things }: Pick<CatalogueDone, "now" | "things">,
  atMs: number,
): Pick<CatalogueDone, "wrong" | "did"> {
  const wrong = things === undefined ? undefined : deafIn(things, core);
  const did =
    view === undefined || wrong !== undefined || now.wanted !== undefined ? undefined : didWords(core, locale, zone, view, value, atMs);
  return definedOnly({ wrong, did });
}
