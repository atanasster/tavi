import { z } from "zod";

import { BoardCableSchema, type BoardCable } from "./device-registry.js";
import { LinkNameSchema, ManifestDigestSchema } from "./link-manifest.js";

/**
 * A unit: one made board, with an id of its own that a reset leaves alone, and how it comes into a household. Whoever
 * joins it hands it a ticket the server made; with that it dials the door, is given its token, and waits there until a
 * person says what it is to be.
 */

/** A unit's own id: 128 bits made at random at its first start, in hex. It says which one thing this is, and nothing else. */
export const UnitIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
/** `bench`: a person built it, and nobody signs for it. `sealed`: it takes its maker's images alone. */
export const UNIT_KINDS = ["bench", "sealed"] as const;
/** Whether what it keeps can be read by whoever holds it: `open`, it can. */
export const UNIT_STORES = ["open", "encrypted"] as const;

/** What a unit says of itself on the link. */
export const UnitFactsSchema = z.strictObject({
  id: UnitIdSchema,
  kind: z.enum(UNIT_KINDS),
  store: z.enum(UNIT_STORES),
});
export type UnitFacts = Readonly<z.infer<typeof UnitFactsSchema>>;

/** The id a household's server announces itself under on the local network: made at random once, it says nothing of the household. */
export const ServerIdSchema = z.string().regex(/^[0-9a-f]{16}$/);
/** What lets one unit in, once: 32 random bytes in hex. */
export const JoinTokenSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** A household's root certificate: DER in base64. */
export const RootCertificateSchema = z
  .string()
  .max(2_048)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/);
/** How long a ticket is good for. */
export const JOIN_TICKET_MS = 10 * 60 * 1_000;

/** How much of a unit's id a person is shown. */
export const UNIT_SHOWN = 8;

/** The most units that wait at once: each holds a connection, and is one more for a person to look at. */
export const UNITS_WAITING_MAX = 8;

/**
 * A unit that came with a ticket, or a board on a cable of the server's own computer, until a person says what it is to be.
 * A board on a cable has no id of its own: the server makes it one, for as long as it waits.
 */
export const WaitingUnitSchema = UnitFactsSchema.extend({
  /** What it calls itself, and the kind of board it says it is. */
  client: LinkNameSchema,
  board: z.string(),
  /** The port it is plugged into, which is all it is known by; null for one that dials in. */
  cable: BoardCableSchema.nullable(),
  cameAt: z.string(),
  /** When it was last connected. */
  seenAt: z.string(),
  /** The manifest it says it has; `held` once its text is here. */
  manifest: z.strictObject({ digest: ManifestDigestSchema, at: z.string(), held: z.boolean() }).nullable(),
});
export type WaitingUnit = Readonly<z.infer<typeof WaitingUnitSchema>>;

/** A unit let in with a ticket, and the digest of the token it proves itself with from now on: nobody's, of a board on a cable. */
export interface NewWaitingUnit extends Pick<WaitingUnit, "client" | "board"> {
  readonly unit: UnitFacts;
  readonly tokenSha256: string;
  readonly cable?: BoardCable | undefined;
  readonly now: string;
}
