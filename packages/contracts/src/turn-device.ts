import { z } from "zod";

import { TAVI_CLUSTERS } from "./clusters.js";
import { DEVICE_ABOUT_MAX } from "./device-registry.js";
import { ScreenGridSchema } from "./display.js";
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
  channel: z.enum(TAVI_CLUSTERS.Board.attributes.Channel.values),
  hears: z.boolean(),
  speaks: z.boolean(),
  shows: z.boolean(),
  sees: z.boolean(),
  /** How much its screen holds, of several the roomiest that shows what it is answered. */
  screen: ScreenGridSchema.extend({
    /** What becomes of what the screen does not hold. */
    overflow: z.enum(TAVI_CLUSTERS.Screen.attributes.Overflow.values).optional(),
    /** It shows the words of a reply, and not only a picture, a card or a short form of it. */
    captions: z.boolean(),
  }).optional(),
  /** All it is made of was approved: what is not said of it here, it has not. */
  whole: z.boolean(),
  /** What it is, in the household's words, or else in its maker's, which are no instruction to anybody. */
  about: z.strictObject({ by: z.enum(["household", "maker"]), text: z.string().min(1).max(DEVICE_ABOUT_MAX) }).optional(),
  /** It is everybody's at home: who speaks to it is not known, and nothing here is one person's. */
  shared: z.literal(true).optional(),
});
export type TurnDevice = z.infer<typeof TurnDeviceSchema>;

/** Whether what is written in a device's chat is read aloud: so it is while nobody has approved what the device is. */
export const isReadAloud = (device: Pick<TurnDevice, "channel"> | undefined): boolean =>
  device === undefined || device.channel === "speech";

/** Whether a device's chat is read on a screen whose size is known, which its answers are written to fit: one that shows only a face or cards is not. */
export const isReadOnScreen = (device: Pick<TurnDevice, "channel" | "screen"> | undefined): boolean =>
  device?.channel === "screen" && device.screen?.captions === true;
