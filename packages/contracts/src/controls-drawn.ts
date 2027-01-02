import { CAPABILITIES_MAX, DAYS_AT_ONCE, READ_AT_ONCE, refKey, type CapabilityRef, type CatalogueEntry } from "./catalogue.js";
import {
  headWords,
  type Catalogue,
  type CatalogueDays,
  type CatalogueRead,
  type ControlDay,
  type ControlKind,
  type ControlNow,
  type ControlRefusal,
  type ControlView,
  type LookedEntry,
} from "./controls.js";
import type { Locale } from "./i18n.js";
import type { CanvasCoreT } from "./locales/core-canvas.js";
import type { ThingLine } from "./things-view.js";
import type { ThingKind } from "./things.js";
import { definedOnly } from "./util.js";

/**
 * As what one control is drawn, on a page and on a phone alike: by its kind, but for one whose value whoever looks is not
 * told, and one that they may not set. A switch that is an admin's to press is a switch still, which stands still: how it is
 * shows at a glance. Anything else that nobody sets from here is said in words, with why.
 */
export type ControlDrawn = ControlKind | "untold" | "held";
export function drawnAs(view: Pick<ControlView, "kind" | "cannot">, now: ControlNow | undefined): ControlDrawn {
  if (now?.untold !== undefined) return "untold";
  if (view.kind === "reading" || view.kind === "state" || view.kind === "command" || view.cannot === undefined) return view.kind;
  return view.kind === "toggle" && view.cannot.why === "admin" ? "toggle" : "held";
}

/**
 * The controls of the home as a page or a phone has read them: what the owner showed whoever looks of each entry, and how
 * each is now. A line of a list is drawn from these, and from nothing that the list itself says of a value.
 */
export interface ControlsRead {
  readonly entries: readonly LookedEntry[];
  /** How one is now; undefined until it is read. */
  readonly now: (ref: CapabilityRef) => ControlNow | undefined;
}

/** The last 24 hours of one capability as a page draws them: when they began, how long each part of them is, and the parts. */
export interface ShownDay extends Pick<CatalogueDays, "from" | "stepMs"> {
  readonly steps: NonNullable<ControlDay["steps"]>;
}

/**
 * The day of each of `refs` that has one, by `refKey`, asked of the owner with as few requests as take them all. One that is
 * not remembered, or that whoever asks is not told of, has none; one that is remembered and in which nothing was heard
 * has its steps, all of them empty.
 */
export async function daysOfAll(
  refs: readonly CapabilityRef[],
  ask: (refs: readonly CapabilityRef[]) => Promise<CatalogueDays>,
): Promise<ReadonlyMap<string, ShownDay>> {
  const days = new Map<string, ShownDay>();
  for (let at = 0; at < refs.length; at += DAYS_AT_ONCE) {
    const asked = refs.slice(at, at + DAYS_AT_ONCE);
    const { from, stepMs, days: answered } = await ask(asked);
    for (const [index, ref] of asked.entries()) {
      const steps = answered[index]?.steps;
      if (steps !== undefined) days.set(refKey(ref), { from, stepMs, steps });
    }
  }
  return days;
}

/**
 * How each of `refs` is now, by `refKey`: asked of the owner with as few requests as take them all, since one request takes
 * only so many.
 */
export async function nowOfAll(
  refs: readonly CapabilityRef[],
  read: (refs: readonly CapabilityRef[]) => Promise<Pick<CatalogueRead, "now">>,
): Promise<ReadonlyMap<string, ControlNow>> {
  const now = new Map<string, ControlNow>();
  for (let at = 0; at < refs.length; at += READ_AT_ONCE) {
    const asked = refs.slice(at, at + READ_AT_ONCE);
    const answered = await read(asked);
    for (const [index, ref] of asked.entries()) {
      const one = answered.now[index];
      if (one !== undefined) now.set(refKey(ref), one);
    }
  }
  return now;
}

/**
 * The entries of `refs` as the owner shows them to whoever asks, each with those of its controls that were asked for:
 * looked at with as few requests as take them all. An entry asked for in two requests is there twice, in parts.
 */
export async function lookedOfAll(
  refs: readonly CapabilityRef[],
  look: (refs: readonly CapabilityRef[]) => Promise<Pick<Catalogue, "entries">>,
): Promise<readonly LookedEntry[]> {
  const entries: LookedEntry[] = [];
  for (let at = 0; at < refs.length; at += CAPABILITIES_MAX) entries.push(...(await look(refs.slice(at, at + CAPABILITIES_MAX))).entries);
  return entries;
}

/**
 * The controls of the home as they were read at one time: each entry as the owner showed it, and how each control was then, by
 * `refKey`. `written`: the language of the owner's words and the time zone that the home's times are written in, where it
 * said them. `at`: when it was read, by the clock of whoever read it; nothing that was never read has one.
 */
export interface ControlsSnapshot {
  readonly entries: readonly LookedEntry[];
  readonly now: ReadonlyMap<string, ControlNow>;
  readonly written?: Catalogue["written"];
  readonly at?: number;
}
export const NO_CONTROLS: ControlsSnapshot = { entries: [], now: new Map() };
export const controlsOf = ({ entries, now }: ControlsSnapshot): ControlsRead => ({ entries, now: (ref) => now.get(refKey(ref)) });

/**
 * Reads the controls of a home's lights, plugs and meters, and how each is now. Its devices are left out: a device has pages of
 * its own for what a board says and is set to. `look` and `read` ask the owner, and throw where it refuses.
 */
export async function readThingControls(
  look: () => Promise<Pick<Catalogue, "entries" | "written">>,
  read: (refs: readonly CapabilityRef[]) => Promise<Pick<CatalogueRead, "now">>,
): Promise<ControlsSnapshot> {
  const looked = await look();
  const entries = looked.entries.filter(({ is }) => is !== "device");
  const refs = entries.flatMap(({ views }) => views.map(({ ref }) => ref));
  const now = await nowOfAll(refs, read);
  return { entries, now, at: Date.now(), ...definedOnly({ written: looked.written }) };
}

/** The entry of one line of a list: the thing's own, or that of the several `ids` that are one to say. */
export function entryOfLine<Entry extends CatalogueEntry>(entries: readonly Entry[], ids: readonly string[]): Entry | undefined {
  const [first] = ids;
  if (ids.length === 1) return entries.find(({ id }) => id === first);
  return entries.find(
    ({ is, members }) => is === "group" && members?.length === ids.length && members.every((id) => ids.includes(id)) === true,
  );
}

/**
 * The entries of the things `ids` that are one line of a list: the one that the home has for them, or each thing's own where
 * it has no one entry for them, as for several of one name that stand in no room.
 */
export function entriesOfLine<Entry extends CatalogueEntry>(entries: readonly Entry[], ids: readonly string[]): readonly Entry[] {
  const own = entryOfLine(entries, ids);
  return own === undefined ? ids.flatMap((id) => entryOfLine(entries, [id]) ?? []) : [own];
}

/** Those of a kind in a room as one, where the room has several: what "all lights" switches. */
export const entryOfRoom = <Entry extends CatalogueEntry>(entries: readonly Entry[], room: string, kind: ThingKind): Entry | undefined =>
  entries.find((one) => one.is === "group" && one.name === undefined && one.room === room && one.types.includes(kind));

/** The first control of `entry` that is called `name`: what a light or a plug has goes by the name of its trait. */
export const viewNamed = (entry: Pick<LookedEntry, "views"> | undefined, name: string): ControlView | undefined =>
  entry?.views.find(({ ref }) => ref.name === name);

/** One control of a line of a list, with what tells it from the others where the line has several of its name. */
export interface LineView {
  readonly view: ControlView;
  readonly which?: string;
}

/**
 * The controls of the things `ids` that are one line of a list, or those of them called `name`: those of the one entry that
 * the home has for them, one for each part that has it, as a strip of outlets has a switch each. Several of one name that
 * stand in no room are no one entry of the home: then each of them has its own. Where the line has several of one name, each
 * says which of them it is: its part, or where it stands in the line.
 */
export function viewsOfLine(entries: readonly LookedEntry[], ids: readonly string[], name?: string): readonly LineView[] {
  const own = entryOfLine(entries, ids);
  const views = entriesOfLine(entries, ids).flatMap(({ views: all }) => all.filter(({ ref }) => name === undefined || ref.name === name));
  return views.map((view) => {
    const alike = views.filter(({ ref }) => ref.name === view.ref.name && ref.sort === view.ref.sort);
    if (alike.length < 2) return { view };
    const place = String(alike.indexOf(view) + 1);
    return { view, which: own === undefined ? place : (view.ref.part ?? place) };
  });
}

/**
 * Whether whoever looks may not set it to `next`. A yes or no may be refused one way alone: then the view names the way that
 * is refused.
 */
export function isRefused({ cannot }: Pick<ControlView, "cannot">, next: boolean): boolean {
  if (cannot === undefined) return false;
  return cannot.only === undefined || cannot.only === (next ? "on" : "off");
}
/** Why they may not, for a page to say under it. */
export const refusedWhy = (view: Pick<ControlView, "cannot">, next: boolean): ControlRefusal | undefined =>
  isRefused(view, next) ? view.cannot?.why : undefined;

/**
 * The watts that the things `ids` draw together, where one of them says what it draws and whoever looks is told: of each, all
 * that its parts draw, as the outlets of a strip do.
 */
export function wattsNow({ entries, now }: ControlsRead, ids: readonly string[]): number | undefined {
  const said = ids
    .flatMap((id) => entryOfLine(entries, [id])?.views ?? [])
    .flatMap(({ ref }) => {
      const watts = ref.name === "power" ? now(ref)?.value : undefined;
      return typeof watts === "number" ? [watts] : [];
    });
  return said.length === 0 ? undefined : said.reduce((sum, one) => sum + one, 0);
}

/** How one line of a list is, as its controls say it: what switches it, whether any of that is on, how bright it is and what it draws. */
export interface LineNow {
  readonly switches: readonly LineView[];
  readonly isOn: boolean;
  /** Whether any of what switches it has said how it is: one that nobody has said is not off, it is not known. */
  readonly isSaid: boolean;
  /** What dims it. */
  readonly levels: readonly LineView[];
  /** As the first of them says it, where it does. */
  readonly brightness?: number;
  readonly watts?: number;
}
/** Whether a line is on, in the words of a list: nothing of one that has no switch, and of one that nobody has said, that. */
export const switchWords = (core: CanvasCoreT, locale: Locale, { switches, isOn, isSaid }: LineNow): string | undefined =>
  switches.length === 0
    ? undefined
    : isSaid
      ? core(isOn ? "things.list.on" : "things.list.off")
      : headWords(locale, core("control.unknown"));
export function lineNow(read: ControlsRead, { all }: Pick<ThingLine, "all">): LineNow {
  const ids = all.map(({ id }) => id);
  const switches = viewsOfLine(read.entries, ids, "onOff").filter(({ view }) => view.kind === "toggle");
  const levels = viewsOfLine(read.entries, ids, "level");
  const [level] = levels;
  const brightness = level === undefined ? undefined : read.now(level.view.ref)?.value;
  return {
    switches,
    isOn: switches.some(({ view }) => read.now(view.ref)?.value === true),
    isSaid: switches.some(({ view }) => read.now(view.ref)?.value !== undefined),
    levels,
    ...definedOnly({ brightness: typeof brightness === "number" ? brightness : undefined, watts: wattsNow(read, ids) }),
  };
}
