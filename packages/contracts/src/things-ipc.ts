import { z } from "zod";

import { HOME_ROOM_ALSO_MAX, HOME_THINGS_MAX, HomeThingIdSchema } from "./home.js";
import { HOME_HISTORY_KEEPS, HomeNameSchema } from "./home-sensors.js";
import { AskedAgainSchema } from "./password-input.js";
import { THING_CODE_MAX } from "./thing-codes.js";
import { PLUG_HOLDS, SET_TRAITS, THING_ADD_FAILS, THING_ADD_STAGES, THING_KINDS, THING_REFUSALS, THING_TRAIT_NAMES } from "./things.js";

/**
 * What a page, the phone app and the terminal ask of the home's lights, plugs, switches and meters. Every value is said in
 * plain units (`PLAIN_VALUES`), both ways.
 */

/** A value as somebody says it: `true`, `40`, `"+20"`, `"red"`, or a colour by its hue and saturation. */
export const ThingSaidSchema = z.union([
  z.boolean(),
  z.number(),
  z.string().trim().min(1).max(32),
  z.strictObject({ hue: z.number(), saturation: z.number() }),
]);

const said = z.string().trim().min(1).max(64);
/** What a person says of one. Null takes back what was said; left out: as it is. */
const ThingChangeSchema = z.strictObject({
  id: HomeThingIdSchema,
  name: HomeNameSchema.nullable().optional(),
  room: said.nullable().optional(),
  holds: z.enum(PLUG_HOLDS).nullable().optional(),
  /** For how long what it draws is remembered. Null: no more, and what was is deleted. */
  remember: z.enum(HOME_HISTORY_KEEPS).nullable().optional(),
});
export const ThingsPayloadSchema = z.discriminatedUnion("action", [
  /** The things of the home, how each is, and those that a way in brings and nobody placed yet. */
  z.strictObject({ action: z.literal("list") }),
  /** By its id, or as somebody calls it: one thing, or what a room has of a kind. `part`: that part of each alone, as one outlet of a strip. */
  z.strictObject({
    action: z.literal("set"),
    id: HomeThingIdSchema.optional(),
    part: z.string().min(1).max(64).optional(),
    room: said.optional(),
    thing: said.optional(),
    kind: z.enum(THING_KINDS).optional(),
    trait: z.enum(SET_TRAITS),
    value: ThingSaidSchema,
  }),
  /** Puts back what whoever asks changed last. */
  z.strictObject({ action: z.literal("undo") }),
  /** What the home draws, and drew over the last seven days. */
  z.strictObject({ action: z.literal("power") }),
  /** What a person says of one; one that is not in the home yet comes into it by this. */
  ThingChangeSchema.extend({
    action: z.literal("change"),
    /** It measures all that the home draws: true takes that from another that did. */
    whole: z.literal(true).nullable().optional(),
    /** Another of its kind in the room has this name, and the two are one thing to say: they switch and dim together. */
    together: z.literal(true).optional(),
  }),
  /** The same of many at once, as they are ticked on one list: all of it, or nothing. */
  z.strictObject({ action: z.literal("change-all"), things: z.array(ThingChangeSchema).min(1).max(HOME_THINGS_MAX) }),
  /** Whose a room is: `household` for everybody's, or a person's id or name. What switches in one person's room is theirs and the admins' alone. */
  z.strictObject({ action: z.literal("room"), room: said, whose: z.string().trim().min(1).max(128) }),
  /** Whether this computer can bring things in: the first of `THING_CHECKS` that fails. Where none does, what speaks to them is started, which the first time takes a while. */
  z.strictObject({
    action: z.literal("checks"),
    /** Whoever is about to add with the phone's own page is asked for their password now, where adding asks for it: that page covers the app's. */
    toAdd: z.literal(true).optional(),
    password: AskedAgainSchema,
  }),
  /** What waits to be added now, as far as this computer can see. `quiet`: nothing is started for it. */
  z.strictObject({ action: z.literal("find"), quiet: z.literal(true).optional() }),
  /**
   * Begins to add what has this code, the one in digits or what its QR code says; one at a time. The Wi-Fi is for one that is on
   * no network: said now, and kept for the next one where `keep` says so and this one came in by it; or the one that was `kept`.
   * A phone that brought it onto the network itself may have no code, but its `passcode` and its address there.
   */
  z.strictObject({
    action: z.literal("add"),
    code: z.union([
      z.string().trim().min(1).max(THING_CODE_MAX),
      z.strictObject({ passcode: z.number().int().min(1).max(99_999_998), address: z.union([z.ipv4(), z.ipv6()]) }),
    ]),
    wifi: z
      .union([
        z.strictObject({ name: z.string().min(1).max(32), password: z.string().max(64), keep: z.literal(true).optional() }),
        z.literal("kept"),
      ])
      .optional(),
    password: AskedAgainSchema,
  }),
  z.strictObject({ action: z.literal("forget-wifi") }),
  /** What else a room is called, in place of what it was called too. */
  z.strictObject({ action: z.literal("room-names"), room: HomeNameSchema, also: z.array(z.string().max(64)).max(HOME_ROOM_ALSO_MAX) }),
  /** How adding goes; with no `job`, of the last one, for whoever left meanwhile. */
  z.strictObject({ action: z.literal("adding"), job: z.string().max(64).optional() }),
  z.strictObject({ action: z.literal("stop"), job: z.string().max(64) }),
  /** Has it show which one it is. */
  z.strictObject({ action: z.literal("blink"), id: HomeThingIdSchema }),
  /** Lets go of it and takes it out of the home; `withOthers` where a bridge brings others that go with it. */
  z.strictObject({
    action: z.literal("remove"),
    id: HomeThingIdSchema,
    withOthers: z.literal(true).optional(),
    password: AskedAgainSchema,
  }),
  /** `by`, of the same kind, takes the place of `id`, as a new bulb does of one that died: its room, its name and what it holds. `id` is let go of. */
  z.strictObject({ action: z.literal("replace"), id: HomeThingIdSchema, by: HomeThingIdSchema, password: AskedAgainSchema }),
  /** A Matter server that the home runs already, by the name it is to have in the ids of its things. Null forgets it, and it goes on running. */
  z.strictObject({ action: z.literal("server"), name: z.string().max(64), url: z.string().max(512).nullable() }),
  /** The Home Assistants that say on the home's network where they are. */
  z.strictObject({ action: z.literal("systems") }),
  /**
   * Begins to let Tavi in at the Home Assistant there: answered with its own page to sign in on, from which the browser comes
   * back to `origin`. A page's is where it was loaded from, whatever it says.
   */
  z.strictObject({
    action: z.literal("connect"),
    url: z.string().trim().min(1).max(512),
    origin: z.string().max(512),
    password: AskedAgainSchema,
  }),
  /** How that goes, or how it went the last time, for whoever left meanwhile. */
  z.strictObject({ action: z.literal("connecting") }),
  /** Gives the permission back, and takes what came by it out of the home. */
  z.strictObject({ action: z.literal("disconnect"), password: AskedAgainSchema }),
  /** The MQTT broker that things say how they are at. Null forgets it. */
  z.strictObject({
    action: z.literal("broker"),
    url: z.string().max(512).nullable(),
    username: z.string().min(1).max(128).optional(),
    secret: z.string().min(1).max(1_024).optional(),
    prefix: z.string().max(64).optional(),
    password: AskedAgainSchema,
  }),
]);
export type ThingsPayload = z.infer<typeof ThingsPayloadSchema>;

/** `away`: it does not answer, as a bulb switched off at the wall. `down`: what it comes by cannot be reached. `unknown`: not heard of yet. */
export const THING_STATES = ["there", "away", "down", "gone", "unknown"] as const;
export type ThingState = (typeof THING_STATES)[number];

const PlainSchema = z.union([z.boolean(), z.number(), z.object({ hue: z.number(), saturation: z.number() })]);
export const ThingNowSchema = z.object({
  id: z.string(),
  kind: z.enum(THING_KINDS),
  name: z.string().optional(),
  /** Its name is its maker's, or another system's. */
  foreign: z.literal(true).optional(),
  room: z.string().optional(),
  /** The room that another system has it in, of one that nobody placed yet. */
  area: z.string().optional(),
  /** Of one that nobody placed yet: it measures the room that it is in, so it cannot be in none. */
  needsRoom: z.literal(true).optional(),
  holds: z.enum(PLUG_HOLDS).optional(),
  remember: z.enum(HOME_HISTORY_KEEPS).optional(),
  whole: z.literal(true).optional(),
  maker: z.string().optional(),
  /** Nobody placed it yet. */
  isNew: z.literal(true).optional(),
  state: z.enum(THING_STATES),
  has: z.array(
    z.object({
      part: z.string(),
      trait: z.enum(THING_TRAIT_NAMES),
      value: PlainSchema.optional(),
      /** The coldest and the warmest that its white goes to. */
      kelvin: z.tuple([z.number(), z.number()]).optional(),
    }),
  ),
});
export type ThingNow = z.infer<typeof ThingNowSchema>;

export const ThingsListSchema = z.object({
  rooms: z.array(
    z.object({
      name: z.string(),
      also: z.array(z.string()).optional(),
      /** The one person whose room it is; nobody, of one that is everybody's. */
      whose: z.object({ id: z.string(), name: z.string() }).optional(),
    }),
  ),
  things: z.array(ThingNowSchema),
  /** The room that what was just asked added to the home, where a thing was given one that was not there: said, since a slip of the hand makes one too. */
  newRoom: z.string().optional(),
  /** The thing of another room that has the name just given: the name alone then means either. */
  sameName: z.strictObject({ name: z.string(), room: z.string().optional() }).optional(),
  /** The room that a new thing is most likely in: that of the home's Tavi devices, where they all stand in one. Told to admins. */
  near: z.string().optional(),
  /** The ways in that cannot be reached now. */
  down: z.array(z.string()),
  /** How many changes chats and boards made since the start: read from a plain sentence, and made by the model. Never the words. Told to admins. */
  changed: z.object({ bySentence: z.number().int().nonnegative(), byModel: z.number().int().nonnegative() }).optional(),
  /** Who puts what is noticed of the home into words: a model that runs somewhere else, or a heartbeat plugin that is given it. */
  wordedBy: z.object({ is: z.enum(["model", "plugin"]), name: z.string() }).optional(),
  /**
   * The home's Home Assistant. `signedOut`: it lets Tavi in no more, until somebody signs in there again. `off`: it is not
   * listened to, for the add-on that does is turned off or not installed.
   */
  homeAssistant: z.object({ url: z.string(), how: z.enum(["there", "down", "signedOut", "off"]) }).optional(),
  /** Its MQTT broker. */
  mqtt: z.object({ url: z.string(), how: z.enum(["there", "down", "off"]) }).optional(),
});
export type ThingsList = z.infer<typeof ThingsListSchema>;

/** Why a home's Home Assistant did not let Tavi in: the person said no there, or too late; or it stopped answering. */
export const CONNECT_FAILS = ["refused", "late", "failed"] as const;
export type ConnectFail = (typeof CONNECT_FAILS)[number];

/** What one thing draws, or several together: in watts and kilowatt-hours, by the days of the home's own time zone. */
export const PowerSumSchema = z.object({
  /** Now, of those that can be reached. */
  watts: z.number().optional(),
  today: z.number().optional(),
  /** By this time of an ordinary day: the middle one of those that are remembered, once there are enough. */
  usual: z.number().optional(),
  /** The last seven, today the last of them. Null: nothing of it is known. Empty where nothing is remembered. */
  days: z.array(z.object({ day: z.string(), kWh: z.number().nullable() })),
  /** There is less than a day of it. */
  isLearning: z.literal(true).optional(),
  /** Some of it is worked out from the watts, as there is a meter that does not count. */
  isWorkedOut: z.literal(true).optional(),
  /** So many meters of it are not remembered, and are only in its watts. */
  unremembered: z.number().int().positive().optional(),
});
export type PowerSum = z.infer<typeof PowerSumSchema>;
export const ThingsPowerSchema = z.object({
  /** The home's rooms by all their names, those with no meter too. */
  places: ThingsListSchema.shape.rooms,
  /** Absent where nothing measures. `isWhole`: by the one meter of the whole home, of which the others are parts. */
  home: PowerSumSchema.extend({ isWhole: z.literal(true).optional() }).optional(),
  rooms: z.array(PowerSumSchema.extend({ room: z.string().optional() })),
  things: z.array(
    PowerSumSchema.extend({
      ...{ id: z.string(), name: z.string(), room: z.string().optional() },
      /** It is the whole home's, and no part of the room that it hangs in. */
      whole: z.literal(true).optional(),
    }),
  ),
});
export type ThingsPower = z.infer<typeof ThingsPowerSchema>;

/** What became of each: `done` once it said so itself; `replaced` where it was told something else meanwhile. */
export const THING_ENDS = ["done", "unanswered", "replaced", "refused"] as const;
export const ThingsSetSchema = z.object({
  ends: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      how: z.enum(THING_ENDS),
      why: z.enum(THING_REFUSALS).optional(),
    }),
  ),
  /** Those of the room that are to stay on, and were left. */
  leftOut: z.array(z.string()),
  /** Those that were to be brighter or dimmer, and have not said how bright they are. */
  unknown: z.array(z.string()),
});
export type ThingsSet = z.infer<typeof ThingsSetSchema>;

/**
 * What this computer needs before it can bring things in, in the order they are looked at: a system that Tavi can do it on, a
 * network with IPv6, one that passes on what is said to everybody on it, and the add-on.
 */
export const THING_CHECKS = ["notHere", "noIpv6", "noMulticast", "noAddOn"] as const;
export type ThingCheck = (typeof THING_CHECKS)[number];
export const ThingsChecksSchema = z.object({
  failed: z.enum(THING_CHECKS).optional(),
  /** Whether one that is on no network yet can be brought onto it from here. */
  hasBluetooth: z.boolean(),
  /** The Wi-Fi that is kept for the next one. */
  wifi: z.string().optional(),
});
export type ThingsChecks = z.infer<typeof ThingsChecksSchema>;

export const ThingsFoundSchema = z.object({
  found: z.array(
    z.object({
      key: z.string(),
      title: z.string().optional(),
      maker: z.string().optional(),
      kind: z.enum(THING_KINDS).optional(),
      by: z.enum(["network", "bluetooth"]),
    }),
  ),
});
export type ThingsFound = z.infer<typeof ThingsFoundSchema>;

/** How adding goes: `stage` is where it is, or where it failed. */
export const ThingsAddingSchema = z.object({
  job: z.string(),
  stage: z.enum(THING_ADD_STAGES),
  how: z.enum(["going", "done", "failed"]),
  why: z.enum(THING_ADD_FAILS).optional(),
  /** The ids of what came, once it is done. */
  things: z.array(z.string()).optional(),
  /** So many of a pack that has one code for all of it did not come. */
  missing: z.number().int().positive().optional(),
});
export type ThingsAdding = z.infer<typeof ThingsAddingSchema>;

export const ThingsSystemsSchema = z.object({ found: z.array(z.object({ url: z.string(), name: z.string().optional() })) });
export type ThingsSystems = z.infer<typeof ThingsSystemsSchema>;

/** `page`: where the person signs in, while that is waited for. */
export const ThingsConnectingSchema = z.object({
  how: z.enum(["none", "waiting", "done", "failed"]),
  page: z.string().optional(),
  why: z.enum(CONNECT_FAILS).optional(),
});
export type ThingsConnecting = z.infer<typeof ThingsConnectingSchema>;

export const ThingsBlinkedSchema = z.object({ blinks: z.boolean() });
export type ThingsBlinked = z.infer<typeof ThingsBlinkedSchema>;

/** `isTold`: what was let go of was told that it is this home's no more. Else it still believes that it is, until somebody resets it. */
export const ThingsRemovedSchema = z.object({ isTold: z.boolean(), names: z.array(z.string()) });
export type ThingsRemoved = z.infer<typeof ThingsRemovedSchema>;

/** What each action is answered with. */
export const THINGS_ANSWERS = {
  list: ThingsListSchema,
  set: ThingsSetSchema,
  undo: ThingsSetSchema,
  power: ThingsPowerSchema,
  change: ThingsListSchema,
  room: ThingsListSchema,
  checks: ThingsChecksSchema,
  find: ThingsFoundSchema,
  add: ThingsAddingSchema,
  "forget-wifi": ThingsListSchema,
  "room-names": ThingsListSchema,
  adding: ThingsAddingSchema,
  stop: ThingsAddingSchema,
  blink: ThingsBlinkedSchema,
  remove: ThingsRemovedSchema,
  replace: ThingsRemovedSchema,
  server: ThingsListSchema,
  "change-all": ThingsListSchema,
  systems: ThingsSystemsSchema,
  connect: ThingsConnectingSchema,
  connecting: ThingsConnectingSchema,
  disconnect: ThingsListSchema,
  broker: ThingsListSchema,
} as const satisfies Record<ThingsPayload["action"], z.ZodType>;
export type ThingsAnswer<Action extends ThingsPayload["action"] = ThingsPayload["action"]> = z.infer<(typeof THINGS_ANSWERS)[Action]>;
