import {
  deviceKey,
  HOME_OTHERS_MAX,
  HOME_THINGS_MAX,
  homeFactOf,
  homeNameOf,
  homeNameTyped,
  homeShowOf,
  isOtherKind,
  isThingTrait,
  keyedError,
  NO_HOME,
  partSensorId,
  isMeter,
  isMeterTrait,
  metersMoved,
  type Home,
  type HomeHistoryKeep,
  type HomeHistoryMove,
  type HomePart,
  type HomeThing,
  type PlugHolds,
  type ThingDescription,
  type ThingReads,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { roomIn } from "../sensor/home-rooms.js";

/** What a person says of a thing, and what its way in says of it, as the home keeps them. */

const HAS_MAX = 64;
const partsOf = ({ has }: Pick<ThingDescription, "has">): HomePart[] =>
  has.map(({ part, trait, mireds }) => ({
    ...(part === "" ? {} : { part }),
    is: trait,
    ...(mireds === undefined ? {} : { mireds: [...mireds] as [number, number] }),
  }));
/**
 * What it senses, by what `were` its sensors: a door that a person said is a window is one still. A kind of reading that Tavi has
 * no word for is left out where the home has it in another unit already, or has no place for one more.
 */
function sensorsOf(home: Home, id: string, reads: readonly ThingReads[], were: readonly HomePart[]): HomePart[] {
  const others = home.things
    .filter((one) => one.id !== id)
    .flatMap(({ has }) => has.flatMap(({ is, measure }) => (isOtherKind(is) ? [[is, measure?.unit] as const] : [])));
  const units = new Map<string, string | undefined>(others);
  return reads.flatMap(({ part, is, measure }): HomePart[] => {
    if (isOtherKind(is)) {
      if (units.has(is) ? units.get(is) !== measure?.unit : units.size >= HOME_OTHERS_MAX) return [];
      units.set(is, measure?.unit);
    }
    const before = were.find((one) => one.part === part && !isThingTrait(one.is) && homeFactOf(one.is) === homeFactOf(is));
    return [{ part, is: before?.is ?? is, ...definedOnly({ measure: measure === undefined ? undefined : { ...measure } }) }];
  });
}
const batteryOf = ({ id, battery }: ThingDescription): string | undefined =>
  battery === undefined ? undefined : partSensorId(id, battery);

export interface ThingChanged {
  /** Null takes it back. Left out: as it is. */
  readonly name?: string | null | undefined;
  readonly room?: string | null | undefined;
  readonly holds?: PlugHolds | null | undefined;
  readonly remember?: HomeHistoryKeep | null | undefined;
  readonly whole?: true | null | undefined;
  /** One of its kind in the room has this name too, and that is meant: they are one thing to say. */
  readonly together?: true | undefined;
}

/** What else of the home is called `name`, but for `id`: what a person named so. */
const namedAs = ({ things }: Home, id: string, name: string): readonly HomeThing[] =>
  things.filter(
    (one) =>
      one.id !== id &&
      one.foreign !== true &&
      one.name !== undefined &&
      deviceKey(one.name) === deviceKey(name) &&
      one.has.some(({ is }) => isThingTrait(is)),
  );

/** What `name` in `room` is the name of already, but for `id`. */
const alsoCalled = (home: Home, id: string, name: string, room: string | undefined): HomeThing | undefined =>
  namedAs(home, id, name).find((one) => one.room === room);

/** What in another room has the name of `id`: with two of one name, the name alone says neither. */
export function namedElsewhere(home: Home, id: string): HomeThing | undefined {
  const its = home.things.find((one) => one.id === id);
  return its?.name === undefined ? undefined : namedAs(home, id, its.name).find((one) => one.room !== its.room);
}

const either = <Value>(said: Value | null | undefined, before: Value | undefined): Value | undefined =>
  said === undefined ? before : (said ?? undefined);

const notWhole = ({ whole: _whole, ...thing }: HomeThing): HomeThing => thing;
/** One that measures nothing any more has nothing to remember. */
const asMeter = (thing: HomeThing): HomeThing => {
  if (isMeter(thing)) return thing;
  const { remember: _remember, ...rest } = notWhole(thing);
  return rest;
};

/** `home` with what a person says of the thing `id`, which comes into the home by it where only its way in had it (`brought`). */
export function thingChanged(home: Home = NO_HOME, id: string, brought: ThingDescription | undefined, said: ThingChanged): Home {
  const at = home.things.findIndex((one) => one.id === id);
  const there = home.things[at];
  if (there === undefined && brought === undefined) throw keyedError("NOT_FOUND", "error.home.noThing", { id });
  if (there === undefined && home.things.length >= HOME_THINGS_MAX)
    throw keyedError("CONFLICT", "error.home.manyThings", { most: String(HOME_THINGS_MAX) });
  const title = brought?.title === undefined ? undefined : homeNameOf(brought.title);
  const before: Partial<HomeThing> = there ?? (title === undefined ? {} : { name: title, foreign: true });
  const kind = there?.kind ?? brought?.kind ?? "sensor";
  const { name: stood, rooms } =
    typeof said.room === "string" ? roomIn(home, said.room) : { name: either(said.room, before.room), rooms: home.rooms };
  const name = either(typeof said.name === "string" ? homeNameTyped(said.name) : said.name, before.name);
  if (stood === undefined && name === undefined) throw keyedError("INVALID_INPUT", "error.home.placeFirst", { id });
  const isMoved = said.name !== undefined || said.room !== undefined;
  // What another system calls it is a first guess, and may be what another thing is called there too.
  const isGuess = said.name === undefined && before.foreign === true;
  const like = isMoved && !isGuess && name !== undefined ? alsoCalled(home, id, name, stood) : undefined;
  if (like !== undefined && like.kind !== kind && said.together === true) throw keyedError("INVALID_INPUT", "error.home.notAlike");
  if (like !== undefined && said.together !== true)
    throw stood === undefined
      ? keyedError("DUPLICATE", "error.home.nameTwiceNoRoom", { name: like.name ?? "" })
      : keyedError("DUPLICATE", "error.home.nameTwice", { name: like.name ?? "", room: stood });
  const holds = either(said.holds, before.holds);
  if (holds !== undefined && kind !== "plug") throw keyedError("INVALID_INPUT", "error.home.notPlug", { id });
  const has =
    there?.has ?? (brought === undefined ? [] : [...partsOf(brought), ...sensorsOf(home, id, brought.reads ?? [], [])].slice(0, HAS_MAX));
  // How warm it is means nothing with no room that it is so in.
  if (stood === undefined && has.some(({ is }) => !isThingTrait(is) && homeShowOf(is) === is))
    throw keyedError("INVALID_INPUT", "error.home.roomFirst", { id: name ?? id });
  const [remember, whole] = [either(said.remember, before.remember), either(said.whole, before.whole)];
  if ((said.remember ?? said.whole ?? null) !== null && !isMeter({ has })) throw keyedError("INVALID_INPUT", "error.home.noMeter", { id });
  const next: HomeThing = {
    ...{ id, kind },
    ...definedOnly({
      room: stood,
      name,
      // Once a person typed it, it is theirs, whatever it was before.
      foreign: said.name === undefined && name !== undefined ? before.foreign : undefined,
      holds,
      remember,
      whole,
      battery: there?.battery ?? (brought === undefined ? undefined : batteryOf(brought)),
    }),
    has,
  };
  const things = at === -1 ? [...home.things, next] : home.things.with(at, next);
  // There is one of the whole home.
  const wholeOnce = said.whole === true ? things.map((one) => (one === next || one.whole !== true ? one : notWhole(one))) : things;
  return { ...home, rooms, things: wholeOnce };
}

/** `home` with what a person says of several at once: all of it, or nothing where one of them cannot be so. */
export const thingsChanged = (
  home: Home | undefined,
  changes: readonly ({ readonly id: string } & ThingChanged)[],
  brought: (id: string) => ThingDescription | undefined,
): Home => changes.reduce((now, { id, ...said }) => thingChanged(now, id, brought(id), said), home ?? NO_HOME);

/** `home` with what its things can do as their ways in say it now, as after a maker's update; the very same where nothing is new. */
export function asDescribed(home: Home, described: (id: string) => ThingDescription | undefined): Home {
  let isNew = false;
  const things = home.things.map((thing) => {
    const its = described(thing.id);
    if (its === undefined || its.has.length + (its.reads ?? []).length === 0) return thing;
    const were = thing.has.filter(({ is }) => !isThingTrait(is));
    // One that has no room yet stays as it is but for what is set of it: how warm it is means nothing without one.
    const reads = (its.reads ?? []).filter(({ is }) => thing.room !== undefined || homeShowOf(is) !== is);
    const senses = its.reads === undefined ? were : sensorsOf(home, thing.id, reads, were);
    const parts = partsOf(its);
    // Only a person has it forgotten: where no part says so any more, the one that did stays, for when it is back.
    const meters =
      thing.remember === undefined && thing.whole === undefined
        ? []
        : thing.has.filter(({ is }) => isMeterTrait(is) && !parts.some((one) => one.is === is));
    const has = [...parts, ...meters, ...senses].slice(0, HAS_MAX);
    const battery = batteryOf(its) ?? thing.battery;
    if (has.length === 0 || (JSON.stringify(has) === JSON.stringify(thing.has) && battery === thing.battery)) return thing;
    isNew = true;
    return asMeter({ ...thing, ...definedOnly({ battery }), has });
  });
  return isNew ? { ...home, things } : home;
}

/** What was remembered of a meter that another part of its thing is now, once the home is as `asDescribed` has it. */
export const describedMoves = (before: Home | undefined, after: Home): readonly HomeHistoryMove[] =>
  after.things.flatMap((thing) => {
    const was = before?.things.find(({ id }) => id === thing.id);
    return was === undefined || was.remember === undefined ? [] : metersMoved(was, thing);
  });

/** `home` with `by` in the place of `id`: its room, its name, what it holds and what is remembered of it, where it stood in the list. */
export function thingReplaced(home: Home, id: string, by: string, brought: ThingDescription | undefined): Home {
  const old = home.things.find((one) => one.id === id);
  if (old === undefined) throw keyedError("NOT_FOUND", "error.home.noThing", { id });
  const { room = null, name = null, foreign, holds, remember, whole } = old;
  const without = { ...home, things: home.things.filter((one) => one.id !== id) };
  const others = without.things.filter((one) => one.id !== by);
  const came = thingChanged(without, by, brought, { room, name, together: true, ...definedOnly({ holds }) }).things.find(
    (one) => one.id === by,
  );
  if (came === undefined || id === by || came.kind !== old.kind) throw keyedError("INVALID_INPUT", "error.home.notAlike");
  return {
    ...home,
    things: others.toSpliced(
      home.things.filter((one) => one.id !== by).indexOf(old),
      0,
      asMeter({ ...came, ...definedOnly({ foreign, remember, whole }) }),
    ),
  };
}
