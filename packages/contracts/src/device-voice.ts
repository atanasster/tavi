import { z } from "zod";

import type { Locale } from "./i18n.js";

/** The name of a voice that is set up beside each language's own, for a device to be given. */
export const DeviceVoiceSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "a voice's name is lower-case letters and digits, with hyphens between")
  .max(40);

/** One of them, and what it speaks. */
export interface NamedVoice {
  readonly name: string;
  readonly lang: Locale;
}
