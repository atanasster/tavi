import { z } from "zod";

import { HubListenSchema, HubPortSchema, IpAddressSchema } from "./hub-ipc.js";
import { BoardCableSchema } from "./device-registry.js";
import { IdSchema } from "./ids.js";
import { LINK_HEALTH } from "./link-health.js";
import { LinkNameSchema } from "./link-manifest.js";
import { NamedDeviceIdSchema } from "./named-device.js";
import { PairingCodeSchema } from "./pairing.js";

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

/** The SHA-256 of a board's token, in hex: all the owner ever sees of it. */
const TokenDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** How a board is, as it last said. */
export const DeviceHealthSchema = z.strictObject(LINK_HEALTH);
export type DeviceHealth = Readonly<z.infer<typeof DeviceHealthSchema>>;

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
  /** A board calling itself `client` gave `code`: let in, it proves itself from now on with the token of this digest. */
  z.strictObject({
    action: z.literal("pair"),
    client: LinkNameSchema,
    code: PairingCodeSchema,
    tokenSha256: TokenDigestSchema,
  }),
  /** Whose token has this digest. */
  z.strictObject({ action: z.literal("credential"), client: LinkNameSchema, tokenSha256: TokenDigestSchema }),
  /** The board on the cable of part `part` says who it is: a port is all it is known by. Answered as the two above. */
  z.strictObject({ action: z.literal("plugged"), deviceId: NamedDeviceIdSchema, part: LinkNameSchema }),
  /** How a board that is connected is: said as it joins, and again while it stays. */
  z.strictObject({
    action: z.literal("health"),
    deviceId: NamedDeviceIdSchema,
    part: LinkNameSchema,
    health: DeviceHealthSchema.nullable(),
  }),
  /** The household's root, which a board is given at setup and trusts alone. */
  z.strictObject({ action: z.literal("root") }),
]);
export type DoorPayload = z.infer<typeof DoorPayloadSchema>;

export const DoorWatchResultSchema = z.strictObject({ subscriptionId: IdSchema });

/** A port the door reads a board on, and which board that is. */
export const DoorCableSchema = BoardCableSchema.extend({ deviceId: NamedDeviceIdSchema, part: LinkNameSchema });
export type DoorCable = Readonly<z.infer<typeof DoorCableSchema>>;

/** What the door goes by. `revision` moves with every change; `reach` is there while it is on, and `cables` whether it is or not. */
export const DoorStateSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  reach: z.strictObject({ port: HubPortSchema, addresses: z.array(IpAddressSchema).readonly() }).optional(),
  cables: z.array(DoorCableSchema).readonly(),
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

/**
 * What `pair`, `credential` and `plugged` answer: the board's device, which part of it it is, the folder the device's endpoint is in,
 * and the part whose place a board just paired took; or nothing when it is not known.
 */
export const DoorAdmissionSchema = z.strictObject({
  admitted: z
    .strictObject({ deviceId: NamedDeviceIdSchema, part: LinkNameSchema, folder: z.string().min(1), replaces: LinkNameSchema.optional() })
    .optional(),
});
export type DoorAdmission = Readonly<z.infer<typeof DoorAdmissionSchema>>;

export const DoorToldSchema = z.strictObject({});
export const DoorRootSchema = z.strictObject({ root: z.string().max(4_096) });
export type DoorRoot = Readonly<z.infer<typeof DoorRootSchema>>;

/** Where a board dials the door at `address`. */
export const doorLink = (address: string, port: number): string =>
  `wss://${address.includes(":") ? `[${address}]` : address}:${String(port)}/link`;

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
