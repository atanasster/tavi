import { z } from "zod";

import { utf8Bytes } from "./content-label.js";
import { BoardCableSchema, type BoardCable } from "./device-registry.js";
import { LinkNameSchema, ManifestDigestSchema } from "./link-manifest.js";
import { HALF_CHARACTER_MESSAGE, isWholeText } from "./shown-text.js";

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
/** The longest name a server is shown by on a device, in UTF-8 bytes. */
export const SERVER_NAME_MAX_BYTES = 32;
/** What has no place in that name, since it cannot be seen or turns the words around it: written out, so that a board can hold the same list. */
const UNSEEN =
  "\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff\\ufff9-\\ufffb\\udb40\\udc00-\\udb40\\udc7f";
/**
 * The name a person picks a server by, on a device that looks for one: one line, with no space at either end. Everybody on
 * the network can read it, and anybody there can say any name, so it proves nothing.
 */
export const ServerNameSchema = z
  .string()
  .regex(new RegExp(`^[^ ${UNSEEN}](?:[^${UNSEEN}]*[^ ${UNSEEN}])?$`, "u"))
  .refine((name) => utf8Bytes(name) <= SERVER_NAME_MAX_BYTES, `at most ${String(SERVER_NAME_MAX_BYTES)} bytes`)
  .refine(isWholeText, HALF_CHARACTER_MESSAGE);
/** What a server is called that says no name: the first four signs of its id, which also tell two of one name apart. */
export const serverNameOf = (server: string): string => `Tavi ${server.slice(0, 4).toUpperCase()}`;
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
