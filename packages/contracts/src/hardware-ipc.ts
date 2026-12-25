import { z } from "zod";

import { DEVICE_BUTTON_GESTURES, DEVICE_MANIFEST_STATES } from "./device-ipc.js";
import { ManifestDeviceSchema } from "./device-manifest.js";
import { BoardCableSchema, DeviceRecordSchema } from "./device-registry.js";
import { DeviceHealthSchema } from "./door-ipc.js";
import { AskedAgainSchema, HubPortSchema, IpAddressSchema } from "./hub-ipc.js";
import { LinkNameSchema, MANIFEST_MAX_BYTES, ManifestDigestSchema } from "./link-manifest.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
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
  /** One of them, with the manifests it sent as a person reviews them. */
  z.strictObject({ action: z.literal("show"), id: said }),
  /** With no `id`, one made of its name. */
  z.strictObject({ action: z.literal("add"), id: said.optional(), name: said.optional() }),
  z.strictObject({ action: z.literal("rename"), id: said, name: said }),
  /** Where it stands; null when nobody says. */
  z.strictObject({ action: z.literal("area"), id: said, area: said.nullable() }),
  /** What one of its buttons asks in its chat when a person presses it; null for nothing. */
  z.strictObject({
    action: z.literal("button"),
    id: said,
    button: said,
    say: z.string().max(1_024).nullable(),
    lang: z.enum(SUPPORTED_LOCALES).optional(),
    on: z.enum(DEVICE_BUTTON_GESTURES).optional(),
  }),
  /** Whether its own screen may approve what stays on this computer. */
  z.strictObject({ action: z.literal("approvals"), id: said, on: z.boolean() }),
  z.strictObject({ action: z.literal("remove"), id: said, password: AskedAgainSchema }),
  /** Takes one of its boards out, with what was approved of it. */
  z.strictObject({ action: z.literal("forget"), id: said, board: said, password: AskedAgainSchema }),
  /** A code for one board to join it with, at the door: in the place of `replaces`, when that is named. */
  z.strictObject({ action: z.literal("pair"), id: said, replaces: said.optional(), password: AskedAgainSchema }),
  /** Says that a board of its is plugged into this port of the owner's own computer: `board`, or one named here. */
  z.strictObject({ action: z.literal("plug"), id: said, board: said.optional(), cable: BoardCableSchema }),
  /** Hands over the manifest of a board that names one it cannot send: a person approves it as one that the board sent. */
  z.strictObject({ action: z.literal("describe"), id: said, board: said, text: z.string().max(MANIFEST_MAX_BYTES) }),
  /**
   * Puts a manifest that waits in force: the board's, or the device's own. `digest` is the one the person was shown, so
   * one that came since is not approved unseen; `marked` says they saw what in it reads like an instruction.
   */
  z.strictObject({
    action: z.literal("approve"),
    id: said,
    board: said.optional(),
    digest: ManifestDigestSchema,
    marked: z.literal(true).optional(),
    password: AskedAgainSchema,
  }),
]);
export type HardwarePayload = z.infer<typeof HardwarePayloadSchema>;

/** One of a device's manifests: what waits for a person, else what is in force. */
const manifest = {
  /** Null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  state: z.enum(DEVICE_MANIFEST_STATES),
  digest: ManifestDigestSchema,
  sentAt: z.string(),
  /** When one of this board's was approved last. */
  approvedAt: z.string().nullable(),
  /** What its maker says it is and has. Absent for one that this release cannot read. */
  declares: z
    .strictObject({
      device: ManifestDeviceSchema,
      capabilities: z.array(z.string()).readonly(),
      readings: z.array(z.string()).readonly(),
      events: z.array(z.string()).readonly(),
      tools: z.array(z.string()).readonly(),
      /** Its buttons that may say yes to a card, once it is approved and while the board is on this computer's cable. */
      confirms: z.array(z.string()).readonly(),
    })
    .optional(),
};
export const HardwareManifestSchema = z.strictObject(manifest);
export type HardwareManifest = z.infer<typeof HardwareManifestSchema>;
export const HardwareManifestReviewSchema = z.strictObject({
  ...manifest,
  /** Its maker's texts, cleaned, each with where it is; `marked`: it reads like an instruction, or hid characters. */
  texts: z.array(z.strictObject({ at: z.string(), text: z.string(), marked: z.boolean() })).readonly(),
  /** All of it, its texts cleaned. */
  manifest: z.record(z.string(), z.unknown()).optional(),
  /** What is another than in the one in force, field by field. */
  changes: z
    .strictObject({
      fields: z.array(z.strictObject({ field: z.string(), before: z.string().optional(), after: z.string().optional() })).readonly(),
      more: z.number().int().nonnegative(),
    })
    .optional(),
  /** The other devices it is approved for: one model's manifest is the same on every unit. */
  alsoOn: z.array(z.string()).readonly(),
});
export type HardwareManifestReview = z.infer<typeof HardwareManifestReviewSchema>;

/** What the device, or one of its boards, says now. */
export const HardwareReportSchema = z.strictObject({
  /** Null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  /** The room's readings it was let report, each with when it was taken. */
  readings: z.array(z.strictObject({ quantity: z.string(), value: z.number(), at: z.string() })).readonly(),
  /** How it is, of a board that is connected. */
  health: DeviceHealthSchema.extend({ at: z.string() }).optional(),
  /** The digest of the manifest it names, while nobody has given its text. */
  names: ManifestDigestSchema.optional(),
});
export type HardwareReport = z.infer<typeof HardwareReportSchema>;

export const ServedDeviceSchema = DeviceRecordSchema.extend({
  reports: z.array(HardwareReportSchema).readonly(),
  manifests: z.array(HardwareManifestSchema).readonly(),
  /** The folder its sidecar connects through, on the owner's computer. */
  folder: z.string(),
  /** Its endpoint is open. */
  answers: z.boolean(),
});
export type ServedDeviceInfo = z.infer<typeof ServedDeviceSchema>;

export const HardwareListSchema = z.strictObject({
  devices: z.array(ServedDeviceSchema).readonly(),
  /** Whether boards can dial in: `unheard` while the door is on with no `tavi door serve` running. Absent with no owner. */
  door: z.enum(["on", "off", "unheard"]).optional(),
});
export type HardwareList = z.infer<typeof HardwareListSchema>;
export const HardwareShownSchema = z.strictObject({
  device: ServedDeviceSchema,
  reviews: z.array(HardwareManifestReviewSchema).readonly(),
});
export type HardwareShown = z.infer<typeof HardwareShownSchema>;
/** What every action that changes a device answers: the device as it is now, or as it was when it was taken out. */
export const HardwareChangeSchema = z.strictObject({ device: ServedDeviceSchema });
export type HardwareChange = z.infer<typeof HardwareChangeSchema>;

export const HardwarePluggedSchema = HardwareChangeSchema.extend({
  /** Which of its boards that is. */
  board: LinkNameSchema,
  /** A `tavi door serve` is running, to open the port. */
  running: z.boolean(),
});
export type HardwarePlugged = z.infer<typeof HardwarePluggedSchema>;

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
