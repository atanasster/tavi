import { z } from "zod";

import { DeviceRecordSchema } from "./device-registry.js";
import { HubPortSchema, IpAddressSchema } from "./hub-ipc.js";
import { PairingCodeSchema } from "./pairing.js";

/**
 * The `hardware` command: the devices the owner serves, added, named and taken out while it runs. What a device itself
 * says is another command (`device`), on an endpoint of its own.
 *
 * An id and a name are read by the owner, which says what is wrong with one: here each is only bounded.
 */
const said = z.string().max(256);

export const HardwarePayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("add"), id: said, name: said.optional() }),
  z.strictObject({ action: z.literal("rename"), id: said, name: said }),
  /** Whether its own screen may approve what stays on this computer. */
  z.strictObject({ action: z.literal("approvals"), id: said, on: z.boolean() }),
  z.strictObject({ action: z.literal("remove"), id: said }),
  /** A code for one board to join it with, at the door. */
  z.strictObject({ action: z.literal("pair"), id: said }),
]);
export type HardwarePayload = z.infer<typeof HardwarePayloadSchema>;

export const ServedDeviceSchema = DeviceRecordSchema.extend({
  /** The folder its sidecar connects through, on the owner's computer. */
  folder: z.string(),
  /** Its endpoint is open. */
  answers: z.boolean(),
});
export type ServedDeviceInfo = z.infer<typeof ServedDeviceSchema>;

export const HardwareListSchema = z.strictObject({ devices: z.array(ServedDeviceSchema).readonly() });
export type HardwareList = z.infer<typeof HardwareListSchema>;
/** What `add`, `rename`, `approvals` and `remove` answer: the device as it is now, or as it was when it was taken out. */
export const HardwareChangeSchema = z.strictObject({ device: ServedDeviceSchema });
export type HardwareChange = z.infer<typeof HardwareChangeSchema>;

export const HardwarePairingSchema = z.strictObject({
  device: ServedDeviceSchema,
  code: PairingCodeSchema,
  expiresAt: z.iso.datetime(),
  /** Where the board dials. */
  port: HubPortSchema,
  addresses: z.array(IpAddressSchema).readonly(),
  /** A `tavi door serve` is running, to answer there. */
  running: z.boolean(),
});
export type HardwarePairing = z.infer<typeof HardwarePairingSchema>;
