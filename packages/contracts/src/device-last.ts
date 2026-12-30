import { z } from "zod";

import { LinkNameSchema } from "./link-manifest.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * The last value of each reading of a device that comes and goes (`reach.mode: "comes"`), as the store keeps it: such a
 * device is asked after while it is away, and so after a restart too. Of any other device nothing is kept, and of none who
 * was there.
 */

/** The reports that have a value to keep: of a quantity of a room, or of one of the maker's own readings. */
export const DEVICE_LAST_KINDS = ["env.reading", "device.reading"] as const;

export const DeviceLastValueSchema = z.strictObject({
  /** Which of its boards measured it; null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  kind: z.enum(DEVICE_LAST_KINDS),
  /** The quantity of an `env.reading`, the id of a `device.reading`. */
  name: z.string().min(1).max(64),
  /**
   * What a `device.reading` measured, and in what unit, by the manifest that was in force then: the next one may say something
   * else under the same id. Null of an `env.reading`, whose name says both.
   */
  quantity: z.string().min(1).max(64).nullable(),
  unit: z.string().min(1).max(64).nullable(),
  value: z.number(),
  /** When it was so. */
  at: z.iso.datetime(),
});
export type DeviceLastValue = Readonly<z.infer<typeof DeviceLastValueSchema>>;

interface DeviceLastRepositoryPortDefinition {
  /** Those of a device, by its boards and their names. They go with the device, and with the board. */
  list(device: string): readonly DeviceLastValue[];
  /**
   * Keeps these in place of all that was kept of the device. Passed over: all of them once its person had nothing kept or
   * the device is gone, and one from before its board was let in, which is another board's.
   */
  put(device: string, values: readonly DeviceLastValue[]): void;
}
export type DeviceLastRepositoryPort = AsyncRepository<DeviceLastRepositoryPortDefinition>;
