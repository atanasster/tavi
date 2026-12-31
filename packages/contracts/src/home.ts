import { z } from "zod";

import { deviceKey } from "./device-registry.js";
import {
  HOME_HISTORY_KEEPS,
  HOME_OTHERS_MAX,
  HOME_PICTURES,
  HOME_READING_KINDS,
  HomeComfortableSchema,
  HomeMeasureSchema,
  HomeNameSchema,
  HomeReadingKindSchema,
  HomeSensorKindSchema,
  homeShowOf,
  isOtherKind,
  type HomeSensors,
  type NamedSensor,
} from "./home-sensors.js";
import { homeAssistantUrlProblem, matterUrlProblem, MQTT_PREFIX_PATTERN, mqttUrlProblem } from "./sensor-rules.js";
import { isMeterTrait, isThingTrait, MiredsSchema, PLUG_HOLDS, THING_KINDS, THING_TRAIT_NAMES, ThingPartNameSchema } from "./things.js";
import { definedOnly } from "./util.js";

/**
 * `home`: the one list of what is in the home and in which room, whoever made it. What others made (`things.ts`), a home
 * system's sensors and what a device of the household's own measures or watches are all entries of it, and a device stands in
 * one of its rooms. The pages, the history and the chats read it.
 */

/** Halls and cupboards have lights too. A screen shows no more than `HOME_ROOMS_SHOWN` of them. */
export const HOME_ROOMS_MAX = 40;
export const HOME_THINGS_MAX = 512;
/** So many parts of one thing: a bridge's are things of their own. */
const THING_PARTS_MAX = 64;
/** What else a room is called: in another language, or for short. */
export const HOME_ROOM_ALSO_MAX = 6;

/**
 * Who a thing is: by which way it came in, by which server there, and its id there, as `matter:home/4`.
 * `device:greenhouse/coach/soil` is what a device served by name measures or watches (`boardSensorId`).
 */
export const HomeThingIdSchema = z
  .string()
  .regex(
    /^(?:(?!device:)[a-z]{2,16}:[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9_-]{1,64}|device:[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,30}[A-Za-z0-9_-])?(?:\/[A-Za-z0-9_.-]{1,32}){1,2})$/,
  );

/** A sensor is a thing that is only that, or one part of a thing (`partSensorId`). */
const isSensorId = (said: string): boolean =>
  HomeThingIdSchema.safeParse(said).success ||
  (HomeThingIdSchema.safeParse(said.slice(0, said.lastIndexOf("/"))).success &&
    ThingPartNameSchema.safeParse(said.slice(said.lastIndexOf("/") + 1)).success);

/** One thing that it says or does. */
const HomePartSchema = z.strictObject({
  /** Absent of one that is only one thing. */
  part: ThingPartNameSchema.optional(),
  /** A kind of sensor, as a person says it, or a trait of the standard's (`THING_TRAITS`). */
  is: z.union([HomeSensorKindSchema, z.enum(THING_TRAIT_NAMES)]),
  /** Of a kind of reading that Tavi has no word for. */
  measure: HomeMeasureSchema.optional(),
  /** Of a light's white. */
  mireds: MiredsSchema.optional(),
});
export type HomePart = z.infer<typeof HomePartSchema>;

const HomeThingSchema = z.strictObject({
  id: HomeThingIdSchema,
  kind: z.enum(THING_KINDS),
  room: HomeNameSchema.optional(),
  name: HomeNameSchema.optional(),
  /** Its name is as its maker or another system has it, and no person wrote it: text of somebody else's. */
  foreign: z.literal(true).optional(),
  /** Of a plug, once a person said. */
  holds: z.enum(PLUG_HOLDS).optional(),
  /** For how long what it draws is remembered, once a person wanted that. */
  remember: z.enum(HOME_HISTORY_KEEPS).optional(),
  /** It measures all that the home draws, and so what the other meters say is a part of it. */
  whole: z.literal(true).optional(),
  /** What says how full its battery is: another sensor of its source, or a part of the thing itself. */
  battery: z.string().refine(isSensorId).optional(),
  has: z.array(HomePartSchema).min(1).max(THING_PARTS_MAX),
});
export type HomeThing = z.infer<typeof HomeThingSchema>;
/** Whether it says what it draws. */
export const isMeter = ({ has }: Pick<HomeThing, "has">): boolean => has.some(({ is }) => isMeterTrait(is));

export const HomePlaceSchema = z.strictObject({
  /** Stays through a rename, so that what stands in it is known to. */
  id: z.string().regex(/^r[1-9]\d{0,5}$/),
  name: HomeNameSchema,
  also: z.array(HomeNameSchema).max(HOME_ROOM_ALSO_MAX).optional(),
  picture: z.enum(HOME_PICTURES).optional(),
  /** One person's, by their id: what switches there is theirs and the admins' alone. Absent: everybody's at home. */
  whose: z.string().min(1).max(128).optional(),
  /**
   * What is comfortable in a room where it is not as in the rest of the home: a kind that is not in it is as there.
   * `outside`: nothing is, and it is called neither cool nor damp.
   */
  comfortable: HomeComfortableSchema.optional(),
  outside: z.literal(true).optional(),
});
export type HomePlace = z.infer<typeof HomePlaceSchema>;

/** What the ids of a Matter server's things have after `matter:`. */
const MATTER_SERVER_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** The one that Tavi runs itself, once a home has something for it. */
export const OWN_MATTER_SERVER = "home";
/** So many more of the home's own beside it. */
export const MATTER_SERVERS_MAX = 4;
export const isMatterServerName = (name: string): boolean => MATTER_SERVER_PATTERN.test(name) && name !== OWN_MATTER_SERVER;

const addressOf = (problem: (url: string) => string | undefined) =>
  z
    .string()
    .max(512)
    .refine((url) => problem(url) === undefined);

/** Why a home is not one, in the words of its schema. */
export const HOME_MESSAGE =
  "each room and each of its names once, each thing once, in a room that is there or with a name, one kind of reading in one unit, and what is drawn remembered only of what measures it, one of them the whole home's";

export const HomeSchema = z
  .strictObject({
    /** In the order they are shown. One stands by itself, with or without anything in it. */
    rooms: z.array(HomePlaceSchema).max(HOME_ROOMS_MAX),
    things: z.array(HomeThingSchema).max(HOME_THINGS_MAX),
    /** The kinds of reading that are remembered. Absent: none, for tavi remembers nothing of a home until a person says so. */
    history: z
      .strictObject({
        kinds: z
          .array(HomeReadingKindSchema)
          .min(1)
          .max(HOME_READING_KINDS.length + HOME_OTHERS_MAX),
        keep: z.enum(HOME_HISTORY_KEEPS),
      })
      .optional(),
    /** Absent, and of a kind that is not in it: `HOME_COMFORTABLE`. */
    comfortable: HomeComfortableSchema.optional(),
    /** The Matter servers that the home runs itself, by name, each at its WebSocket's address. */
    matter: z
      .record(z.string().refine(isMatterServerName), addressOf(matterUrlProblem))
      .refine((servers) => Object.keys(servers).length <= MATTER_SERVERS_MAX)
      .optional(),
    /** The Home Assistant whose things come into it. What lets Tavi in there is kept apart, and never said. */
    homeAssistant: z.strictObject({ url: addressOf(homeAssistantUrlProblem) }).optional(),
    /** An MQTT broker that things say how they are at, in Home Assistant's discovery form. Its password is kept apart too. */
    mqtt: z
      .strictObject({
        url: addressOf(mqttUrlProblem),
        username: z.string().min(1).max(128).optional(),
        /** Where they say what they are. Absent: `homeassistant`. */
        prefix: z.string().regex(MQTT_PREFIX_PATTERN).optional(),
      })
      .optional(),
  })
  .refine(({ rooms, things }) => {
    const names = new Set(rooms.map(({ name }) => name));
    const called = rooms.flatMap(({ name, also = [] }) => [name, ...also].map(deviceKey));
    const parts = things.flatMap(({ has }) => has);
    const others = parts.filter(({ is }) => isOtherKind(is));
    /** Two rooms are drawn beside each other: hundredths and grams would be two numbers with nothing between them. */
    const units = new Set(others.map(({ is, measure }) => `${is} ${measure?.unit ?? ""}`));
    const kinds = new Set(others.map(({ is }) => is));
    return (
      new Set(rooms.map(({ id }) => id)).size === rooms.length &&
      new Set(called).size === called.length &&
      rooms.every(({ name, also = [] }) => [name, ...also].every((one) => one === one.trim())) &&
      new Set(things.map(({ id }) => id)).size === things.length &&
      things.every(({ has }) => new Set(has.map(({ part = "", is }) => `${is} ${part}`)).size === has.length) &&
      things.every(({ room, name }) => (room === undefined ? name !== undefined : names.has(room))) &&
      // What a room is told by means nothing with no room; a door or an alarm goes by its name too.
      things.every(({ room, has }) => room !== undefined || has.every(({ is }) => isThingTrait(is) || homeShowOf(is) !== is)) &&
      things.every(({ kind, holds }) => holds === undefined || kind === "plug") &&
      things.every((thing) => (thing.remember === undefined && thing.whole === undefined) || isMeter(thing)) &&
      things.filter(({ whole }) => whole === true).length <= 1 &&
      parts.every(({ is, measure }) => isOtherKind(is) === (measure !== undefined)) &&
      parts.every(({ is, mireds }) => mireds === undefined || is === "colorTemp") &&
      kinds.size <= HOME_OTHERS_MAX &&
      units.size === kinds.size
    );
  }, HOME_MESSAGE);
export type Home = z.infer<typeof HomeSchema>;

export const NO_HOME: Home = { rooms: [], things: [] };

/** The home with its sensors one by one, as the pages, the history and what edits them take them. */
export interface HomePlaces extends HomeSensors {
  readonly rooms: Home["rooms"];
  readonly matter?: Home["matter"];
  readonly homeAssistant?: Home["homeAssistant"];
  readonly mqtt?: Home["mqtt"];
}

const newSensor = (id: string): HomeThing => ({ id, kind: "sensor", has: [] });

/** How one part of a thing is named where each is told by itself. */
export const partSensorId = (id: string, part: string | undefined): string => (part === undefined ? id : `${id}/${part}`);

/** What of the home is a sensor, each part by itself, in the order of the things. */
export function placesOf({ things, ...home }: Home): HomePlaces {
  return {
    ...home,
    sensors: things.flatMap(({ id, room, name, battery, has }) =>
      has.flatMap(({ part, is, measure }): NamedSensor[] =>
        isThingTrait(is) ? [] : [{ sensor: partSensorId(id, part), is, ...definedOnly({ measure, room, name, battery }) }],
      ),
    ),
  };
}

/**
 * `home` with its sensors as `places` has them. One that was there keeps its place in the list and all else that is known of
 * its thing; a thing with nothing left goes. A thing is in one room and has one name: what was changed of any part is so of it.
 */
export function withPlaces(home: Home, { sensors, ...places }: HomePlaces): Home {
  const of = new Map(
    home.things.flatMap((thing) => thing.has.map(({ part }) => [partSensorId(thing.id, part), { id: thing.id, part }] as const)),
  );
  const left = new Map<string, NamedSensor[]>();
  for (const one of sensors) {
    const { id } = of.get(one.sensor) ?? { id: one.sensor };
    left.set(id, [...(left.get(id) ?? []), one]);
  }
  const before = new Map(home.things.map((thing) => [thing.id, thing]));
  const made = (id: string): HomeThing[] => {
    const its = left.get(id) ?? [];
    const { room: stood, name: named, battery: had, foreign, has, ...rest } = before.get(id) ?? newSensor(id);
    const traits = has.filter(({ is }) => isThingTrait(is));
    const last = its.find((one) => one.room !== stood || one.name !== named || one.battery !== had) ?? its[0];
    if (last === undefined) return traits.length === 0 ? [] : [{ ...(before.get(id) ?? rest), has: traits }];
    const { room, name, battery } = last;
    return [
      {
        ...rest,
        ...definedOnly({ room, name, battery, foreign: name === named ? foreign : undefined }),
        has: [
          ...traits,
          ...its.map(({ sensor, is, measure }) => ({ ...definedOnly({ part: of.get(sensor)?.part }), is, ...definedOnly({ measure }) })),
        ],
      },
    ];
  };
  const { rooms, history, comfortable, matter, homeAssistant, mqtt } = places;
  return {
    rooms,
    ...definedOnly({
      history: history === undefined ? undefined : { kinds: [...history.kinds], keep: history.keep },
      comfortable,
      matter,
      homeAssistant,
      mqtt,
    }),
    things: [...new Set([...before.keys(), ...left.keys()])].flatMap(made),
  };
}

/** A room of this name, new to the home. */
export const newPlace = (rooms: readonly HomePlace[], name: string): HomePlace => ({
  id: `r${String(1 + Math.max(0, ...rooms.map(({ id }) => Number(id.slice(1)))))}`,
  name,
});

/** A name as people say it: its article is no part of it. */
export const saidName = (said: string): string => deviceKey(said).replace(/^the /, "");

/** The room that `said` names, by any of its names; one that is written just so before one that is not. */
export const placeCalled = <Place extends Pick<HomePlace, "name"> & { readonly also?: readonly string[] | undefined }>(
  rooms: readonly Place[],
  said: string,
): Place | undefined => {
  const names = ({ name, also = [] }: Place): readonly string[] => [name, ...also];
  return (
    rooms.find((room) => names(room).includes(said)) ??
    rooms.find((room) => names(room).some((name) => deviceKey(name) === deviceKey(said)))
  );
};

/** What a device that stands in a room of `before` stands in once the home is `after`: by room, its new name, or null where it is gone. */
export function movedRooms(before: Home | undefined, after: Home | undefined): ReadonlyMap<string, string | null> {
  const names = new Map((after?.rooms ?? []).map(({ id, name }) => [id, name]));
  const left = new Set(names.values());
  return new Map(
    (before?.rooms ?? []).flatMap(({ id, name }) => {
      const now = names.get(id);
      // One of that name is there under another id: it was written anew.
      return now === name || (now === undefined && left.has(name)) ? [] : [[name, now ?? null] as const];
    }),
  );
}
