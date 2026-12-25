import { z } from "zod";

import {
  MANIFEST_CALL_MAX_MS,
  MANIFEST_COUNTS,
  MANIFEST_MAX_BYTES,
  MANIFEST_STRING_MAX,
  ManifestDeviceSchema,
  ManifestPartIdSchema,
} from "./device-manifest.js";
import { LINK_MAX_LINE, LinkNameSchema } from "./link.js";
import { HALF_CHARACTER_MESSAGE, isWholeText, shownText } from "./shown-text.js";

/**
 * What a device and its server say to each other about a manifest: that it has one, the manifest itself, the name the
 * household gave the device, calls to its tools and what became of them, its readings and events; and what is said while
 * a device joins a household. `DEVICE_MESSAGES` lists every one, with its sender and what carries it.
 *
 * Each is written so that it fits a line of the link (`link.ts`); one whose content is longer goes in pieces. Over the
 * owner's own socket a sidecar sends the same fields as an action's payload and gets them as an event's.
 *
 * A shape whose name begins `Draft` is not in use yet and may change before it is.
 */

const u32 = z.number().int().min(0).max(4_294_967_295);
/** A manifest's digest: the SHA-256 of its bytes, in lower-case hex. */
export const ManifestDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** A call's id, a task's reference: the sender's own, unique while it is open. */
const ref = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
/** A name the manifest declared: a tool, a stage, a state, a setting, a question, an answer, a fault. */
const declared = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const scalar = z.union([z.number(), z.boolean(), declared]);

/** The capability that says a device has a manifest: its digest and its size, and nothing else, so that it fits the shortest line. */
export const ManifestCapabilitySchema = z.strictObject({
  type: z.literal("cap"),
  cap: z.literal("manifest"),
  digest: ManifestDigestSchema,
  bytes: z.number().int().min(2).max(MANIFEST_MAX_BYTES),
});
/** The server has not seen this digest: send the manifest. */
export const ManifestWantMessageSchema = z.strictObject({ type: z.literal("want"), digest: ManifestDigestSchema });
/** A piece of the manifest's bytes as text, cut between two characters, in order from `n` 0. Joined, they are the bytes the digest is of. */
export const ManifestPieceMessageSchema = z.strictObject({
  type: z.literal("manifest"),
  n: z.number().int().min(0).max(MANIFEST_MAX_BYTES),
  text: z.string().min(1).max(LINK_MAX_LINE).refine(isWholeText, HALF_CHARACTER_MESSAGE),
  last: z.boolean(),
});
/** What the household calls it, said at each connect and after a rename. A name or a place too long for the line is left out. */
export const NamedMessageSchema = z.strictObject({
  type: z.literal("named"),
  handle: ManifestPartIdSchema,
  name: shownText(40).optional(),
  area: shownText(40).optional(),
});

const fewKeys = [
  (data: Readonly<Record<string, unknown>>) => Object.keys(data).length <= MANIFEST_COUNTS.properties,
  `at most ${String(MANIFEST_COUNTS.properties)} keys`,
] as const;
/** A string a tool is called with: one of a list's, a catalog's id, or a person's or a model's words. */
const words = z.string().regex(new RegExp(`^[^\\u0000-\\u001f\\u007f-\\u009f]{0,${String(MANIFEST_STRING_MAX)}}$`, "u"));

/** Call one of its tools. `n` only goes up: a device drops a call whose `n` is not above the last it took. */
export const CallMessageSchema = z.strictObject({
  type: z.literal("call"),
  id: ref,
  n: u32,
  tool: declared,
  input: z
    .record(declared, z.union([z.number(), z.boolean(), words, z.array(LinkNameSchema).max(MANIFEST_COUNTS.ids)]))
    .refine(...fewKeys)
    .refine((input) => Object.values(input).every((value) => typeof value !== "string" || isWholeText(value)), HALF_CHARACTER_MESSAGE),
  /** How long it stays worth starting, from when it is received. */
  ttlMs: z.number().int().min(1).max(MANIFEST_CALL_MAX_MS),
  /** The last control epoch the server saw, for a device that others command too. */
  epoch: u32.optional(),
});
/** Stop a call under way. A task it started goes on. */
export const CancelMessageSchema = z.strictObject({ type: z.literal("cancel"), id: ref });
/** Why a device does not take a call. */
export const CALL_REFUSALS = [
  "busy",
  "refused",
  "invalid",
  "unknown",
  "limit",
  "not_ready",
  "wrong_mode",
  "not_in_control",
  "stale",
] as const;
/** Its first answer to a call, at once: taken, or with `refused` not, and then nothing more follows. */
export const AcceptMessageSchema = z.strictObject({ type: z.literal("accept"), id: ref, refused: z.enum(CALL_REFUSALS).optional() });
const progress = {
  /** One of the stages the tool declared. */
  stage: declared.optional(),
  index: u32.optional(),
  of: u32.optional(),
  leftS: u32.optional(),
};
export const ProgressMessageSchema = z.strictObject({
  type: z.literal("progress"),
  id: ref,
  ...progress,
  pct: z.number().int().min(0).max(100).optional(),
});
export const CALL_OUTCOMES = [
  "done",
  "started",
  "failed",
  "cancelled",
  "expired",
  "blocked",
  "limit",
  "stopped",
  "replaced",
  "interrupted",
] as const;
/** Why a call or a task ended as it did. */
export const CALL_REASONS = [
  "obstacle",
  "edge",
  "lifted",
  "stall",
  "fault",
  "deadman",
  "timeout",
  "unreachable",
  "battery",
  "safety",
  "person",
  "app",
  "schedule",
  "newer",
  "link",
] as const;
/** Flat values under names of the maker's: what a tool answers, what an event adds. A string is a token, never a sentence. */
const flat = z.record(declared, z.union([z.number(), z.boolean(), LinkNameSchema])).refine(...fewKeys);
/** The end of a call that was taken: exactly one. */
export const ResultMessageSchema = z.strictObject({
  type: z.literal("result"),
  id: ref,
  outcome: z.enum(CALL_OUTCOMES),
  /** The task a `started` began. */
  ref: ref.optional(),
  reason: z.enum(CALL_REASONS).optional(),
  output: flat.optional(),
  /** What it did, where that is not what was asked. */
  applied: flat.optional(),
  /** How it knows a `done` is so. */
  verified: z.enum(["measured", "judged", "none"]).optional(),
  /** It takes no further call until a person clears it at the device. */
  latched: z.boolean().optional(),
});
/** A declared reading's value, taken `ageMs` ago by the device's own clock. */
export const ReadingMessageSchema = z.strictObject({ type: z.literal("reading"), id: LinkNameSchema, value: z.number(), ageMs: u32 });
/** A declared event. */
export const EventMessageSchema = z.strictObject({ type: z.literal("event"), id: LinkNameSchema, ageMs: u32, data: flat.optional() });

/** The household has removed this device: it erases what the household gave it, and is new again. */
export const ReleasedMessageSchema = z.strictObject({ type: z.literal("released") });

/** A unit's own id: 128 bits made at random at its first start, in hex. It says which one thing this is, and nothing else. */
export const UnitIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
/** The key exchanges a join may run. The first is Espressif's provisioning session, its security 2, unchanged. */
export const JOIN_SUITES = ["esp-security2"] as const;
/** What a join may be carried by. */
export const JOIN_CHANNELS = ["console", "http", "access-point", "bluetooth"] as const;
export const JOIN_VERSION = 1;
/** Asked of a unit before anything is proved. */
export const JoinWhoSchema = z.strictObject({ type: z.literal("who") });
/** What a unit says of itself. Nothing in it is proved, so a person is shown it as the unit's own word. */
export const JoinUnitSchema = z.strictObject({
  type: z.literal("unit"),
  join: z.literal(JOIN_VERSION),
  unit: UnitIdSchema,
  device: ManifestDeviceSchema,
  manifest: z.strictObject({ digest: ManifestDigestSchema, bytes: z.number().int().min(2).max(MANIFEST_MAX_BYTES) }).optional(),
  /** `bench`: a person built it, and nobody signs for it. `sealed`: it takes its maker's images alone. */
  kind: z.enum(["bench", "sealed"]),
  /** Whether what it keeps can be read by whoever holds it. */
  store: z.enum(["open", "encrypted"]),
  channels: z.array(z.enum(JOIN_CHANNELS)).min(1).max(JOIN_CHANNELS.length),
  suites: z.array(z.enum(JOIN_SUITES)).min(1).max(JOIN_SUITES.length),
  /** What proves that a person holds it: its setup code, or, with no label and no screen, a press of its button. */
  proof: z.enum(["code", "button"]),
  /** `new` has no household; `joined` has, and takes no other until it is reset or released. */
  state: z.enum(["new", "joined"]),
  /** It has a network already. */
  network: z.boolean(),
});
/** What a household gives a unit, inside the session the setup code keyed. The token is good once, for ten minutes. */
export const JoinTicketSchema = z.strictObject({
  type: z.literal("ticket"),
  /** The id the household's server announces itself under on the local network. */
  server: z.string().regex(/^[0-9a-f]{16}$/),
  /** Where the server was when the ticket was made: a hint, tried when the id is not found. */
  hint: z
    .string()
    .max(80)
    .regex(/^[A-Za-z0-9.:[\]-]+$/)
    .optional(),
  /** The household's root certificate: DER in base64. */
  root: z
    .string()
    .max(2_048)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  /** The name it says in its `hello`. */
  client: LinkNameSchema,
  token: z.string().regex(/^[0-9a-f]{64}$/),
});
export const JOIN_REFUSALS = ["joined", "proof", "ticket", "store", "later"] as const;
/** The unit's answer to a ticket: kept, or why not. */
export const JoinKeptSchema = z.strictObject({ type: z.literal("kept"), refused: z.enum(JOIN_REFUSALS).optional() });

/** A draft. What a device that acts is doing: on every change, and at least every 30 seconds while it works. */
export const DraftConditionMessageSchema = z.strictObject({
  type: z.literal("condition"),
  mode: z.enum(["idle", "working", "paused", "waiting", "returning", "docked", "error"]),
  control: z.enum(["server", "local", "app", "schedule", "self"]).optional(),
  /** Raised whenever control changes hands. */
  epoch: u32.optional(),
  /** A stop only a person can clear, at the device. */
  halt: z.enum(["protective", "emergency", "fault"]).optional(),
  task: z
    .strictObject({
      ref,
      tool: declared,
      status: z.enum(["running", "paused", "waiting", "done", "failed", "cancelled", "stopped", "expired", "replaced", "interrupted"]),
      ...progress,
      targets: z
        .array(z.strictObject({ id: LinkNameSchema, status: z.enum(["pending", "working", "skipped", "done"]) }))
        .max(16)
        .optional(),
      /** Who started it: a chat's handle, or one of these words. */
      by: ManifestPartIdSchema.optional(),
      reason: z.enum(CALL_REASONS).optional(),
    })
    .optional(),
  faults: z
    .array(z.strictObject({ code: declared, level: z.enum(["info", "warn", "critical"]) }))
    .max(4)
    .optional(),
  area: LinkNameSchema.optional(),
  /** Its own declared states, by id. */
  states: z.record(declared, declared).optional(),
});
/** A draft. What a declared catalog holds now, a piece at a time. */
export const DraftCatalogMessageSchema = z.strictObject({
  type: z.literal("catalog"),
  id: declared,
  version: u32,
  n: u32,
  last: z.boolean(),
  entries: z.array(z.strictObject({ id: LinkNameSchema, title: shownText(40).optional(), version: u32.optional() })).max(64),
});
/** A draft. The value wanted for one setting; `n` goes up with each change. */
export const DraftSetMessageSchema = z.strictObject({ type: z.literal("set"), id: declared, value: scalar, n: u32 });
/** A draft. The value in force. */
export const DraftAppliedMessageSchema = z.strictObject({
  type: z.literal("applied"),
  id: declared,
  value: scalar,
  status: z.enum(["applied", "pending", "clamped", "refused", "local"]),
  reason: z.enum(["read_only", "out_of_range", "not_now", "level"]).optional(),
  n: u32.optional(),
});
/** A draft. One of its declared questions, asked now. The answer is a call of the tool `answer`. */
export const DraftQuestionMessageSchema = z.strictObject({
  type: z.literal("question"),
  ref,
  question: declared,
  task: ref.optional(),
});
/** A draft. The devices a person let this one reach, said at each connect and kept in memory alone. */
export const DraftPeersMessageSchema = z.strictObject({
  type: z.literal("peers"),
  peers: z.array(z.strictObject({ handle: ManifestPartIdSchema, kind: declared, takes: z.array(declared).max(16) })).max(8),
});

/** What carries a message: the link, both ways it runs; the owner's own socket, for a sidecar; a join's session, or what comes before it. */
export const DEVICE_MESSAGE_CARRIERS = ["link", "endpoint", "join"] as const;
export type DeviceMessageCarrier = (typeof DEVICE_MESSAGE_CARRIERS)[number];
export interface DeviceMessageEntry {
  /** Its `type`; a capability's is its `cap`. */
  readonly message: string;
  /** Its name among the exported schemas. */
  readonly schemaName: string;
  readonly schema: z.ZodType;
  readonly from: "device" | "server";
  readonly carriers: readonly DeviceMessageCarrier[];
  /** Its shape may still change. */
  readonly draft: boolean;
  /** What it is for, in a few words. */
  readonly use: string;
}

const both = ["link", "endpoint"] as const;
const entry = (
  message: string,
  schemaName: string,
  schema: z.ZodType,
  from: DeviceMessageEntry["from"],
  carriers: readonly DeviceMessageCarrier[],
  use: string,
): DeviceMessageEntry => ({ message, schemaName, schema, from, carriers, draft: schemaName.startsWith("Draft"), use });

export const DEVICE_MESSAGES: readonly DeviceMessageEntry[] = [
  entry("cap manifest", "ManifestCapability", ManifestCapabilitySchema, "device", both, "it has a manifest, and which"),
  entry("want", "ManifestWantMessage", ManifestWantMessageSchema, "server", both, "the server has not seen that manifest"),
  entry("manifest", "ManifestPieceMessage", ManifestPieceMessageSchema, "device", both, "the manifest, in pieces"),
  entry("named", "NamedMessage", NamedMessageSchema, "server", both, "its handle, name and place"),
  entry("reading", "ReadingMessage", ReadingMessageSchema, "device", both, "a declared number"),
  entry("event", "EventMessage", EventMessageSchema, "device", both, "a declared event"),
  entry("call", "CallMessage", CallMessageSchema, "server", both, "run one of its tools"),
  entry("cancel", "CancelMessage", CancelMessageSchema, "server", both, "stop a call"),
  entry("accept", "AcceptMessage", AcceptMessageSchema, "device", both, "a call is taken, or why not"),
  entry("progress", "ProgressMessage", ProgressMessageSchema, "device", both, "how far a call is"),
  entry("result", "ResultMessage", ResultMessageSchema, "device", both, "how a call ended"),
  entry("released", "ReleasedMessage", ReleasedMessageSchema, "server", ["link"], "the household removed it"),
  entry("who", "JoinWho", JoinWhoSchema, "server", ["join"], "ask a unit what it is"),
  entry("unit", "JoinUnit", JoinUnitSchema, "device", ["join"], "what a unit says of itself"),
  entry("ticket", "JoinTicket", JoinTicketSchema, "server", ["join"], "what the household gives it"),
  entry("kept", "JoinKept", JoinKeptSchema, "device", ["join"], "the ticket is kept, or why not"),
  entry("condition", "DraftConditionMessage", DraftConditionMessageSchema, "device", both, "what it is doing"),
  entry("catalog", "DraftCatalogMessage", DraftCatalogMessageSchema, "device", both, "what a list of its own holds"),
  entry("question", "DraftQuestionMessage", DraftQuestionMessageSchema, "device", both, "it asks a person"),
  entry("set", "DraftSetMessage", DraftSetMessageSchema, "server", both, "the value wanted for a setting"),
  entry("applied", "DraftAppliedMessage", DraftAppliedMessageSchema, "device", both, "the value in force"),
  entry("peers", "DraftPeersMessage", DraftPeersMessageSchema, "server", both, "the devices it may reach"),
];
