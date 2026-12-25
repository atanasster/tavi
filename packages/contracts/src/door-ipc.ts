import { z } from "zod";

import { HubListenSchema, HubPortSchema, IpAddressSchema } from "./hub-ipc.js";
import { IdSchema } from "./ids.js";

/**
 * The door: where the home's own boards and sensors reach Tavi, over the link (`link.ts`).
 *
 * It is a process of its own (`tavi door serve`) beside the owner, which opens no network socket. The `door` command turns
 * it on and off from the host's terminal, and is how the two talk: the owner decides, the door opens and says where it
 * listens. Both are one program at one version, so none of this is part of what a device speaks.
 */

/** The port boards dial, unless another is chosen. */
export const DEFAULT_DOOR_PORT = 9_443;
/** The one name in the door's certificate, whatever its address: a board checks it and the household's root, never an address. */
export const DOOR_TLS_NAME = "tavi-door";

export const DoorPayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("on"), listen: HubListenSchema.optional(), port: HubPortSchema.optional() }),
  z.strictObject({ action: z.literal("off") }),
  /** The door process: a subscription of `door-changed` frames, until its connection ends. */
  z.strictObject({ action: z.literal("watch") }),
  z.strictObject({ action: z.literal("state") }),
  /** The addresses it listens at now, at the state it last read. */
  z.strictObject({
    action: z.literal("serving"),
    revision: z.number().int().nonnegative(),
    addresses: z.array(IpAddressSchema).max(64).readonly(),
  }),
  /** A certificate for the key it made: `publicKey` is its P-256 key, DER (`spki`) in base64. */
  z.strictObject({ action: z.literal("certificate"), publicKey: z.base64().max(256) }),
]);
export type DoorPayload = z.infer<typeof DoorPayloadSchema>;

export const DoorWatchResultSchema = z.strictObject({ subscriptionId: IdSchema });

/** What the door goes by. `revision` moves with every change; `reach` is there while it is on. */
export const DoorStateSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  reach: z.strictObject({ port: HubPortSchema, addresses: z.array(IpAddressSchema).readonly() }).optional(),
});
export type DoorState = Readonly<z.infer<typeof DoorStateSchema>>;

/** The door's own certificate and the household's root over it, each PEM. */
export const DoorCertificateSchema = z.strictObject({
  certificate: z.string().max(4_096),
  root: z.string().max(4_096),
  /** When it runs out: the door asks for another well before. */
  expiresAt: z.iso.datetime(),
});
export type DoorCertificate = Readonly<z.infer<typeof DoorCertificateSchema>>;

/** What `status`, `on` and `off` answer. */
export const DoorStatusSchema = z.strictObject({
  on: z.boolean(),
  port: HubPortSchema,
  listen: HubListenSchema,
  /** This computer's addresses it is to listen at; none while it is off. */
  addresses: z.array(IpAddressSchema).readonly(),
  /** Those of them a running `tavi door serve` listens at now. */
  open: z.array(IpAddressSchema).readonly(),
  /** A `tavi door serve` is running. */
  running: z.boolean(),
});
export type DoorStatus = Readonly<z.infer<typeof DoorStatusSchema>>;
