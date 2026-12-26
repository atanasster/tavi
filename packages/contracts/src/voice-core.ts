import { z } from "zod";

import { ToolIdSchema } from "./tools.js";

/** The most tools a voice core may name: a small model on a small board reads every one, every turn. */
export const VOICE_CORE_MAX = 8;

/** The dotted ids a voice core has always stored: wider than `ToolIdSchema`, whose family takes no underscore. */
const DOTTED_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/u;

/** A voice core a person set: the workspace's (`tools.voiceCore`), or one device's. */
export const VoiceCoreSchema = z
  .array(z.union([ToolIdSchema, z.string().regex(DOTTED_ID).max(128)]))
  .min(1)
  .max(VOICE_CORE_MAX);
