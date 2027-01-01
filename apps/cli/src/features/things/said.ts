import {
  homeShowOf,
  isThingTrait,
  plainOf,
  THING_TRAITS,
  type DeviceTakers,
  type Home,
  type HomeThing,
  type PlainValue,
  type ThingNow,
  type ThingsList,
  type ThingTrait,
  type ThingValue,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { CoreT } from "@tavi/contracts/locales/core";

import { namesOf, thingsOf } from "./meant.js";
import { isColored, type HomeThings } from "./owner.js";

/** How things are, in the units and the words that people use. */

/** What a thing is set to, on the card a person decides by. */
export function stateWords(t: CoreT, trait: ThingTrait, value: ThingValue): string {
  switch (trait) {
    case "onOff":
      return t(value === true ? "approval.home.on" : "approval.home.off");
    case "colorTemp":
      return `${String(plainOf("colorTemp", value as number))} K`;
    case "color": {
      const { hue, saturation } = plainOf("color", value as ThingValue<"color">);
      return t("approval.home.color", { hue: String(hue), saturation: String(saturation) });
    }
    case "level":
      return `${String(plainOf("level", value as number))}%`;
    default:
      return String(plainOf(trait, value as number));
  }
}

/** A person reads no more of a watt than its tenth, and of a kilowatt-hour its hundredth. */
const DIGITS: Partial<Record<ThingTrait, number>> = { power: 1, energy: 2, voltage: 0, current: 2 };
const inWords = (trait: ThingTrait, value: PlainValue): PlainValue => {
  const digits = DIGITS[trait];
  return typeof value === "number" && digits !== undefined ? Number(value.toFixed(digits)) : value;
};
/** What a thing said, as a person reads it: in percent, kelvin and watts, and no finer than they read. */
export const saidPlain = <Trait extends ThingTrait>(trait: Trait, value: ThingValue<Trait>): PlainValue =>
  inWords(trait, plainOf(trait, value));

/** What each value is called where a model reads it, by its unit. */
const FIELDS: Readonly<Record<ThingTrait, string>> = {
  onOff: "on",
  level: "levelPercent",
  colorTemp: "whiteKelvin",
  color: "color",
  power: "watts",
  energy: "kWh",
  voltage: "volts",
  current: "amperes",
  press: "pressed",
};
/** How something is that does not answer, for a model to say. */
const NOT_THERE = {
  away: "does not answer now: it may be switched off at the wall. What it says here is how it was",
  down: "cannot be reached now. What it says here is how it was",
  gone: "was taken out where it came from",
  unknown: "has not been heard of since Tavi started",
} as const;

const isMeasured = (trait: ThingTrait): boolean => trait === "power" || trait === "energy" || trait === "voltage" || trait === "current";

/** Those that say nothing to anybody by themselves. */
export const UNSAID: ReadonlySet<ThingTrait> = new Set(["voltage", "current", "press"]);

/** Whether a model is told what a thing has under `name`: a page shows beside an answer only what the answer could say. */
export const isTold = (name: string, tellsPower: boolean): boolean =>
  isThingTrait(name) && !UNSAID.has(name) && (tellsPower || !isMeasured(name));

/** One thing as a model reads it. `tellsPower`: whether whoever asks may be told what it draws. */
export function toldOf(
  things: Pick<HomeThings, "said" | "state">,
  thing: HomeThing,
  name: string,
  tellsPower: boolean,
): Record<string, unknown> {
  const values = new Map<string, PlainValue[]>();
  for (const { is, part = "" } of thing.has) {
    if (!isThingTrait(is) || !isTold(is, tellsPower)) continue;
    const said = things.said(thing.id, part, is);
    // A lamp in white has the hue it had last.
    if (is === "color" && !isColored(said?.value as ThingValue<"color"> | undefined)) continue;
    if (said !== undefined) values.set(FIELDS[is], [...(values.get(FIELDS[is]) ?? []), inWords(is, plainOf(is, said.value))]);
  }
  const state = things.state(thing.id);
  return {
    name,
    kind: thing.kind,
    ...definedOnly({ holds: thing.holds }),
    // One with several outlets says each, in their order.
    ...Object.fromEntries([...values].map(([field, all]) => [field, all.length === 1 ? all[0] : all])),
    ...(state === "there" ? {} : { note: NOT_THERE[state] }),
  };
}

/** What a device of the home's own senses is on that device's page. */
const isOfDevice = ({ id }: HomeThing): boolean => id.startsWith("device:");

/** The home's things as a page and the terminal read them, those that only sense too, with those that nobody placed yet. */
export function listOf(
  things: HomeThings,
  home: Home | undefined,
  about: Omit<ThingsList, "rooms" | "things" | "down">,
  /** Who a room is, by the id that it is kept under. */
  people: DeviceTakers["people"] = [],
): ThingsList {
  const nowOf = (
    id: string,
    has: readonly { readonly part: string; readonly trait: ThingTrait; readonly mireds?: readonly [number, number] | undefined }[],
  ): ThingNow["has"] =>
    has.map(({ part, trait, mireds }) => {
      const said = things.said(id, part, trait);
      return {
        ...{ part, trait },
        ...(said === undefined ? {} : { value: inWords(trait, plainOf(trait, said.value)) }),
        // The most mireds are the fewest kelvin.
        ...(mireds === undefined ? {} : { kelvin: [plainOf("colorTemp", mireds[1]), plainOf("colorTemp", mireds[0])] as [number, number] }),
      };
    });
  return {
    rooms: (home?.rooms ?? []).map(({ name, also, whose }) => ({
      name,
      ...definedOnly({ also, whose: people.find(({ id }) => id === whose) }),
    })),
    ...about,
    down: things.ways().flatMap(({ by, isDown }) => (isDown ? [by] : [])),
    things: [
      ...(home?.things ?? [])
        .filter((thing) => !isOfDevice(thing))
        .map((thing): ThingNow => {
          const { id, kind, name, foreign, room, holds, remember, whole, has } = thing;
          return {
            ...{ id, kind, state: things.state(id) },
            ...definedOnly({ name, foreign, room, holds, remember, whole, maker: things.described(id)?.maker }),
            has: nowOf(
              id,
              has.flatMap(({ part = "", is, mireds }) => (isThingTrait(is) ? [{ part, trait: is, mireds }] : [])),
            ),
          };
        }),
      ...things.brought(home).map(
        ({ id, kind, title, maker, area, has, reads = [] }): ThingNow => ({
          ...{ id, kind, isNew: true, state: things.state(id) },
          ...(title === undefined ? {} : { name: title, foreign: true }),
          ...definedOnly({ maker, area }),
          // How warm it is means nothing with no room that it is so in.
          ...(reads.some(({ is }) => homeShowOf(is) === is) ? { needsRoom: true as const } : {}),
          has: nowOf(id, has),
        }),
      ),
    ],
  };
}

/**
 * The same for a member, of the `home` that is theirs too: what is switched there and how it is. What it draws, what waits to be
 * placed and the ways that things come by are the admins'. `people`: who of the household a room of it may be.
 */
export function listForMember(things: HomeThings, home: Home, people: DeviceTakers["people"]): ThingsList {
  const { rooms, things: all } = listOf(things, home, {}, people);
  return {
    ...{ rooms, down: [] },
    things: all.flatMap(({ id, kind, name, foreign, room, holds, isNew, state, has }) => {
      const sets = has.filter(({ trait }) => THING_TRAITS[trait].isSet);
      return isNew === true || sets.length === 0 ? [] : [{ id, kind, state, has: sets, ...definedOnly({ name, foreign, room, holds }) }];
    }),
  };
}

/** What each of `home` is called where nobody reads a model's names: a person sees their maker's too. */
export const shownNames = (home: Home): ReadonlyMap<string, string> => {
  const told = namesOf(home);
  return new Map(thingsOf(home).map(({ id, name }) => [id, name ?? told.get(id) ?? id]));
};
