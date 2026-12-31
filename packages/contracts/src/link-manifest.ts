import { z } from "zod";

import { HALF_CHARACTER_MESSAGE, isWholeText, shownText } from "./shown-text.js";

/**
 * How a client says it has a manifest and sends it, and how it is told what the household calls it: the part of the link
 * (`link.ts`) that the manifest and the owner's own socket share names and limits with.
 */

/** A client's name, what a device calls a part, a reading, a setting or a tool of its. */
export const LinkNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,32}$/);
/** The longest line a serial client may name, in bytes with its newline left out. */
export const LINK_MAX_LINE = 1_024;

/** The most a manifest is, in UTF-8 bytes. */
export const MANIFEST_MAX_BYTES = 8 * 1_024;
/** How many of each thing it lists. */
export const MANIFEST_COUNTS = {
  parts: 32,
  /** Named under one part's `has` or `is`. */
  elements: 32,
  values: 16,
  entries: 64,
  /** Of a whole device, however many of its parts have them. */
  readings: 32,
  events: 32,
  settings: 32,
  tools: 16,
  faults: 4,
  catalogs: 4,
  suggests: 8,
  properties: 8,
  ids: 16,
  stages: 8,
} as const;
/** The longest string a tool's input takes. */
export const MANIFEST_STRING_MAX = 128;
/** The longest a call may hold its caller. */
export const MANIFEST_CALL_MAX_MS = 600_000;
/** What a call may take when its command does not say. */
export const MANIFEST_CALL_DEFAULT_MS = 30_000;
/** A manifest's digest: the SHA-256 of its bytes, in lower-case hex. */
export const ManifestDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** A part's name in the manifest, in the form a handle has: `air`, `front-arm`. */
export const ManifestPartIdSchema = z
  .string()
  .max(24)
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);

/** Which manifest a device has: its digest and its size, and nothing else, so that it fits the shortest line. */
export const manifestClaim = { digest: ManifestDigestSchema, bytes: z.number().int().min(2).max(MANIFEST_MAX_BYTES) } as const;
/** Which manifest it has: said after its `hello`, on every connection. */
export const HasMessageSchema = z.strictObject({ type: z.literal("has"), ...manifestClaim });
export type ManifestClaim = Pick<z.infer<typeof HasMessageSchema>, "digest" | "bytes">;
/** The server has not seen this digest: send the manifest. */
export const ManifestWantMessageSchema = z.strictObject({ type: z.literal("want"), digest: ManifestDigestSchema });
/** A piece of the manifest's bytes as text, cut between two characters, in order from `n` 0. Joined, they are the bytes the digest is of. */
export const ManifestPieceMessageSchema = z.strictObject({
  type: z.literal("manifest"),
  n: z.number().int().min(0).max(MANIFEST_MAX_BYTES),
  text: z.string().min(1).max(LINK_MAX_LINE).refine(isWholeText, HALF_CHARACTER_MESSAGE),
  last: z.boolean(),
});
/** A declared reading's value, taken `ageMs` ago by the device's own clock. */
export const ReadingMessageSchema = z.strictObject({
  type: z.literal("reading"),
  id: LinkNameSchema,
  value: z.number(),
  ageMs: z.number().int().min(0).max(4_294_967_295),
});
/** What the household calls it, said at each connect and after a rename. A name or a place too long for the line is left out. */
export const NamedMessageSchema = z.strictObject({
  type: z.literal("named"),
  handle: ManifestPartIdSchema,
  name: shownText(40).optional(),
  area: shownText(40).optional(),
});
/** The most devices that one is told it may reach. */
export const DEVICE_PEERS_MAX = 8;
/** What a device mainly is, for whoever is told of it or looks for one: the first of these that it is. */
export const DEVICE_KINDS = ["mover", "speaker", "screen", "camera", "sensor"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
/** What a peer takes: something any device may have done, or a tool of its own. */
const takes = z.array(LinkNameSchema).max(16);
/**
 * One of the devices that a person let this one reach, in the place of the last list from `n` 0 on: a device keeps the
 * list in memory alone, for this connection. With no `handle` there are none any more. What does not fit the line is
 * left out of `takes`.
 */
export const PeersMessageSchema = z.strictObject({
  type: z.literal("peers"),
  n: z
    .number()
    .int()
    .min(0)
    .max(DEVICE_PEERS_MAX - 1),
  last: z.boolean(),
  handle: ManifestPartIdSchema.optional(),
  kind: LinkNameSchema.optional(),
  takes: takes.optional(),
});
/** The same over the owner's own socket, whole. */
export const DevicePeerSchema = z.object({ handle: ManifestPartIdSchema, kind: LinkNameSchema.optional(), takes });
export type DevicePeer = z.infer<typeof DevicePeerSchema>;
/** The household has removed this device: it erases what the household gave it, and is new again. */
export const ReleasedMessageSchema = z.strictObject({ type: z.literal("released") });
