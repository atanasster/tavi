import { z } from "zod";

import { HubListenSchema, HubPortSchema, IpAddressSchema } from "./hub-ipc.js";
import { BoardCableSchema } from "./device-registry.js";
import { IdSchema } from "./ids.js";
import { MatchValueSchema } from "./join.js";
import { LINK_NOT_ASKED } from "./link.js";
import { LINK_HEALTH } from "./link-health.js";
import { LinkNameSchema, MANIFEST_MAX_BYTES, ManifestDigestSchema } from "./link-manifest.js";
import { NamedDeviceIdSchema } from "./named-device.js";
import { PairingCodeSchema } from "./pairing.js";
import { JoinTokenSchema, RootCertificateSchema, ServerIdSchema, ServerNameSchema, UnitFactsSchema, UnitIdSchema } from "./units.js";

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
  /** What new devices list this server as: another from now on, null for the one made of its id, or no more than what it is. The owner reads it, and says what is wrong with one. */
  z.strictObject({ action: z.literal("name"), name: z.string().max(256).nullable().optional() }),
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
    /** Its own id, of a board that has one. */
    unitId: UnitIdSchema.optional(),
  }),
  /** A unit calling itself `client` gave a ticket: it waits for a person, and proves itself from now on with the token of this digest. */
  z.strictObject({
    action: z.literal("join"),
    client: LinkNameSchema,
    board: z.string().min(1).max(32),
    unit: UnitFactsSchema,
    ticket: JoinTokenSchema,
    tokenSha256: TokenDigestSchema,
  }),
  /** Unit `unit` with no home asked at the door to be added: it dialled from `address`, and says that it answers there on `port`. */
  z.strictObject({
    action: z.literal("asks"),
    unit: UnitIdSchema,
    address: IpAddressSchema,
    port: HubPortSchema,
    commit: MatchValueSchema.optional(),
  }),
  /** The value that unit was bound to by its `commit`; and the certificate it was shown on that connection, DER in base64, which the number holds the two to. */
  z.strictObject({
    action: z.literal("reveal"),
    unit: UnitIdSchema,
    address: IpAddressSchema,
    port: HubPortSchema,
    nonce: MatchValueSchema,
    certificate: z.string().max(4_096),
  }),
  /** The manifest a unit that waits says it has, and its text once it was sent. */
  z.strictObject({
    action: z.literal("unit-manifest"),
    unitId: UnitIdSchema,
    digest: ManifestDigestSchema,
    text: z.string().max(MANIFEST_MAX_BYTES).optional(),
  }),
  /** Whose token has this digest. */
  z.strictObject({ action: z.literal("credential"), client: LinkNameSchema, tokenSha256: TokenDigestSchema }),
  /** The board on this port says who it is: the port is all it is known by. Answered as the two above, or `waits` while a person has not said what it is to be. */
  z.strictObject({
    action: z.literal("plugged"),
    port: BoardCableSchema.shape.port,
    client: LinkNameSchema,
    board: z.string().min(1).max(32),
  }),
  /** How a board that is connected is: said as it joins, and again while it stays. */
  z.strictObject({
    action: z.literal("health"),
    deviceId: NamedDeviceIdSchema,
    part: LinkNameSchema,
    health: DeviceHealthSchema.nullable(),
  }),
  /** The household's root, which a board is given at setup and trusts alone. */
  z.strictObject({ action: z.literal("root") }),
  /**
   * Makes the root that is to take its place, which every unit is told of as it connects. With `finish` it takes that place:
   * refused while a board has yet to say that it trusts it, but with `force`, after which that board is set up again.
   */
  z.strictObject({ action: z.literal("renew"), finish: z.literal(true).optional(), force: z.literal(true).optional() }),
  /** The board with this token said that it trusts the root of this digest too. */
  z.strictObject({ action: z.literal("trusts"), tokenSha256: TokenDigestSchema, root: ManifestDigestSchema }),
  /** How a check of controller `id` of a board ended, said by the terminal it was run at. */
  z.strictObject({
    action: z.literal("controller"),
    deviceId: NamedDeviceIdSchema,
    part: LinkNameSchema,
    id: LinkNameSchema,
    passed: z.boolean(),
  }),
  /** The unit with this token said that it is being reset. */
  z.strictObject({ action: z.literal("left"), tokenSha256: TokenDigestSchema }),
]);
export type DoorPayload = z.infer<typeof DoorPayloadSchema>;

/** `controller`: the time that its board's approved manifest says it stops within, for a check to hold it to. */
export const DoorControllerResultSchema = z.strictObject({ stopMs: z.number().int().nonnegative().optional() });
export type DoorControllerResult = Readonly<z.infer<typeof DoorControllerResultSchema>>;

/** What controller `id` of a board goes by at a terminal, and between the owner and the door. */
export const controllerName = (deviceId: string, board: string, id: string): string => `${deviceId}/${board}/${id}`;

export const DoorWatchResultSchema = z.strictObject({ subscriptionId: IdSchema });

/** A port the door reads a board on, and which board that is, `device/board`: none while a person has not said. */
export const DoorCableSchema = BoardCableSchema.extend({ board: z.string().max(80).optional() });
export type DoorCable = Readonly<z.infer<typeof DoorCableSchema>>;

/** What the door goes by. `revision` moves with every change; `reach` is there while it is on, and `cables` whether it is or not. */
export const DoorStateSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  reach: z
    .strictObject({
      port: HubPortSchema,
      addresses: z.array(IpAddressSchema).readonly(),
      /** The id units look this server up by, the name a new one lists it as, the digest of the root its certificate is under, and the root that is to take that one's place. */
      known: z
        .strictObject({
          server: ServerIdSchema,
          name: ServerNameSchema,
          root: ManifestDigestSchema,
          next: RootCertificateSchema.optional(),
        })
        .optional(),
    })
    .optional(),
  cables: z.array(DoorCableSchema).readonly(),
  /** The devices that have a board, connected or not. */
  devices: z.array(NamedDeviceIdSchema).readonly(),
  /** The motion controllers the owner may have, each `device/board/id`: a check of them passed. */
  controllers: z.array(z.string().max(100)).readonly(),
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
 * What `pair`, `credential`, `plugged` and `join` answer: the board's device, which part of it it is, the folder the device's
 * endpoint is in, and the part whose place a board just paired took; or the unit it is, while that waits for a person; or
 * that it was released, and is to be told so; or nothing when it is not known.
 */
export const DoorAdmissionSchema = z.strictObject({
  admitted: z
    .strictObject({ deviceId: NamedDeviceIdSchema, part: LinkNameSchema, folder: z.string().min(1), replaces: LinkNameSchema.optional() })
    .optional(),
  waits: z.strictObject({ unitId: UnitIdSchema }).optional(),
  released: z.literal(true).optional(),
});
export type DoorAdmission = Readonly<z.infer<typeof DoorAdmissionSchema>>;

export const DoorToldSchema = z.strictObject({});
/** What `asks` answers, as the unit is told it. */
export const DoorAskedSchema = z.strictObject({
  server: ServerIdSchema,
  name: ServerNameSchema,
  refused: z.enum(LINK_NOT_ASKED).optional(),
  nonce: MatchValueSchema.optional(),
});
export type DoorAsked = Readonly<z.infer<typeof DoorAskedSchema>>;
/** What `reveal` answers: false where it was held to another value, or asks no more. */
export const DoorRevealedSchema = z.strictObject({ numbered: z.boolean() });
export type DoorRevealed = z.infer<typeof DoorRevealedSchema>;
/** What `name` answers; `given`: a person chose it. */
export const DoorNameSchema = z.strictObject({ name: ServerNameSchema, given: z.boolean() });
export type DoorName = Readonly<z.infer<typeof DoorNameSchema>>;
/** What `unit-manifest` answers: `want` while nobody has given its text. */
export const DoorUnitManifestSchema = z.strictObject({ want: z.boolean() });
export const DoorRootSchema = z.strictObject({ root: z.string().max(4_096) });
export type DoorRoot = Readonly<z.infer<typeof DoorRootSchema>>;
/** What `renew` answers: the boards that trust the new root, and those that do not yet, each `device/board`, or the id of a unit that waits. */
export const DoorRenewalSchema = z.strictObject({
  finished: z.boolean(),
  trusting: z.array(z.string()).readonly(),
  missing: z.array(z.string()).readonly(),
  /** Whether a board can come and be told now: `unheard` while no `tavi door serve` answers. */
  state: z.enum(["on", "off", "unheard"]),
});
export type DoorRenewal = Readonly<z.infer<typeof DoorRenewalSchema>>;

/** An address and a port as a URL holds them. */
export const hostAndPort = (address: string, port: number): string => `${address.includes(":") ? `[${address}]` : address}:${String(port)}`;
/** Where a board dials the door at `address`. */
export const doorLink = (address: string, port: number): string => `wss://${hostAndPort(address, port)}/link`;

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
