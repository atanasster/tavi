import {
  capabilityAt,
  catalogueOf,
  isMembers,
  lookedAt,
  type CapabilityRef,
  type CatalogueEntry,
  type CataloguePayload,
} from "./catalogue.js";
import {
  caredCannot,
  doneWords,
  heldView,
  isColoured,
  requestOf,
  saidNow,
  viewAt,
  viewsOf,
  wordedEntry,
  type Catalogue,
  type CatalogueDays,
  type CatalogueDone,
  type CatalogueRead,
  type ControlNow,
  type ControlRequest,
  type LookedEntry,
} from "./controls.js";
import { keyedError } from "./errors.js";
import { lastDayFrom } from "./home-charts.js";
import type { Locale } from "./i18n.js";
import type { CanvasCoreT } from "./locales/core-canvas.js";
import { HOME_HISTORY_STEP_S } from "./home-history.js";
import type { ThingNow, ThingsList, ThingsSet } from "./things-ipc.js";
import { keptOf } from "./things.js";
import { definedOnly } from "./util.js";

/** The rooms and things of a home as its `things` list shows them. */
export interface PlayedList {
  readonly rooms: readonly Pick<ThingsList["rooms"][number], "name">[];
  readonly things: readonly ThingNow[];
}

/**
 * The `catalogue` request of a home that is played: the demonstration in the phone app, and a page under test. An owner makes
 * its catalogue of the home itself and asks each value where it is kept; a played home has only the list that it shows. The
 * catalogue is made of that list by the owner's own functions, so that what is drawn over a played home is what a real one
 * would draw, and a value is set by the very request that the owner would make of it.
 */
export interface PlayedHome {
  readonly list: () => Promise<PlayedList>;
  /** Its own `things` `set`. */
  readonly set: (payload: ControlRequest["payload"]) => Promise<ThingsSet>;
  /** Whoever looks is no admin: what somebody is asked about is not theirs to set, and what the home draws is not shown them. */
  readonly isMember?: boolean | undefined;
  /**
   * What it is all said in, as an owner says it to whoever asks: their language, and the time zone that the home's times are
   * written in. A played home that is given none says nothing in words, and whoever draws it says them by the same rules.
   */
  readonly words?: { readonly core: CanvasCoreT; readonly locale: Locale; readonly zone: string } | undefined;
}

/**
 * The ends of a white as a home keeps them, where the list says between which kelvin it goes: the most kelvin are the fewest
 * mireds. With them its white is an amount between two ends, as it is in a home that is not played.
 */
const miredsOf = ({ kelvin }: Pick<ThingNow["has"][number], "kelvin">): { readonly mireds?: [number, number] } =>
  kelvin === undefined ? {} : { mireds: [keptOf("colorTemp", Math.max(...kelvin)), keptOf("colorTemp", Math.min(...kelvin))] };

/** All that a played home has, each entry with its controls and why whoever looks may not set one. */
export function lookedOfThings({ rooms, things }: PlayedList, isMember = false): readonly LookedEntry[] {
  const home = {
    rooms: rooms.map(({ name }, at) => ({ id: `r${String(at + 1)}`, name })),
    things: things
      .filter(({ isNew }) => isNew !== true)
      .map(({ id, kind, name, foreign, room, holds, remember, has }) => ({
        ...{ id, kind, has: has.map((its) => ({ part: its.part, is: its.trait, ...miredsOf(its) })) },
        ...definedOnly({ name, foreign, room, holds, remember }),
      })),
  };
  return catalogueOf({ home, devices: [] }).flatMap((whole): readonly LookedEntry[] => {
    const capabilities = isMember ? whole.capabilities.filter((capability) => isMembers(whole, capability)) : whole.capabilities;
    if (capabilities.length === 0 && whole.capabilities.length > 0) return [];
    const entry = { ...whole, capabilities };
    const views = viewsOf(entry).map((view) => {
      const capability = capabilityAt([entry], view.ref);
      return heldView(view, isMember && capability !== undefined ? caredCannot(capability) : undefined);
    });
    return [{ ...entry, views }];
  });
}

/**
 * How one capability of a played home is now: a thing's as its list says it, and of several that are one as those that answer
 * say. One that whoever looks is not shown is gone for them, and one that is there has nothing of a name that it has not, as
 * an owner answers.
 */
export function nowOfThings(things: readonly ThingNow[], entries: readonly CatalogueEntry[], ref: CapabilityRef): ControlNow {
  const entry = entries.find(({ id }) => id === ref.entry);
  if (entry === undefined) return { untold: "gone" };
  if (capabilityAt([entry], ref) === undefined) return { untold: "nothing" };
  const its = things.filter(({ id }) => (entry.members ?? [entry.id]).includes(id));
  const said = its
    .filter(({ state }) => state === "there")
    .flatMap(({ has }) => has.filter(({ trait, part }) => trait === ref.name && (ref.part === undefined || part === ref.part)))
    .flatMap(({ value }) => (value === undefined ? [] : [value]));
  // Those that are one are on where one of them is.
  const value = entry.is === "group" && ref.name === "onOff" ? said.includes(true) : said[0];
  if (entry.is === "group") return definedOnly({ value });
  // A lamp in a colour still says the white that it had.
  const isIdle =
    ref.name === "colorTemp" &&
    its.some(({ has }) => has.some(({ trait, part, value: colour }) => trait === "color" && part === ref.part && isColoured(colour)));
  return definedOnly({ value, state: its[0]?.state, idle: isIdle ? (true as const) : undefined });
}

export async function playedCatalogue(
  home: PlayedHome,
  payload: CataloguePayload,
): Promise<Catalogue | CatalogueRead | CatalogueDays | CatalogueDone> {
  const list = await home.list();
  const entries = lookedOfThings(list, home.isMember);
  const { words } = home;
  /** How one is now, in the owner's words where it has them. */
  const nowOf = (things: readonly ThingNow[], ref: CapabilityRef): ControlNow => {
    const now = nowOfThings(things, entries, ref);
    return words === undefined ? now : saidNow(words.core, words.locale, viewAt(entries, ref)?.view, now);
  };
  switch (payload.action) {
    case "look": {
      // Of given capabilities an entry has those alone, and their controls with them.
      const looked = lookedAt(entries, payload).flatMap((kept): LookedEntry[] => {
        const whole = entries.find(({ id }) => id === kept.id);
        const one = { ...kept, views: (whole?.views ?? []).filter(({ ref }) => capabilityAt([kept], ref) !== undefined) };
        // What stands in its head goes by all that it has, whatever part of it was asked for.
        return [words === undefined ? one : wordedEntry(words.core, words.locale, one, whole)];
      });
      return { entries: looked, ...(words === undefined ? {} : { written: { locale: words.locale, zone: words.zone } }) };
    }
    case "read":
      return { now: payload.refs.map((ref) => nowOf(list.things, ref)) };
    case "day":
      // A home that is played remembers nothing: no day of anything is drawn in it.
      return { from: lastDayFrom(Date.now()), stepMs: HOME_HISTORY_STEP_S * 1_000, days: payload.refs.map(() => ({})) };
    case "do": {
      const { ref, value } = payload;
      // As an owner does: what is read is not set, and it is one capability of what the home has, and no other.
      if (ref.sort === "do") throw keyedError("NOT_AUTHORIZED", "error.catalogue.inChat", { name: ref.name });
      if (ref.sort === "read") throw keyedError("INVALID_INPUT", "error.catalogue.notSet", { name: ref.name });
      const asked = capabilityAt(entries, ref) === undefined ? undefined : requestOf(entries, ref, value);
      // A played home has things, and no device whose setting a page of it would set.
      if (asked?.command !== "things") throw keyedError("NOT_FOUND", "error.catalogue.unknown", { entry: ref.entry });
      const things = await home.set(asked.payload);
      const now = nowOf((await home.list()).things, ref);
      const done = { now, things };
      // As an owner says it: what is wrong where it was not done, and else what was done and when.
      return words === undefined ? done : { ...done, ...doneWords(words, viewAt(entries, ref)?.view, value, done, Date.now()) };
    }
  }
}
