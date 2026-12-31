import { z } from "zod";

import { NamedDeviceIdSchema } from "./named-device.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * Who may reach what in the household: whose chats are told of a device, and what of it they may read. Nothing is reached
 * before a person says so, and what is not is answered as what is not there.
 */

/**
 * What a permit allows, each for itself:
 * - `see`: that it is there, where it stands and what it can do. It comes with every other but `faults`.
 * - `read`: what it measures, and how it is, its faults too.
 * - `faults`: the faults it has now, and nothing more: the code, its list and the day it was read. It is the one that a person
 *   who is no admin may have, so it brings no other with it.
 * - `operate`: have it say or show something with nobody asked first. Without it a person is, each time.
 * - `look`: look through its camera with nobody asked first. No other gives it: a picture of a room says more than all it measures.
 * - `presence`: whether it senses somebody there, which is no reading of a room: it says who is home.
 * - `configure`: change its settings, such as its volume, with nobody asked about one that is only a preference.
 */
export const PERMITS = ["see", "read", "faults", "operate", "look", "presence", "configure"] as const;
export type Permit = (typeof PERMITS)[number];

export const PermitHolderSchema = z.discriminatedUnion("kind", [
  /** Each chat of a person's own. A chat that others read with them is not one. */
  z.strictObject({ kind: z.literal("person"), id: z.string().min(1).max(128) }),
  /** A device's own chat. */
  z.strictObject({ kind: z.literal("device"), id: NamedDeviceIdSchema }),
]);
export type PermitHolder = Readonly<z.infer<typeof PermitHolderSchema>>;

/** What one holder may do with one device; one with no `can` holds nothing. */
export const DevicePermitSchema = z.strictObject({
  holder: PermitHolderSchema,
  /** The device's id. */
  device: NamedDeviceIdSchema,
  can: z.array(z.enum(PERMITS)).max(PERMITS.length),
});
export type DevicePermit = Readonly<z.infer<typeof DevicePermitSchema>>;

/** What the admin who lets a device in may do with it from then on, until somebody says otherwise. */
export const PERMITS_AT_FIRST: readonly Permit[] = ["see", "read"];

/** What a person of the household who is no admin may be let do. */
export const PERMITS_FOR_MEMBERS: readonly Permit[] = ["faults"];

/** `can` in its order, each once, and `see` with any other but `faults`. */
export const permitsWhole = (can: readonly Permit[]): readonly Permit[] =>
  PERMITS.filter((one) => can.includes(one) || (one === "see" && can.some((other) => other !== "faults")));

/** Whether what one may do with a device has them told of its faults. */
export const hearsOfFaults = (can: readonly Permit[]): boolean => can.includes("read") || can.includes("faults");

export const samePermitHolder = (one: PermitHolder, other: PermitHolder): boolean => one.kind === other.kind && one.id === other.id;

interface PermitRepositoryPortDefinition {
  /** All of them, or those of one holder, in the order of the devices' ids. Those of a person or a device go with them. */
  list(holder?: PermitHolder): readonly DevicePermit[];
  /** What the holder may do with it from now on, in place of what it might; nothing for an empty `can`. Refuses a device that is not there, as either. */
  set(permit: DevicePermit, now: string): DevicePermit;
}
export type PermitRepositoryPort = AsyncRepository<PermitRepositoryPortDefinition>;
