import {
  careOf,
  HOME_DRAWS_MAX,
  HOME_KWH_MOST,
  HOME_LIGHTS_MAX,
  HOME_POWER,
  HOME_WATTS_MOST,
  homeNameOf,
  isMeter,
  plainOf,
  type DeviceHome,
  type Home,
  type HomeLight,
  type HomePowerNow,
  type HomeShow,
  type HomeThing,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";

import { thingsOf, type ThingsMeant } from "./meant.js";
import type { HomeThings } from "./owner.js";
import { shownNames } from "./said.js";

/**
 * What a device's screen has of the home's lights and meters: the lights of the room that it stands in, which a finger
 * switches there with no model asked, and what the home draws.
 */

/** Screens know a light by a number: the same one for as long as the home has it, whatever it is called. */
const numberOf = (id: string): number => Number.parseInt(sha256Hex(id).slice(0, 8), 16) || 1;

/** What a finger may switch in `room`: its lights and the plugs that hold a lamp, about which nobody is ever asked. */
function switched(home: Home, room: string): ReadonlyMap<number, HomeThing> {
  const lights = thingsOf(home).filter(
    (thing) =>
      thing.room === room &&
      (thing.kind === "light" || thing.holds === "lamp") &&
      thing.has.some(({ is }) => is === "onOff") &&
      careOf(thing, "onOff", true) === "free" &&
      careOf(thing, "onOff", false) === "free",
  );
  // Were two ever to have one number, only one of them is there: a finger switches the one that it was shown.
  return new Map(lights.map((thing) => [numberOf(thing.id), thing]));
}

const lightOf = (things: Pick<HomeThings, "said" | "state">, { id, has }: HomeThing, number: number, name: string): HomeLight => {
  const isThere = things.state(id) === "there";
  const said = has.flatMap(({ is, part = "" }) => (isThere && is === "onOff" ? [things.said(id, part, "onOff")?.value] : []));
  const on = said.includes(true) ? true : said.includes(false) ? false : undefined;
  const levels = has.flatMap(({ is, part = "" }) => {
    const level = on === true && is === "level" ? things.said(id, part, "level") : undefined;
    return level === undefined ? [] : [Math.round(plainOf("level", level.value))];
  });
  const level = levels.length === 0 ? undefined : Math.min(100, Math.max(1, ...levels));
  return { id: number, name, ...definedOnly({ on, level }) };
};

/** The lights of `room` for a screen in it: nothing where it has none. */
export function lightsIn(
  things: Pick<HomeThings, "said" | "state">,
  home: Home,
  room: string | undefined,
): Pick<DeviceHome, "lights" | "lightsIn"> {
  if (room === undefined) return {};
  const names = shownNames(home);
  const lights = [...switched(home, room)].flatMap(([number, thing]) => {
    const name = homeNameOf(names.get(thing.id) ?? "");
    return name === undefined ? [] : [lightOf(things, thing, number, name)];
  });
  return lights.length === 0 ? {} : { lightsIn: room, lights: lights.slice(0, HOME_LIGHTS_MAX) };
}

/** The kinds that the home's lights and meters give its screens to show. */
export const kindsOfThings = (home: Home | undefined): readonly HomeShow[] =>
  home === undefined
    ? []
    : [
        ...(home.rooms.some(({ name }) => switched(home, name).size > 0) ? (["lights"] as const) : []),
        ...(home.things.some(isMeter) ? [HOME_POWER] : []),
      ];

/** What switches the light that a screen in `room` knows as `number`: undefined where there is no such one there any more. */
export function lightSwitched(home: Home, room: string, number: number, on: boolean): ThingsMeant | undefined {
  const thing = switched(home, room).get(number);
  if (thing === undefined) return undefined;
  const changes = thing.has.flatMap(({ is, part = "" }) => (is === "onOff" ? [{ id: thing.id, part, trait: is, value: on, thing }] : []));
  return { changes, leftOut: [], unable: [], unknown: [], isWhole: false };
}

/** A board that is told a number it cannot hold shows nothing of the home at all: no home's meter says such a one but a broken one. */
const within = (value: number, most: number): number => Math.min(most, Math.max(-most, value));
const wattsOf = (value: number): number => within(Math.round(value), HOME_WATTS_MOST);
const kWhOf = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : within(Math.round(value * 100) / 100, HOME_KWH_MOST);

export type HomeUsed = Pick<HomePowerNow, "today" | "usual">;

/** What the home's meters say, for a screen: nothing where nothing measures. `used`: of the whole home, by its days. */
export function powerShown(
  home: Home,
  watts: (thing: HomeThing) => number | undefined,
  { today, usual }: HomeUsed,
): Pick<DeviceHome, "power" | "draws"> {
  const meters = home.things.filter(isMeter);
  if (meters.length === 0) return {};
  const names = shownNames(home);
  const whole = meters.find((thing) => thing.whole === true);
  const said = (whole === undefined ? meters : [whole]).flatMap((thing) => watts(thing) ?? []);
  const draws = meters
    .flatMap((thing) => {
      const [name, its] = [homeNameOf(names.get(thing.id) ?? ""), wattsOf(watts(thing) ?? 0)];
      return thing === whole || its <= 0 || name === undefined ? [] : [{ name, watts: its }];
    })
    .toSorted((one, other) => other.watts - one.watts)
    .slice(0, HOME_DRAWS_MAX);
  return {
    power: {
      watts: said.length === 0 ? null : wattsOf(said.reduce((sum, one) => sum + one, 0)),
      ...definedOnly({ today: kWhOf(today), usual: kWhOf(usual) }),
    },
    ...(draws.length === 0 ? {} : { draws }),
  };
}
