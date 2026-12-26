import { z } from "zod";

import { SUPPORTED_LOCALES } from "./i18n.js";
import { LinkNameSchema, MANIFEST_COUNTS } from "./link-manifest.js";
import { shownText } from "./shown-text.js";

/**
 * What a server asks a device to do, for a chat that need not be the device's own, and what became of it: the fields that
 * the link (`device-messages.ts`) and the owner's own socket (`events.ts`, `device-ipc.ts`) share.
 */

/** A number from 0 that fits 32 bits. */
export const u32 = z.number().int().min(0).max(4_294_967_295);
/** A call's id, a task's reference: the sender's own, unique while it is open. */
export const CallRefSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
/** A name the manifest declared: a tool, a stage, a state, a setting, a question, an answer, a fault. */
export const DeclaredNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export const fewKeys = [
  (data: Readonly<Record<string, unknown>>) => Object.keys(data).length <= MANIFEST_COUNTS.properties,
  `at most ${String(MANIFEST_COUNTS.properties)} keys`,
] as const;

/** Why a device does not take a call. */
export const CALL_REFUSALS = [
  "busy",
  "refused",
  "invalid",
  "unknown",
  "limit",
  "not_ready",
  "wrong_mode",
  "not_in_control",
  "stale",
] as const;
export type CallRefusal = (typeof CALL_REFUSALS)[number];
/** Its first answer to a call, at once: taken, or with `refused` not, and then nothing more follows. */
export const callAccept = { id: CallRefSchema, refused: z.enum(CALL_REFUSALS).optional() } as const;

export const CALL_OUTCOMES = [
  "done",
  "started",
  "failed",
  "cancelled",
  "expired",
  "blocked",
  "limit",
  "stopped",
  "replaced",
  "interrupted",
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
/** Why a call or a task ended as it did. */
export const CALL_REASONS = [
  "obstacle",
  "edge",
  "lifted",
  "stall",
  "fault",
  "deadman",
  "timeout",
  "unreachable",
  "battery",
  "safety",
  "person",
  "app",
  "schedule",
  "newer",
  "link",
] as const;
export type CallReason = (typeof CALL_REASONS)[number];
/** Flat values under names of the maker's: what a tool answers, what an event adds. A string is a token, never a sentence. */
export const flatValues = z.record(DeclaredNameSchema, z.union([z.number(), z.boolean(), LinkNameSchema])).refine(...fewKeys);
/** The end of a call that was taken: exactly one. */
export const callResult = {
  id: CallRefSchema,
  outcome: z.enum(CALL_OUTCOMES),
  /** The task a `started` began. */
  ref: CallRefSchema.optional(),
  reason: z.enum(CALL_REASONS).optional(),
  output: flatValues.optional(),
  /** What it did, where that is not what was asked. */
  applied: flatValues.optional(),
  /** How it knows a `done` is so. */
  verified: z.enum(["measured", "judged", "none"]).optional(),
  /** It takes no further call until a person clears it at the device. */
  latched: z.boolean().optional(),
} as const;

/** The most a chat gives a device to say at once, in characters. */
export const DEVICE_SAY_MAX = 500;
/** The most of it once it is written as it is said, a figure in words: what a voice takes at once. */
export const DEVICE_SPOKEN_MAX = 2_000;
/** The most words a device's small screen is given to show at once, in characters: what the short form of a reply holds. */
export const DEVICE_SHOW_MAX = 40;
/** How long after it is asked a device may still begin to say or show something: nobody waits to hear it later than that. */
export const DEVICE_SAY_TTL_MS = 30_000;
/** Say it aloud, once nobody talks there, and answer with how it ended. */
export const deviceSay = {
  id: CallRefSchema,
  text: z.string().min(1).max(DEVICE_SPOKEN_MAX),
  lang: z.enum(SUPPORTED_LOCALES),
  ttlMs: z.number().int().min(1).max(DEVICE_SAY_TTL_MS),
} as const;
/** Show it on every screen that has room for it, and answer once it was sent there. */
export const deviceShow = { id: CallRefSchema, text: shownText(DEVICE_SHOW_MAX) } as const;
