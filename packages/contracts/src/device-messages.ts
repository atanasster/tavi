import { z } from "zod";

import {
  CALL_REASONS,
  callAccept,
  callAsked,
  callProgress,
  CallRefSchema as ref,
  callResult,
  callStage as progress,
  catalogPiece,
  DeclaredNameSchema as declared,
  flatValues as flat,
  u32,
} from "./device-calls.js";
import { faultPiece } from "./device-faults.js";
import { ManifestDeviceSchema } from "./device-manifest.js";
import { settingApplied, settingAsked } from "./device-settings.js";
import { SetupCodeSchema } from "./join.js";
import {
  LinkNameSchema,
  ManifestCapabilitySchema,
  ManifestPartIdSchema,
  ManifestPieceMessageSchema,
  ManifestWantMessageSchema,
  NamedMessageSchema,
  PeersMessageSchema,
  ReadingMessageSchema,
  ReleasedMessageSchema,
  manifestClaim,
} from "./link-manifest.js";
import { JoinTokenSchema, RootCertificateSchema, ServerIdSchema, UNIT_KINDS, UNIT_STORES, UnitIdSchema } from "./units.js";

/**
 * What a device and its server say to each other about a manifest: that it has one, the manifest itself, the name the
 * household gave the device, calls to its tools and what became of them, its readings and events; and what is said while
 * a device joins a household. `DEVICE_MESSAGES` lists every one, with its sender and what carries it.
 *
 * Each is written so that it fits a line of the link (`link.ts`); one whose content is longer goes in pieces. Over the
 * owner's own socket a sidecar sends the same fields as an action's payload and gets them as an event's, but for the
 * manifest, the name and the peers, which have a form of their own there (`device settings`, `device manifest`,
 * `device.named`, `device.peers`).
 *
 * A shape whose name begins `Draft` is not in use yet and may change before it is.
 */

/** Call one of its tools. */
export const CallMessageSchema = z.strictObject({
  type: z.literal("call"),
  ...callAsked,
  /** The last control epoch the server saw, for a device that others command too. */
  epoch: u32.optional(),
});
/** Stop a call under way. A task it started goes on. */
export const CancelMessageSchema = z.strictObject({ type: z.literal("cancel"), id: ref });
/** Its first answer to a call, at once: taken, or with `refused` not, and then nothing more follows. */
export const AcceptMessageSchema = z.strictObject({ type: z.literal("accept"), ...callAccept });
export const ProgressMessageSchema = z.strictObject({ type: z.literal("progress"), ...callProgress });
/** The end of a call that was taken: exactly one. */
export const ResultMessageSchema = z.strictObject({ type: z.literal("result"), ...callResult });
/** A declared event. */
export const EventMessageSchema = z.strictObject({ type: z.literal("event"), id: LinkNameSchema, ageMs: u32, data: flat.optional() });

/** What one of its catalogs holds now. */
export const CatalogMessageSchema = z.strictObject({ type: z.literal("catalog"), ...catalogPiece });

/** The codes in one of its lists of faults, as it read them last: each list as the device connects, and once it reads it again. */
export const FaultsMessageSchema = z.strictObject({ type: z.literal("faults"), ...faultPiece });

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
  manifest: z.strictObject(manifestClaim).optional(),
  kind: z.enum(UNIT_KINDS),
  store: z.enum(UNIT_STORES),
  channels: z.array(z.enum(JOIN_CHANNELS)).min(1).max(JOIN_CHANNELS.length),
  suites: z.array(z.enum(JOIN_SUITES)).min(1).max(JOIN_SUITES.length),
  /** What proves that a person holds it: its setup code, or, with no label and no screen, a press of its button. */
  proof: z.enum(["code", "button"]),
  /** `new` has no household; `joined` has, and takes no other until it is reset or released. */
  state: z.enum(["new", "joined"]),
  /** It has a network already. */
  network: z.boolean(),
});
export type JoinUnit = Readonly<z.infer<typeof JoinUnitSchema>>;
/** What a household gives a unit, inside the session the setup code keyed. The token is good once, for ten minutes. */
export const JoinTicketSchema = z.strictObject({
  type: z.literal("ticket"),
  server: ServerIdSchema,
  /** Where the server was when the ticket was made: a hint, tried when the id is not found. */
  hint: z
    .string()
    .max(80)
    .regex(/^[A-Za-z0-9.:[\]-]+$/)
    .optional(),
  /** The household's root certificate: DER in base64. */
  root: RootCertificateSchema,
  /** The name it says in its `hello`. */
  client: LinkNameSchema,
  /** Its `ticket` in the first `hello` it says. */
  token: JoinTokenSchema,
});
export type JoinTicket = Readonly<z.infer<typeof JoinTicketSchema>>;
/** `server`: a person picked a server on the unit itself, and this ticket is another's. */
export const JOIN_REFUSALS = ["joined", "proof", "ticket", "store", "later", "server"] as const;
export type JoinRefusal = (typeof JOIN_REFUSALS)[number];
/** The unit's answer to a ticket: kept, or why not. */
export const JoinKeptSchema = z.strictObject({ type: z.literal("kept"), refused: z.enum(JOIN_REFUSALS).optional() });
/** The new setup code of a unit that was asked for one over its cable: its last one is then worth nothing. */
export const JoinLabelSchema = z.strictObject({ type: z.literal("label"), unit: UnitIdSchema, code: SetupCodeSchema });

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
  area: LinkNameSchema.optional(),
  /** Its own declared states, by id. */
  states: z.record(declared, declared).optional(),
});
/** The value wanted for one of the settings its manifest declares. */
export const SetMessageSchema = z.strictObject({ type: z.literal("set"), ...settingAsked });
/** The value in force. */
export const AppliedMessageSchema = z.strictObject({ type: z.literal("applied"), ...settingApplied });
/** A draft. One of its declared questions, asked now. The answer is a call of the tool `answer`. */
export const DraftQuestionMessageSchema = z.strictObject({
  type: z.literal("question"),
  ref,
  question: declared,
  task: ref.optional(),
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
  entry("cap manifest", "ManifestCapability", ManifestCapabilitySchema, "device", ["link"], "it has a manifest, and which"),
  entry("want", "ManifestWantMessage", ManifestWantMessageSchema, "server", ["link"], "the server has not seen that manifest"),
  entry("manifest", "ManifestPieceMessage", ManifestPieceMessageSchema, "device", ["link"], "the manifest, in pieces"),
  entry("named", "NamedMessage", NamedMessageSchema, "server", ["link"], "its handle, name and place"),
  entry("peers", "PeersMessage", PeersMessageSchema, "server", ["link"], "one of the devices it may reach"),
  entry("reading", "ReadingMessage", ReadingMessageSchema, "device", both, "a declared number"),
  entry("event", "EventMessage", EventMessageSchema, "device", both, "a declared event"),
  entry("call", "CallMessage", CallMessageSchema, "server", both, "run one of its tools"),
  entry("cancel", "CancelMessage", CancelMessageSchema, "server", both, "stop a call"),
  entry("accept", "AcceptMessage", AcceptMessageSchema, "device", both, "a call is taken, or why not"),
  entry("progress", "ProgressMessage", ProgressMessageSchema, "device", both, "how far a call is"),
  entry("result", "ResultMessage", ResultMessageSchema, "device", both, "how a call ended"),
  entry("catalog", "CatalogMessage", CatalogMessageSchema, "device", both, "what a list of its own holds"),
  entry("set", "SetMessage", SetMessageSchema, "server", both, "the value wanted for a setting"),
  entry("applied", "AppliedMessage", AppliedMessageSchema, "device", both, "the value in force"),
  entry("faults", "FaultsMessage", FaultsMessageSchema, "device", both, "the codes in one of its lists of faults"),
  entry("released", "ReleasedMessage", ReleasedMessageSchema, "server", ["link"], "the household removed it"),
  entry("who", "JoinWho", JoinWhoSchema, "server", ["join"], "ask a unit what it is"),
  entry("unit", "JoinUnit", JoinUnitSchema, "device", ["join"], "what a unit says of itself"),
  entry("ticket", "JoinTicket", JoinTicketSchema, "server", ["join"], "what the household gives it"),
  entry("kept", "JoinKept", JoinKeptSchema, "device", ["join"], "the ticket is kept, or why not"),
  entry("label", "JoinLabel", JoinLabelSchema, "device", ["join"], "a new setup code, said over the unit's cable alone"),
  entry("condition", "DraftConditionMessage", DraftConditionMessageSchema, "device", both, "what it is doing"),
  entry("question", "DraftQuestionMessage", DraftQuestionMessageSchema, "device", both, "it asks a person"),
];
