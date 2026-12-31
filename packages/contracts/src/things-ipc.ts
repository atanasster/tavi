import { z } from "zod";

import { HomeThingIdSchema } from "./home.js";
import { HomeNameSchema } from "./home-sensors.js";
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
export const ThingsPayloadSchema = z.discriminatedUnion("action", [
  /** The things of the home, how each is, and those that a way in brings and nobody placed yet. */
  z.strictObject({ action: z.literal("list") }),
  /** By its id, or as somebody calls it: one thing, or what a room has of a kind. */
  z.strictObject({
    action: z.literal("set"),
    id: HomeThingIdSchema.optional(),
    room: said.optional(),
    thing: said.optional(),
    kind: z.enum(THING_KINDS).optional(),
    trait: z.enum(SET_TRAITS),
    value: ThingSaidSchema,
  }),
  /** Puts back what whoever asks changed last. */
  z.strictObject({ action: z.literal("undo") }),
  /** What a person says of one; one that is not in the home yet comes into it by this. Null takes back what was said. */
  z.strictObject({
    action: z.literal("change"),
    id: HomeThingIdSchema,
    name: HomeNameSchema.nullable().optional(),
    room: said.nullable().optional(),
    holds: z.enum(PLUG_HOLDS).nullable().optional(),
  }),
  /** What waits to be added now, as far as this computer can see. */
  z.strictObject({ action: z.literal("find") }),
  /** Begins to add what has this code, the one in digits or what its QR code says; one at a time. The Wi-Fi is for one that is on no network. */
  z.strictObject({
    action: z.literal("add"),
    code: z.string().trim().min(1).max(256),
    wifi: z.strictObject({ name: z.string().min(1).max(32), password: z.string().max(64) }).optional(),
  }),
  /** How adding goes, and an end to it. */
  z.strictObject({ action: z.enum(["adding", "stop"]), job: z.string().max(64) }),
  /** Has it show which one it is. */
  z.strictObject({ action: z.literal("blink"), id: HomeThingIdSchema }),
  /** Lets go of it and takes it out of the home; `withOthers` where a bridge brings others that go with it. */
  z.strictObject({ action: z.literal("remove"), id: HomeThingIdSchema, withOthers: z.literal(true).optional() }),
  /** A Matter server that the home runs already, by the name it is to have in the ids of its things. Null forgets it, and it goes on running. */
  z.strictObject({ action: z.literal("server"), name: z.string().max(64), url: z.string().max(512).nullable() }),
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
  holds: z.enum(PLUG_HOLDS).optional(),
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
  rooms: z.array(z.object({ name: z.string(), also: z.array(z.string()).optional() })),
  things: z.array(ThingNowSchema),
  /** The ways in that cannot be reached now. */
  down: z.array(z.string()),
  /** How many changes chats and boards made since the start: read from a plain sentence, and made by the model. Never the words. */
  changed: z.object({ bySentence: z.number().int().nonnegative(), byModel: z.number().int().nonnegative() }),
});
export type ThingsList = z.infer<typeof ThingsListSchema>;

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
});
export type ThingsAdding = z.infer<typeof ThingsAddingSchema>;

export const ThingsBlinkedSchema = z.object({ blinks: z.boolean() });
export type ThingsBlinked = z.infer<typeof ThingsBlinkedSchema>;

/** `isTold`: it was told that it is this home's no more. Else it still believes that it is, until somebody resets it. */
export const ThingsRemovedSchema = z.object({ isTold: z.boolean(), names: z.array(z.string()) });
export type ThingsRemoved = z.infer<typeof ThingsRemovedSchema>;
