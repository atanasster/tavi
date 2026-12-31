import { z } from "zod";

import { HomeThingIdSchema } from "./home.js";
import { HomeNameSchema } from "./home-sensors.js";
import { PLUG_HOLDS, SET_TRAITS, THING_KINDS, THING_REFUSALS, THING_TRAIT_NAMES } from "./things.js";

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
