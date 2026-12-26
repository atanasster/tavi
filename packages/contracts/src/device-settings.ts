import { z } from "zod";

import { DeclaredNameSchema, u32 } from "./device-calls.js";
import { LinkNameSchema } from "./link-manifest.js";
import { NamedDeviceIdSchema } from "./named-device.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * A device's settings: values that somebody other than the device may choose, which it then holds. Its manifest declares
 * each one with its range. The server keeps what is wanted with a count that goes up, and the device answers with what is
 * in force: one that was away is told as it comes back, and one that was changed at the device is kept as it is there.
 */

/**
 * Who may change a setting, each stricter than the one before:
 * - `preference`: a chat that may `configure` the device, with nobody asked. Volume, brightness.
 * - `behaviour`: the same, but a person is asked each time, and a chat that read something from outside may not.
 * - `safety`: nobody but a person at the device. Speeds, forces, what it does when it loses its connection.
 * - `private`: the same. Whether it hears and sees.
 *
 * A device proposes the level. The server may raise it, and never lowers it.
 */
export const SETTING_LEVELS = ["preference", "behaviour", "safety", "private"] as const;
export type SettingLevel = (typeof SETTING_LEVELS)[number];
/** The stricter of two. */
export const stricterLevel = (one: SettingLevel, other: SettingLevel): SettingLevel =>
  SETTING_LEVELS.indexOf(one) >= SETTING_LEVELS.indexOf(other) ? one : other;
/** Whether anybody may change a setting of that level but at the device itself. */
export const isSetFromAfar = (level: SettingLevel): boolean => level === "preference" || level === "behaviour";

/** The most settings one call changes: all of them, or none. */
export const SETTINGS_AT_ONCE = 8;

export const SettingValueSchema = z.union([z.number(), z.boolean(), DeclaredNameSchema]);
export type SettingValue = z.infer<typeof SettingValueSchema>;

/**
 * The value wanted for a setting. A device takes it where nobody changed that setting at the device, or where `n` is
 * above the last it took; else what was chosen there holds.
 */
export const settingAsked = {
  id: DeclaredNameSchema,
  value: SettingValueSchema,
  /** Goes up each time that somebody chooses another value at the server. */
  n: u32,
} as const;

/** What a device made of the value it was asked for, or says of one it has. */
export const SETTING_STATUSES = [
  "applied",
  /** It is in force once the device has started again: `value` is what is in force until then. */
  "pending",
  /** It took the nearest that it allows. */
  "clamped",
  "refused",
  /** It was changed at the device. */
  "local",
] as const;
export type SettingStatus = (typeof SETTING_STATUSES)[number];
export const SETTING_REFUSALS = ["read_only", "out_of_range", "not_now", "level", "unknown"] as const;
export type SettingRefusal = (typeof SETTING_REFUSALS)[number];
/** The value in force: said of each setting as a device connects, of one that was changed there, and in answer to each value asked for. */
export const settingApplied = {
  id: DeclaredNameSchema,
  value: SettingValueSchema,
  status: z.enum(SETTING_STATUSES),
  /** With `refused`, why. */
  reason: z.enum(SETTING_REFUSALS).optional(),
  /** The last `n` it took of this setting, or refused. None: it took none yet. */
  n: u32.optional(),
} as const;
export const SettingAppliedSchema = z.strictObject(settingApplied);
export type SettingApplied = Readonly<z.infer<typeof SettingAppliedSchema>>;

/** What the server keeps of one setting: what is wanted of it, and what the device last said. */
export const DeviceSettingRecordSchema = z.strictObject({
  device: NamedDeviceIdSchema,
  /** Which of its boards has it; null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  id: DeclaredNameSchema,
  /** None while nobody chose one: the device keeps its own. */
  wanted: SettingValueSchema.optional(),
  n: u32,
  /** What was chosen at the server holds, though it is changed at the device. */
  pinned: z.boolean(),
  /** Stricter than its manifest says, as the household wants it. */
  level: z.enum(SETTING_LEVELS).optional(),
  said: SettingAppliedSchema.omit({ id: true }).extend({ at: z.string() }).optional(),
});
export type DeviceSettingRecord = Readonly<z.infer<typeof DeviceSettingRecordSchema>>;

/** A setting as a person is shown it. */
export const ShownDeviceSettingSchema = z.strictObject({
  board: LinkNameSchema.nullable(),
  id: DeclaredNameSchema,
  title: z.string().optional(),
  type: z.enum(["integer", "number", "boolean", "string"]),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
  values: z.array(DeclaredNameSchema).optional(),
  /** What the maker chose. None where the server made the setting of something else its manifest says. */
  default: SettingValueSchema.optional(),
  /** It changes only once the device has started again. */
  restarts: z.boolean(),
  level: z.enum(SETTING_LEVELS),
  /** The least strict that a person may say: what its manifest, or the server by its name, holds it to. */
  leastLevel: z.enum(SETTING_LEVELS),
  wanted: SettingValueSchema.optional(),
  pinned: z.boolean(),
  /** What the device last said: undefined until it did. */
  said: DeviceSettingRecordSchema.shape.said,
  /** The device has not said yet what it made of the value wanted now. */
  waits: z.boolean(),
  /** Firmware that waits to be approved makes something else of it: it cannot be changed until then. */
  held: z.boolean(),
});
export type ShownDeviceSetting = Readonly<z.infer<typeof ShownDeviceSettingSchema>>;

interface DeviceSettingRepositoryPortDefinition {
  /** Those of a device, by its boards and their ids. They go with the device, and with the board. */
  list(device: string): readonly DeviceSettingRecord[];
  /** Keeps it in place of what was kept of that setting. Refuses one of a device that is not there. */
  put(setting: DeviceSettingRecord, now: string): DeviceSettingRecord;
}
export type DeviceSettingRepositoryPort = AsyncRepository<DeviceSettingRepositoryPortDefinition>;
