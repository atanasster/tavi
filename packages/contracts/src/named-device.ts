import { z } from "zod";

import type { TaskRecord } from "./ports/tasks.js";

/**
 * A named device: one of several an ordinary owner serves, each through a
 * device folder of its own and each in a chat of its own (`tavi device add`).
 */

/** A named device's id: a folder's name on every system, and what a device calls itself on the network. */
export const NamedDeviceIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,30}[A-Za-z0-9_-])?$/, "a device's id is 1 to 32 letters, digits, dots, hyphens or underscores");

export const NAMED_DEVICE_NAME_MAX = 40;

/** What people call the device, in any script: its chat's title. No control or text-direction characters. */
export const NamedDeviceNameSchema = z
  .string()
  .trim()
  .min(1, "a device's name cannot be empty")
  .refine((name) => [...name].length <= NAMED_DEVICE_NAME_MAX, `a device's name is at most ${String(NAMED_DEVICE_NAME_MAX)} characters`)
  .refine((name) => !/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/u.test(name), "a device's name cannot hold control characters");

/**
 * The operation key of what a device was told, one per utterance whatever the retries. A named device's carries its
 * id: two devices may number their utterances alike, and neither's may answer for the other's.
 */
export const deviceOperationKey = (utteranceId: string, deviceId?: string): string =>
  deviceId === undefined ? `device:${utteranceId}` : `device:${deviceId}:${utteranceId}`;

/** An utterance's id holds no colon, so only a named device's key has a third part. */
const NAMED_DEVICE_KEY = /^device:[^:]+:[^:]+$/;

/**
 * Whether a chat is a named device's own: an ordinary chat that something said to such a device began. Read from the
 * chat's own row, so it holds from the chat's first model call, over a restart, and once the device is removed.
 */
export function isDeviceChat(chat: Pick<TaskRecord, "chatKind" | "creationOperationKey">): boolean {
  return chat.chatKind === undefined && NAMED_DEVICE_KEY.test(chat.creationOperationKey ?? "");
}

/** Tools of the hardware attached to the owner itself: its camera, its motors, its screens and its sensors. */
const OWNERS_HARDWARE = ["camera.", "motion.", "display.", "sensors."] as const;

/** The voice tools a named device's chat is offered: never one that acts on, or looks through, another body than its own. */
export function namedDeviceVoiceCore(core: readonly string[]): readonly string[] {
  return core.filter((id) => !OWNERS_HARDWARE.some((family) => id.startsWith(family)));
}
