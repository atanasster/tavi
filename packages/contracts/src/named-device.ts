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

/** The id of the named device whose own chat this is (`isDeviceChat`), if it is one. */
export function deviceOfChat(chat: Pick<TaskRecord, "chatKind" | "creationOperationKey">): string | undefined {
  return isDeviceChat(chat) ? chat.creationOperationKey?.split(":")[1] : undefined;
}

/** Reads what a device served by name last measured, in any chat that may. */
export const DEVICES_READ_TOOL_ID = "devices.read";
/** Has a device served by name do something, in any chat: asked about until the person lets it. */
export const DEVICES_CALL_TOOL_ID = "devices.call";
/** Changes what a device served by name is set to, in any chat: the same. */
export const DEVICES_SET_TOOL_ID = "devices.set";

/** Tools of the hardware attached to the owner itself: its camera, its motors, its screens and its sensors. */
const OWNERS_HARDWARE = ["camera.", "motion.", "display.", "sensors."] as const;

/**
 * The tools of those that mean a named device's own body in its own chat: each is offered there only while the device
 * has the part it needs (`ToolOfferContext.deviceId`), and never reaches the owner's from there.
 */
export const OWN_BODY_TOOLS: ReadonlySet<string> = new Set(["camera.look", "display.show", "display.ask"]);

/** Whether a tool acts on, or looks through, the owner's own hardware: a named device's chat never uses another body than its own. */
export function isOwnersHardwareTool(id: string): boolean {
  return OWNERS_HARDWARE.some((family) => id.startsWith(family));
}
