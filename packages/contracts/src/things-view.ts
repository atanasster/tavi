import { deviceKey } from "./device-registry.js";
import { OWN_MATTER_SERVER, placeCalled } from "./home.js";
import type { CanvasCoreT } from "./locales/core-canvas.js";
import { THING_APPS, type ThingApp } from "./thing-codes.js";
import { homeNameOf, HomeNameSchema, type HomeHistoryKeep } from "./home-sensors.js";
import { isMeterTrait, type PlugHolds, type ThingKind } from "./things.js";
import type { PowerSum, ThingNow, ThingsList, ThingsPayload, ThingsSet } from "./things-ipc.js";
import { definedOnly } from "./util.js";

/** What the web page and the phone app show alike of the home's things: which are one, how each is, and the name one is offered. */

/**
 * What makes several of them one thing to say, as the three bulbs of a ceiling light: a person gave them one name, in one
 * room.
 */
export const togetherAs = ({
  id,
  kind,
  name,
  foreign,
  room,
}: Pick<ThingNow, "id" | "kind"> & {
  readonly name?: string | undefined;
  readonly foreign?: true | undefined;
  readonly room?: string | undefined;
}): string => (name === undefined || foreign === true ? id : JSON.stringify([kind, room ?? null, deviceKey(name)]));

/** One line of a list: a thing, or the several that are one. The first stands for them. */
export interface ThingLine {
  readonly first: ThingNow;
  readonly all: readonly ThingNow[];
}
export function thingLines(things: readonly ThingNow[]): readonly ThingLine[] {
  const lines = new Map<string, readonly ThingNow[]>();
  for (const thing of things) lines.set(togetherAs(thing), [...(lines.get(togetherAs(thing)) ?? []), thing]);
  return [...lines.values()].flatMap((all) => (all[0] === undefined ? [] : [{ first: all[0], all }]));
}

/** The home's rooms with what stands in each, and last what stands in none. What nobody placed yet is in none of them. */
export function thingsByRoom(
  rooms: readonly { readonly name: string }[],
  things: readonly ThingNow[],
): readonly { readonly room: string | undefined; readonly lines: readonly ThingLine[] }[] {
  const placed = things.filter(({ isNew }) => isNew !== true);
  return [...rooms.map(({ name }) => name), undefined].flatMap((room) => {
    const lines = thingLines(placed.filter((thing) => thing.room === room));
    return lines.length === 0 ? [] : [{ room, lines }];
  });
}

const valueOf = ({ has }: ThingNow, trait: ThingNow["has"][number]["trait"]): unknown => has.find((one) => one.trait === trait)?.value;
const reached = ({ all }: ThingLine): readonly ThingNow[] => all.filter(({ state }) => state === "there");
export const canSwitch = ({ all }: ThingLine): boolean => all.some(({ has }) => has.some(({ trait }) => trait === "onOff"));
/** On where one of them is: what cannot be reached is not. */
export const isOnNow = (line: ThingLine): boolean => reached(line).some((thing) => valueOf(thing, "onOff") === true);
/** How bright it is in percent, as the first that says so. */
export const brightnessOf = (line: ThingLine): number | undefined =>
  reached(line)
    .map((thing) => valueOf(thing, "level"))
    .find((level) => typeof level === "number");
/** The watts they draw together, where one of them measures it. */
export function wattsOf({ all }: ThingLine): number | undefined {
  const watts = all.filter(({ state }) => state === "there").map((thing) => valueOf(thing, "power"));
  const known = watts.filter((one) => typeof one === "number");
  return known.length === 0 ? undefined : known.reduce((sum, one) => sum + one, 0);
}

/** Whether it says what it draws. */
export const isMetered = ({ has }: Pick<ThingNow, "has">): boolean => has.some(({ trait }) => isMeterTrait(trait));
/** The kilowatt-hours of the last seven days, as far as they are known. */
export const weekOf = ({ days }: Pick<PowerSum, "days">): number => days.reduce((sum, { kWh }) => sum + (kWh ?? 0), 0);

/** Whom a change of `line` is for: the one, or the several by the name and the room that they share. */
export const aimedAt = ({ first, all }: ThingLine): { readonly id: string } | { readonly thing: string; readonly room?: string } =>
  all.length === 1 || first.name === undefined
    ? { id: first.id }
    : { thing: first.name, ...(first.room === undefined ? {} : { room: first.room }) };

/** A name for one that has none yet: its kind in `words`, with a number where the room has one called so. */
export function nameOffered(
  words: Readonly<Record<ThingKind, string>>,
  { id, kind, room }: Pick<ThingNow, "id" | "kind"> & { readonly room: string },
  things: readonly ThingNow[],
): string {
  const taken = new Set(
    things.flatMap((one) => (one.id === id || one.name === undefined || (one.room ?? "") !== room ? [] : [deviceKey(one.name)])),
  );
  const named = room === "" ? words[kind] : `${room} ${words[kind].toLocaleLowerCase()}`;
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? named : `${named} ${String(number)}`;
    if (!taken.has(deviceKey(name))) return name;
  }
}

/** What one is called where it is shown: its name, or its kind where it has none. */
export const titleOfThing = ({ name, kind }: Pick<ThingNow, "name" | "kind">, core: CanvasCoreT): string =>
  name ?? core(`things.kind.${kind}`);

export const kindWords = (core: CanvasCoreT): Readonly<Record<ThingKind, string>> => ({
  light: core("things.kind.light"),
  plug: core("things.kind.plug"),
  switch: core("things.kind.switch"),
  meter: core("things.kind.meter"),
  sensor: core("things.kind.sensor"),
});

/** Below ten, its tenths tell a charger that rests from one that works. */
export const wattsSaid = (watts: number, locale: string): string =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: watts < 10 ? 1 : 0 }).format(watts)}\u00a0W`;

export const kWhSaid = (kWh: number, locale: string): string =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: kWh < 10 ? 2 : 1 }).format(kWh)}\u00a0kWh`;

/** For how long all of those that are one are remembered; undefined where one of them is not. */
export const rememberedOf = ({ all }: ThingLine): HomeHistoryKeep | undefined =>
  all.some(({ remember }) => remember === undefined) ? undefined : all.every(({ remember }) => remember === "year") ? "year" : "month";

const allOf = (some: readonly (number | undefined)[]): number | undefined => {
  const known = some.filter((one) => one !== undefined);
  return known.length === 0 ? undefined : known.reduce((sum, one) => sum + one, 0);
};
/** What the several that are one draw and drew together; undefined of none. */
export function sumsTogether(sums: readonly PowerSum[]): PowerSum | undefined {
  const [first] = sums;
  if (first === undefined || sums.length === 1) return first;
  const known = sums.filter(({ days }) => days.length > 0);
  return {
    ...definedOnly({
      watts: allOf(sums.map(({ watts }) => watts)),
      today: allOf(known.map(({ today }) => today)),
      // Of the very same ones that today is of.
      usual: known.some(({ usual }) => usual === undefined) ? undefined : allOf(known.map(({ usual }) => usual)),
      isLearning: sums.some(({ isLearning }) => isLearning === true) ? (true as const) : undefined,
      isWorkedOut: sums.some(({ isWorkedOut }) => isWorkedOut === true) ? (true as const) : undefined,
      unremembered: allOf(sums.map(({ unremembered }) => unremembered)),
    }),
    days: (known[0]?.days ?? []).map(({ day }, at) => ({ day, kWh: allOf(known.map(({ days }) => days[at]?.kWh ?? undefined)) ?? null })),
  };
}

/**
 * What is known of what it used, in a line: today, with what is usual by now, the last seven days, and how many are in none of
 * that. Undefined where nothing is remembered.
 */
export function usedSaid(sum: PowerSum, core: CanvasCoreT, locale: string): string | undefined {
  const { today, usual, days, isLearning, isWorkedOut, unremembered } = sum;
  if (days.length === 0) return isLearning === true ? core("things.power.learning") : undefined;
  const said = (kWh: number): string =>
    isWorkedOut === true ? core("things.power.about", { used: kWhSaid(kWh, locale) }) : kWhSaid(kWh, locale);
  const used = ((): string => {
    if (isLearning === true)
      return today === undefined ? core("things.power.learning") : core("things.power.learningNow", { today: said(today) });
    const week = said(weekOf({ days }));
    if (today === undefined) return core("things.power.week", { week });
    return usual === undefined
      ? core("things.power.used", { today: said(today), week })
      : core("things.power.usedUsual", { today: said(today), week, usual: kWhSaid(usual, locale) });
  })();
  return unremembered === undefined ? used : `${used} · ${core("things.power.without", { count: unremembered })}`;
}

/** What is different about a plug that holds it; nothing for what is switched like any light. */
export const aboutHolds = (holds: PlugHolds, core: CanvasCoreT): string | undefined =>
  holds === "lamp" || holds === "screen" || holds === "charger" ? undefined : core(`things.holds.${holds}.about`);

/** What is wrong where one of those that were told did not do it: one that was told something else meanwhile is well. */
export function deafIn({ ends }: ThingsSet, core: CanvasCoreT): string | undefined {
  const failed = ends.find(({ how }) => how === "unanswered" || how === "refused");
  if (failed === undefined) return undefined;
  return core(failed.how === "refused" ? "things.end.refused" : "things.end.unanswered");
}

/** For how many minutes the code of `app` works, where that is known. */
export const minutesOf = (app: ThingApp): number | undefined => {
  const it = THING_APPS.find(({ id }) => id === app);
  return it !== undefined && "minutes" in it ? it.minutes : undefined;
};

/** Whether the several of `all` that are one stay so by a new name and room: a name that differs in its capitals alone is the same. */
export const staysTogether = (
  all: readonly ThingNow[],
  { name, room }: { readonly name?: string | null | undefined; readonly room?: string | null | undefined },
): boolean => {
  const [first] = all;
  if (first?.name === undefined || first.isNew === true || all.length < 2) return false;
  return (
    (typeof name !== "string" || deviceKey(name) === deviceKey(first.name)) && (room === undefined || (room ?? undefined) === first.room)
  );
};

/** Whether `came` are the first that Tavi's own server holds, whose keys a backup has from then on. */
export const areFirstHeld = (things: readonly Pick<ThingNow, "id">[], came: readonly string[]): boolean => {
  const isHeld = (id: string): boolean => id.startsWith(`matter:${OWN_MATTER_SERVER}/`);
  return came.some(isHeld) && !things.some(({ id }) => isHeld(id) && !came.includes(id));
};

/** What waits is a list to check: several, or one that another system has in a room. A single one is asked about by itself. */
export const isListToCheck = (waiting: readonly Pick<ThingNow, "area">[]): boolean =>
  waiting.length > 1 || waiting.some(({ area }) => area !== undefined);

/** What waits, by the room that it has where it came from; what has none there comes last, each by itself. */
export interface ToCheck {
  /** The room there; undefined of a thing that has none. */
  readonly area: string | undefined;
  /** What its room here is kept by while it is not saved. */
  readonly key: string;
  /** The room here that is called so, or one of that name: a first guess. */
  readonly room: string;
  readonly things: readonly ThingNow[];
}
/**
 * The room that a new thing is offered first: that of the home's Tavi devices, for what Tavi let in just now. What another system
 * has was somewhere before, and says so itself where it knows.
 */
export const roomOffered = ({ id, isNew, room }: Pick<ThingNow, "id" | "isNew" | "room">, near: string | undefined): string =>
  room ?? (isNew === true && !staysElsewhere(id) ? near : undefined) ?? "";
/** The name that its maker gave a thing, as one of the home may be: what is offered beside the name of its kind. */
export const makersNameOf = ({ foreign, name }: Pick<ThingNow, "foreign" | "name">): string | undefined =>
  foreign === true && name !== undefined ? homeNameOf(name) : undefined;

export function toCheck(waiting: readonly ThingNow[], { rooms, near }: Pick<ThingsList, "rooms" | "near">): readonly ToCheck[] {
  const areas = new Map<string, ThingNow[]>();
  for (const thing of waiting) if (thing.area !== undefined) areas.set(thing.area, [...(areas.get(thing.area) ?? []), thing]);
  return [
    ...[...areas].map(([area, things]) => ({
      area,
      key: `area ${area}`,
      room: placeCalled(rooms, area)?.name ?? homeNameOf(area) ?? "",
      things,
    })),
    ...waiting.flatMap((thing) =>
      thing.area === undefined ? [{ area: undefined, key: thing.id, room: roomOffered(thing, near), things: [thing] }] : [],
    ),
  ];
}
/**
 * Which are ticked before anybody says so: those that stand in a room there, or where that is known of none, all that can be
 * here without one.
 */
export const tickedFirst = (waiting: readonly ThingNow[]): ReadonlySet<string> => {
  const placed = waiting.filter(({ area }) => area !== undefined);
  return new Set((placed.length === 0 ? waiting.filter(({ needsRoom }) => needsRoom !== true) : placed).map(({ id }) => id));
};
/** What is wrong with the room that was typed for the ticked ones of a group, before it is sent. */
export function roomWrong(
  { things }: Pick<ToCheck, "things">,
  ticked: ReadonlySet<string>,
  typed: string,
): "things.tick.roomNeeded" | "things.tick.roomBad" | undefined {
  const its = things.filter(({ id }) => ticked.has(id));
  if (its.length === 0) return undefined;
  if (typed.trim() === "") return its.some(({ needsRoom }) => needsRoom === true) ? "things.tick.roomNeeded" : undefined;
  return HomeNameSchema.safeParse(typed.trim()).success ? undefined : "things.tick.roomBad";
}
/**
 * What brings the ticked ones into the home, each into its room by `rooms`. The name that one has already stays that of whoever
 * gave it; one with none gets the name of its kind.
 */
export function bringing(
  { things, rooms: known, near }: Pick<ThingsList, "things" | "rooms" | "near">,
  ticked: ReadonlySet<string>,
  rooms: Readonly<Record<string, string>>,
  words: Readonly<Record<ThingKind, string>>,
): Extract<ThingsPayload, { action: "change-all" }>["things"] {
  const named = things.filter(({ isNew }) => isNew !== true);
  return toCheck(
    things.filter(({ id, isNew }) => isNew === true && ticked.has(id)),
    { rooms: known, near },
  ).flatMap((group) => {
    const room = (rooms[group.key] ?? group.room).trim();
    return group.things.map((thing) => {
      const name = thing.name ?? nameOffered(words, { ...thing, room }, named);
      named.push({ ...thing, name, ...(room === "" ? {} : { room }) });
      return { id: thing.id, room: room === "" ? null : room, ...(thing.name === undefined ? { name } : {}) };
    });
  });
}
/** Of those in the home now: the plugs of which nobody said what they hold, and what measures and is not remembered. */
export const leftToSay = (
  things: readonly ThingNow[],
  ids: readonly string[],
): { readonly plugs: readonly ThingNow[]; readonly meters: readonly ThingNow[] } => {
  const its = things.filter(({ id }) => ids.includes(id));
  return {
    plugs: its.filter(({ kind, holds }) => kind === "plug" && holds === undefined),
    meters: its.filter((one) => isMetered(one) && one.remember === undefined),
  };
};

/** Whether it is another system's of the home, where it stays when it is taken out here. */
export const staysElsewhere = (id: string): boolean => /^(?:ha|mqtt):/u.test(id);
