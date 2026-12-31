import { z } from "zod";

import { TAVI_CLUSTERS } from "./clusters.js";
import { ManifestDeviceSchema, QuantitySchema, UnitSchema } from "./device-manifest.js";
import { DeviceAreaSchema } from "./device-registry.js";
import { DISPLAY_SHAPES } from "./display.js";
import { DeviceWatchSchema, HardwareReportSchema } from "./hardware-ipc.js";
import { LinkNameSchema } from "./link-manifest.js";
import { NamedDeviceIdSchema, NamedDeviceNameSchema } from "./named-device.js";

/**
 * What a device is, what it can do and how it is now (`hardware` `facts`), for whoever has a row for it. Of what its maker
 * says only what a person approved, without the texts that read like an order; and nothing of how it is reached: no folder,
 * port, digest or token.
 */

const board = LinkNameSchema.nullable();

/** What it can do, all its boards together; what none of them says is not there. */
export const DeviceCanSchema = z.strictObject({
  hears: z
    .array(z.strictObject({ mics: z.number().int().positive(), trigger: z.enum(TAVI_CLUSTERS.Hearing.attributes.Trigger.values) }))
    .optional(),
  speaks: z.literal(true).optional(),
  shows: z
    .array(
      z.strictObject({
        /** In pixels. */
        width: z.number().int(),
        height: z.number().int(),
        shape: z.enum(DISPLAY_SHAPES),
        touch: z.boolean(),
      }),
    )
    .optional(),
  /** How many cameras. */
  sees: z.number().int().positive().optional(),
  moves: z.array(z.enum(TAVI_CLUSTERS.Move.attributes.Kind.values)).optional(),
  buttons: z.array(LinkNameSchema).optional(),
  lights: z.literal(true).optional(),
  measures: z
    .array(
      z.strictObject({
        board,
        id: LinkNameSchema,
        quantity: QuantitySchema,
        title: z.string().optional(),
        unit: UnitSchema,
        min: z.number().optional(),
        max: z.number().optional(),
        /** The most seconds between two of them. */
        everyS: z.number().int().positive().optional(),
      }),
    )
    .optional(),
  /** What it tells of that happens at it, by the kinds of its events. */
  notices: z.array(z.string()).optional(),
  /** Its sensors that say a state: a door, a leak, a room. */
  watches: z.array(z.strictObject({ board, id: LinkNameSchema, kind: z.string() })).optional(),
  tools: z.array(z.strictObject({ name: z.string(), title: z.string().optional() })).optional(),
  power: z.array(z.enum(["battery", "mains", "usb"])).optional(),
  /** It sleeps, and wakes as often as this where it says so. */
  sleeps: z.strictObject({ everyS: z.number().int().positive().optional() }).optional(),
  /** It comes and goes: that it is away is no fault. */
  comes: z.literal(true).optional(),
});
export type DeviceCan = z.infer<typeof DeviceCanSchema>;

export const DeviceFactsSchema = z.strictObject({
  id: NamedDeviceIdSchema,
  name: NamedDeviceNameSchema,
  room: DeviceAreaSchema.optional(),
  connected: z.boolean(),
  /**
   * The household's, asked for by somebody who is no admin: how it is now, when it was heard and what waits are not told, for
   * they say who is at home and when.
   */
  closed: z.literal(true).optional(),
  /** Its boards, and `board: null` for one that is a single thing. */
  boards: z
    .array(
      z.strictObject({
        board,
        /** What a person approved that it is; absent until somebody has. */
        made: ManifestDeviceSchema.partial({ model: true }).optional(),
        /** When it was let in. */
        since: z.string().optional(),
      }),
    )
    .readonly(),
  can: DeviceCanSchema,
  /** How it is now; absent where that is not told (`closed`). */
  now: z
    .strictObject({
      reports: z.array(HardwareReportSchema).readonly(),
      watches: z.array(DeviceWatchSchema).readonly(),
      /** When one that comes and goes was last here, while it is away. */
      awaySince: z.string().optional(),
    })
    .optional(),
  /** What it says of itself that nobody has approved yet: `changed` while something approved is in force. */
  waits: z
    .array(z.strictObject({ board, state: z.enum(["pending", "changed"]), firmware: ManifestDeviceSchema.shape.firmware }))
    .readonly()
    .optional(),
});
export type DeviceFacts = z.infer<typeof DeviceFactsSchema>;
