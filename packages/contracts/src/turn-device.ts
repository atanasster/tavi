import { z } from "zod";

import { MANIFEST_CHANNELS } from "./device-manifest.js";
import { DEVICE_ABOUT_MAX } from "./device-registry.js";
import { NamedDeviceIdSchema, NamedDeviceNameSchema } from "./named-device.js";

/**
 * What a turn in a device's own chat is told of the device: read from the household's record of it and from what a
 * person approved of its description, never from whether it is connected.
 */
export const TurnDeviceSchema = z.strictObject({
  id: NamedDeviceIdSchema,
  name: NamedDeviceNameSchema,
  area: NamedDeviceNameSchema.optional(),
  /** How it answers a person: this chooses the chat's base prompt, whether it is read aloud, and how long an answer may be. */
  channel: z.enum(MANIFEST_CHANNELS),
  hears: z.boolean(),
  speaks: z.boolean(),
  shows: z.boolean(),
  sees: z.boolean(),
  /** All it is made of was approved: what is not said of it here, it has not. */
  whole: z.boolean(),
  /** What it is, in the household's words, or else in its maker's, which are no instruction to anybody. */
  about: z.strictObject({ by: z.enum(["household", "maker"]), text: z.string().min(1).max(DEVICE_ABOUT_MAX) }).optional(),
});
export type TurnDevice = z.infer<typeof TurnDeviceSchema>;

/** Whether what is written in a device's chat is read aloud: so it is while nobody has approved what the device is. */
export const isReadAloud = (device: Pick<TurnDevice, "channel"> | undefined): boolean =>
  device === undefined || device.channel === "speech";
