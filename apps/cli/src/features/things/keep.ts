import {
  HOME_THINGS_MAX,
  HomeNameSchema,
  isThingTrait,
  keyedError,
  NO_HOME,
  type Home,
  type HomePart,
  type HomeThing,
  type PlugHolds,
  type ThingDescription,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { roomIn } from "../sensor/home-rooms.js";

/** What a person says of a thing, and what its way in says of it, as the home keeps them. */

const HAS_MAX = 64;
const partsOf = ({ has }: Pick<ThingDescription, "has">): HomePart[] =>
  has.slice(0, HAS_MAX).map(({ part, trait, mireds }) => ({
    ...(part === "" ? {} : { part }),
    is: trait,
    ...(mireds === undefined ? {} : { mireds: [...mireds] as [number, number] }),
  }));

/** What a maker calls it, as far as it can be a name in the home. */
const titleOf = (title: string | undefined): string | undefined => {
  const cut = title?.replaceAll(/\s+/gu, " ").trim().slice(0, 32).trim();
  return cut !== undefined && HomeNameSchema.safeParse(cut).success ? cut : undefined;
};

export interface ThingChanged {
  /** Null takes it back. Left out: as it is. */
  readonly name?: string | null | undefined;
  readonly room?: string | null | undefined;
  readonly holds?: PlugHolds | null | undefined;
}

const either = <Value>(said: Value | null | undefined, before: Value | undefined): Value | undefined =>
  said === undefined ? before : (said ?? undefined);

/** `home` with what a person says of the thing `id`, which comes into the home by it where only its way in had it (`brought`). */
export function thingChanged(home: Home = NO_HOME, id: string, brought: ThingDescription | undefined, said: ThingChanged): Home {
  const at = home.things.findIndex((one) => one.id === id);
  const there = home.things[at];
  if (there === undefined && brought === undefined) throw keyedError("NOT_FOUND", "error.home.noThing", { id });
  if (there === undefined && home.things.length >= HOME_THINGS_MAX)
    throw keyedError("CONFLICT", "error.home.manyThings", { most: String(HOME_THINGS_MAX) });
  const title = titleOf(brought?.title);
  const before: Partial<HomeThing> = there ?? (title === undefined ? {} : { name: title, foreign: true });
  const kind = there?.kind ?? brought?.kind ?? "sensor";
  const { name: stood, rooms } =
    typeof said.room === "string" ? roomIn(home, said.room) : { name: either(said.room, before.room), rooms: home.rooms };
  const name = either(said.name?.trim() ?? said.name, before.name);
  if (stood === undefined && name === undefined) throw keyedError("INVALID_INPUT", "error.home.placeFirst", { id });
  const holds = either(said.holds, before.holds);
  if (holds !== undefined && kind !== "plug") throw keyedError("INVALID_INPUT", "error.home.notPlug", { id });
  const has = there?.has ?? partsOf(brought as ThingDescription);
  const next: HomeThing = {
    ...{ id, kind },
    ...definedOnly({
      room: stood,
      name,
      // Once a person typed it, it is theirs, whatever it was before.
      foreign: said.name === undefined && name !== undefined ? before.foreign : undefined,
      holds,
      battery: there?.battery,
    }),
    has,
  };
  return { ...home, rooms, things: at === -1 ? [...home.things, next] : home.things.with(at, next) };
}

/** `home` with what its things can do as their ways in say it now, as after a maker's update; the very same where nothing is new. */
export function asDescribed(home: Home, described: (id: string) => ThingDescription | undefined): Home {
  let isNew = false;
  const things = home.things.map((thing) => {
    const its = described(thing.id);
    if (its === undefined || its.has.length === 0) return thing;
    const has = [...partsOf(its), ...thing.has.filter(({ is }) => !isThingTrait(is))].slice(0, HAS_MAX);
    if (JSON.stringify(has) === JSON.stringify(thing.has)) return thing;
    isNew = true;
    return { ...thing, has };
  });
  return isNew ? { ...home, things } : home;
}
