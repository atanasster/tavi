import {
  deviceKey,
  isLeftOut,
  isThingTrait,
  keptOf,
  placeCalled,
  saidName,
  PLAIN_VALUES,
  type Home,
  type HomePlace,
  type HomeThing,
  type PlainValue,
  type SetTrait,
  type TextRefParams,
  type ThingKind,
  type ThingValue,
  togetherAs,
} from "@tavi/contracts";
import type { CanvasCoreKey } from "@tavi/contracts/locales/core";

import { EVERY_ROOM, roomsSaid } from "../device/home-ask.js";
import type { HomeThings, ThingChange } from "./owner.js";
import { COLOR_WORDS, WHITE_WORDS } from "./words.js";

/** Which things somebody means, by the names their home has, and the value of each that they ask for. */

export interface ThingsAsked {
  /** By any of its names; `EVERY_ROOM` for the whole home. */
  readonly room?: string | undefined;
  readonly thing?: string | undefined;
  /** One thing by its id, which a page has. */
  readonly id?: string | undefined;
  /** That part of each alone, of a thing with several: without, every part that has the trait. */
  readonly part?: string | undefined;
  readonly kind?: ThingKind | undefined;
  readonly trait: SetTrait;
  /** As a person or a model says it: `"on"`, `40`, `"+20"`, `"red"`. */
  readonly value: unknown;
}

export interface ThingsMeant {
  readonly changes: readonly (ThingChange & { readonly thing: HomeThing })[];
  /** Those of the room that are to stay as they are. */
  readonly leftOut: readonly HomeThing[];
  /** Those of the room that cannot do it: a lamp that is only on or off is not dimmed. */
  readonly unable: readonly HomeThing[];
  /** Those that are to be brighter or dimmer than nobody knows. */
  readonly unknown: readonly HomeThing[];
  /** Of the whole home, and not of one room or thing. */
  readonly isWhole: boolean;
}
/** Why it means nothing: in words for a model, and by the key of the words for a person. */
export interface Wrong {
  readonly wrong: string;
  readonly key: CanvasCoreKey;
  readonly params?: TextRefParams;
}
/**
 * Said of what the home does not have. A model that is refused one of several things goes on with the rest, and says
 * nothing of this one unless it is told to.
 */
const TELL_THEM = ", which the person is to be told";
const no = (wrong: string, key: CanvasCoreKey, params?: TextRefParams): Wrong => ({
  ...{ wrong, key },
  ...(params === undefined ? {} : { params }),
});
export type ThingsMeaning = ThingsMeant | Wrong;
/** The fault that it is refused with: a thing named by its id that is none of the home's is not found, as any other request says of one. */
export const faultOf = ({ key }: Wrong): "NOT_FOUND" | "INVALID_INPUT" => (key === "error.home.noThing" ? "NOT_FOUND" : "INVALID_INPUT");

/** What can be switched, dimmed or read: a home's sensors are told by `home.sensors`. */
export const thingsOf = (home: Home): readonly HomeThing[] => home.things.filter(({ has }) => has.some(({ is }) => isThingTrait(is)));

/**
 * What each is called where a model reads it. A name that no person wrote is somebody else's text, which would mark the chat
 * as having read from outside: such a one goes by its kind and its room.
 */
export function namesOf(home: Home): ReadonlyMap<string, string> {
  const counted = new Map<string, number>();
  return new Map(
    thingsOf(home).map(({ id, kind, name, foreign, room }) => {
      if (name !== undefined && foreign !== true) return [id, name];
      const base = room === undefined ? `unnamed ${kind}` : `${room} ${kind}`;
      const nth = (counted.get(base) ?? 0) + 1;
      counted.set(base, nth);
      return [id, nth === 1 ? base : `${base} ${String(nth)}`];
    }),
  );
}

const quoted = (said: string): string => JSON.stringify(said);
const listed = (names: readonly string[]): string => names.slice(0, 20).join(", ");

/** The one room that `said` names: by any of its names, as somebody inflects it, or by what it is for ("bedroom" of "Спалня"). */
export function roomCalled({ rooms }: Pick<Home, "rooms">, said: string): HomePlace | Wrong {
  const exact = placeCalled(rooms, said) ?? placeCalled(rooms, saidName(said));
  if (exact !== undefined) return exact;
  const all = rooms.flatMap((room) => [room.name, ...(room.also ?? [])].map((name) => ({ name, picture: room.picture ?? "room", room })));
  const [found, ...more] = [...new Set(roomsSaid(all, said).map(({ room }) => room))];
  if (found === undefined)
    return no(
      `the home has no room ${quoted(said)}${TELL_THEM}; its rooms: ${listed(rooms.map(({ name }) => name))}`,
      "error.home.notInRoom",
      {
        room: said,
      },
    );
  if (more.length > 0) {
    const names = [found, ...more].map(({ name }) => name);
    return no(`${quoted(said)} may be ${names.map(quoted).join(" or ")}: ask the person which`, "error.home.mayBe", {
      ...{ said, names: listed(names) },
    });
  }
  return found;
}

/** Where one of several of a name is that has no room, as they are listed to choose from. */
const NO_ROOM = "in no room";

/**
 * What `said` names: by its own name, or as `namesOf` calls it; in `room` where one was said. Several only where they are
 * one to say. A `kind` that was said chooses among those of one name: the desk's lights, beside a plug that is called the same.
 */
export function thingCalled(home: Home, said: string, room: string | undefined, kind?: ThingKind): readonly HomeThing[] | Wrong {
  const names = namesOf(home);
  const key = saidName(said);
  const all = thingsOf(home);
  const its = ({ id, name }: HomeThing): readonly string[] =>
    [name, names.get(id)].flatMap((one) => (one === undefined ? [] : [deviceKey(one)]));
  const exact = all.filter((one) => its(one).includes(key));
  // As one of several of a name is listed below, "Kettle (Kitchen)": its room in brackets, named just so, and it called just
  // so. Anything looser is searched for as a whole, as a name may hold brackets of its own.
  const listedAs = exact.length === 0 && room === undefined ? /^(.+?)\s*\(([^()]+)\)$/u.exec(said.trim()) : null;
  const within = (listedAs?.[2] ?? "").trim();
  const where = listedAs === null || within === NO_ROOM ? undefined : placeCalled(home.rooms, within)?.name;
  const asListed =
    listedAs === null || (where === undefined && within !== NO_ROOM)
      ? []
      : all.filter((one) => one.room === where && its(one).includes(saidName(listedAs[1] ?? "")));
  const inRoom = exact.filter((one) => room === undefined || one.room === room);
  const alike = roomsSaid(
    all.flatMap((thing) =>
      room === undefined || thing.room === room ? its(thing).map((name) => ({ name, picture: "room" as const, thing })) : [],
    ),
    key,
  ).map(({ thing }) => thing);
  // In another room than was said only where it is called just so; a name in part, only where it is said of one.
  const named = [asListed, inRoom, exact, [...new Set(alike)]].find((some) => some.length > 0) ?? [];
  const ofKind = kind === undefined ? [] : named.filter((one) => one.kind === kind);
  const found = ofKind.length > 0 ? ofKind : named;
  if (found.length === 0)
    return no(`nothing here is called ${quoted(said)}${TELL_THEM}; there are: ${listed([...names.values()])}`, "error.home.nothingCalled", {
      said,
    });
  if (new Set(found.map(togetherAs)).size > 1) {
    const which = [...new Set(found.map((one) => `${names.get(one.id) ?? ""} (${one.room ?? NO_ROOM})`))];
    return no(`${String(which.length)} may be called ${quoted(said)}: ask the person which: ${listed(which)}`, "error.home.mayBe", {
      ...{ said, names: listed(which) },
    });
  }
  return found;
}

/** Percent more or less, as somebody says "brighter". */
const RELATIVE = /^([+-])\s?(\d{1,3})\s?%?$/;
const PERCENT = /^(\d{1,3})\s?%?$/;
const KELVIN = /^(\d{4,5})\s?k?$/i;
const ON_WORDS: Readonly<Record<string, boolean>> = { on: true, off: false, true: true, false: false, yes: true, no: false };

/** Whether a level is none at all, which is off. */
export const isNothing = (value: unknown): boolean => value === 0 || (typeof value === "string" && /^0\s?%?$/.test(value.trim()));

/** `isDark`: one that is off is no dimmer. */
type Read = { readonly trait: SetTrait; readonly value: ThingValue } | { readonly isDark: true } | Wrong;

/** What `value` is of one part of a thing, in the standard's numbers. */
function valueOf(things: Pick<HomeThings, "said">, thing: HomeThing, part: string, trait: SetTrait, value: unknown): Read {
  const said = typeof value === "string" ? value.trim().toLowerCase() : value;
  if (trait === "onOff") {
    const on = typeof said === "string" ? ON_WORDS[said] : said;
    return typeof on === "boolean" ? { trait, value: on } : no("onOff takes true or false", "error.home.badOn");
  }
  if (trait === "level") {
    const relative = typeof said === "string" ? RELATIVE.exec(said) : null;
    if (relative !== null) {
      const [, sign, by] = relative;
      const now = things.said(thing.id, part, "level");
      const isOn = things.said(thing.id, part, "onOff")?.value !== false;
      if (!isOn && sign === "-") return { isDark: true };
      if (now === undefined)
        return no("how bright it is now is not known, so say how bright it is to be, 1 to 100", "error.home.levelUnknown");
      const before = isOn ? (now.value * 100) / 254 : 0;
      const next = Math.round(before + (sign === "-" ? -1 : 1) * Number(by));
      return { trait, value: keptOf("level", Math.min(100, Math.max(1, next))) };
    }
    const percent = typeof said === "string" ? Number(PERCENT.exec(said)?.[1] ?? Number.NaN) : said;
    if (isNothing(value)) return { trait: "onOff", value: false };
    const level = PLAIN_VALUES.level.safeParse(percent);
    return level.success
      ? { trait, value: keptOf("level", level.data) }
      : no('level takes 1 to 100, 0 to switch it off, or "+20" and "-20" for brighter and dimmer', "error.home.badLevel");
  }
  if (trait === "colorTemp") {
    const kelvin = typeof said === "string" ? (WHITE_WORDS[said] ?? Number(KELVIN.exec(said)?.[1] ?? Number.NaN)) : said;
    const white = PLAIN_VALUES.colorTemp.safeParse(kelvin);
    if (!white.success) return no('colorTemp takes kelvin, such as 2700, or "warm", "neutral" or "cool"', "error.home.badWhite");
    const [low, high] = thing.has.find(({ is, part: its = "" }) => is === trait && its === part)?.mireds ?? [1, 65_279];
    return { trait, value: Math.min(high, Math.max(low, keptOf("colorTemp", white.data))) };
  }
  const word = typeof said === "string" ? COLOR_WORDS[said] : undefined;
  const color = PLAIN_VALUES.color.safeParse(word ?? said);
  return color.success
    ? { trait, value: keptOf("color", color.data as PlainValue<"color">) }
    : no(
        `color takes a hue of 0 to 360 with a saturation of 0 to 100, or a word: ${Object.keys(COLOR_WORDS)
          .filter((one) => /^[a-z]+$/.test(one))
          .join(", ")}`,
        "error.home.badColor",
      );
}

/** `here`: the room of whoever asks, where they are in one. */
export function thingsMeant(home: Home, things: Pick<HomeThings, "said">, asked: ThingsAsked, here: string | undefined): ThingsMeaning {
  const { trait, value } = asked;
  const isOne = asked.thing !== undefined || asked.id !== undefined;
  const isWhole = !isOne && asked.room !== undefined && deviceKey(asked.room) === EVERY_ROOM;
  const place = asked.room === undefined || isWhole ? undefined : roomCalled(home, asked.room);
  if (place !== undefined && "wrong" in place) return place;
  if (asked.id === undefined && asked.thing === undefined && asked.room === undefined && here === undefined)
    return no(
      `which room? Ask the person, or give one: ${listed(home.rooms.map(({ name }) => name))}; "${EVERY_ROOM}" is the whole home`,
      "error.home.whichRoom",
    );
  // Of a room it is the lights that are meant, unless something else is said.
  const kind = asked.kind ?? "light";
  let them: readonly HomeThing[];
  if (asked.id !== undefined) {
    them = thingsOf(home).filter(({ id }) => id === asked.id);
    if (them.length === 0) return no(`there is no ${asked.id} in the home${TELL_THEM}`, "error.home.noThing", { id: asked.id });
  } else if (asked.thing === undefined) {
    const room = place?.name ?? here;
    them = thingsOf(home).filter((one) => one.kind === kind && (isWhole || one.room === room));
    if (them.length === 0) {
      const inWords = isWhole ? `the home has no ${kind}` : `there is no ${kind} in ${room ?? "that room"}`;
      // Nobody said a kind, so the room's lights were meant: who has a plug there is told why nothing was switched.
      return asked.kind === undefined && !isWhole && room !== undefined
        ? no(`${inWords}: a room is switched by its lights, and anything else by its name${TELL_THEM}`, "error.home.noLightThere", {
            room,
          })
        : no(`${inWords}${TELL_THEM}`, "error.home.noneThere");
    }
  } else {
    const found = thingCalled(home, asked.thing, place?.name, asked.kind);
    if ("wrong" in found) return found;
    them = found;
  }
  const needs = trait === "level" && isNothing(value) ? "onOff" : trait;
  const able = them.flatMap((thing) =>
    thing.has.flatMap(({ is, part = "" }) => (is === needs && (asked.part === undefined || part === asked.part) ? [{ thing, part }] : [])),
  );
  if (able.length === 0) {
    const [only] = them;
    const name = only === undefined ? "" : (namesOf(home).get(only.id) ?? only.id);
    // It may do that in another part of it than the one that was named.
    if (asked.part !== undefined && them.some(({ has }) => has.some(({ is }) => is === needs)))
      return no(`there is no part ${quoted(asked.part)} of it that has ${trait}`, "error.home.noPart", { name, part: asked.part });
    return them.length === 1
      ? no(`it has no ${trait}`, `error.home.cannot.${trait}`, { name })
      : no(`none of them has ${trait}`, "error.home.cannotAny");
  }
  const read = able.map(({ thing, part }) => ({ thing, part, read: valueOf(things, thing, part, trait, value) }));
  const good = read.flatMap(({ thing, part, read: its }) => ("value" in its ? [{ thing, id: thing.id, part, ...its }] : []));
  const [wrong] = read.flatMap(({ read: its }) => ("wrong" in its ? [its] : []));
  if (good.length === 0)
    return wrong ?? no(them.length === 1 ? "it is off, and so no dimmer" : "they are off, and so no dimmer", "error.home.isOff");
  const can = new Set(able.map(({ thing }) => thing));
  const stays = (one: (typeof good)[number]): boolean => !isOne && isLeftOut(one.thing, one.trait, one.value);
  return {
    changes: good.filter((one) => !stays(one)),
    leftOut: [...new Set(good.filter(stays).map(({ thing }) => thing))],
    unable: them.filter((one) => !can.has(one)),
    unknown: [...new Set(read.flatMap(({ thing, read: its }) => ("wrong" in its ? [thing] : [])))],
    isWhole,
  };
}
