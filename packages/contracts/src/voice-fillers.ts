import type { Locale } from "./i18n.js";

/**
 * Fillers: a short phrase a spoken device says while a tool runs and nothing has been said yet, so a slow turn is
 * not silence. Each is named, so the device synthesises it once (its text comes with `device settings`) and plays
 * it from memory. A filler is spoken and never enters the model's context.
 *
 * Two tiers: the phrase a built-in declares for itself (`ToolDefinition.voiceFiller`, `TOOL_FILLER_NAMES`), else
 * the next of a generic pool (`GENERIC_FILLER_NAMES`), in turn, so the same words do not open every turn.
 */

/** What a tool may declare it is doing: looking something up, checking something, doing what was asked, or looking with the camera. */
export const TOOL_FILLER_NAMES = ["lookingItUp", "checking", "onIt", "looking"] as const;
export type ToolFillerName = (typeof TOOL_FILLER_NAMES)[number];

/** The pool said for a tool that declares nothing. */
export const GENERIC_FILLER_NAMES = ["oneMoment", "letMeSee", "justASecond"] as const;

export const DEVICE_FILLER_NAMES = [...TOOL_FILLER_NAMES, ...GENERIC_FILLER_NAMES] as const;
export type DeviceFillerName = (typeof DEVICE_FILLER_NAMES)[number];
export type DeviceFillers = { readonly [Name in DeviceFillerName]: string };
/** Every language's fillers, as `device settings` sends them. */
export type DeviceFillersByLanguage = { readonly [Language in Locale]: DeviceFillers };

/** How long a tool runs, with nothing said yet in its turn, before a filler is said. */
export const FILLER_DELAY_MS = 700;

/** How long after its filler a turn that has still said nothing says `stillWorking`, once. */
export const STILL_WORKING_AFTER_MS = 8_000;
