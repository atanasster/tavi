import type { z } from "zod";

import {
  AcceptMessageSchema,
  AppliedMessageSchema,
  CallMessageSchema,
  CancelMessageSchema,
  CatalogMessageSchema,
  DraftConditionMessageSchema,
  DraftQuestionMessageSchema,
  EventMessageSchema,
  FaultsMessageSchema,
  JoinKeptSchema,
  JoinLabelSchema,
  JoinTicketSchema,
  JoinUnitSchema,
  JoinWhoSchema,
  ProgressMessageSchema,
  ResultMessageSchema,
  SetMessageSchema,
} from "./device-messages.js";
import {
  HasMessageSchema,
  ManifestPieceMessageSchema,
  ManifestWantMessageSchema,
  PeersMessageSchema,
  ReadingMessageSchema,
  ReleasedMessageSchema,
} from "./link-manifest.js";
import {
  CommandMessageSchema,
  HappenedMessageSchema,
  ReportMessageSchema,
  ResultWireSchema,
  WriteMessageSchema,
  WrittenMessageSchema,
} from "./link-wire.js";

/**
 * Every message of a device with a manifest, with its sender and what carries it: over the link by where a thing is in the
 * manifest, and over the owner's own socket by its name.
 */

/** What carries a message: the link, both ways it runs; the owner's own socket, for a sidecar; a join's session, or what comes before it. */
export const DEVICE_MESSAGE_CARRIERS = ["link", "endpoint", "join"] as const;
export type DeviceMessageCarrier = (typeof DEVICE_MESSAGE_CARRIERS)[number];
export interface DeviceMessageEntry {
  /** Its `type`. */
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

const entry = (
  message: string,
  schemaName: string,
  schema: z.ZodType,
  from: DeviceMessageEntry["from"],
  carriers: readonly DeviceMessageCarrier[],
  use: string,
): DeviceMessageEntry => ({ message, schemaName, schema, from, carriers, draft: schemaName.startsWith("Draft"), use });
const link = ["link"] as const;
const endpoint = ["endpoint"] as const;
const join = ["join"] as const;

export const DEVICE_MESSAGES: readonly DeviceMessageEntry[] = [
  entry("has", "HasMessage", HasMessageSchema, "device", link, "which manifest it has"),
  entry("want", "ManifestWantMessage", ManifestWantMessageSchema, "server", link, "the server does not know that manifest"),
  entry("manifest", "ManifestPieceMessage", ManifestPieceMessageSchema, "device", link, "the manifest, in pieces"),
  entry("report", "ReportMessage", ReportMessageSchema, "device", link, "values as they are now, by their paths"),
  entry("event", "HappenedMessage", HappenedMessageSchema, "device", link, "something that happened, by its path"),
  entry("set", "WriteMessage", WriteMessageSchema, "server", link, "the value wanted at a path"),
  entry("applied", "WrittenMessage", WrittenMessageSchema, "device", link, "the value in force at a path"),
  entry("call", "CommandMessage", CommandMessageSchema, "server", link, "a command, by its path"),
  entry("cancel", "CancelMessage", CancelMessageSchema, "server", ["link", "endpoint"], "stop a call"),
  entry("accept", "AcceptMessage", AcceptMessageSchema, "device", ["link", "endpoint"], "a call is taken, or why not"),
  entry("progress", "ProgressMessage", ProgressMessageSchema, "device", ["link", "endpoint"], "how far a call is"),
  entry("result", "ResultWire", ResultWireSchema, "device", link, "how a call ended, its fields by their numbers"),
  entry("peers", "PeersMessage", PeersMessageSchema, "server", link, "one of the devices it may reach"),
  entry("released", "ReleasedMessage", ReleasedMessageSchema, "server", link, "the household removed it"),
  entry("reading", "ReadingMessage", ReadingMessageSchema, "device", endpoint, "a number it measured, by its name"),
  entry("event", "EventMessage", EventMessageSchema, "device", endpoint, "something that happened, by its name"),
  entry("call", "CallMessage", CallMessageSchema, "server", endpoint, "run one of its tools"),
  entry("result", "ResultMessage", ResultMessageSchema, "device", endpoint, "how a call ended"),
  entry("catalog", "CatalogMessage", CatalogMessageSchema, "device", endpoint, "what a list of its own holds"),
  entry("set", "SetMessage", SetMessageSchema, "server", endpoint, "the value wanted for a setting"),
  entry("applied", "AppliedMessage", AppliedMessageSchema, "device", endpoint, "the value in force"),
  entry("faults", "FaultsMessage", FaultsMessageSchema, "device", endpoint, "the codes in one of its lists of faults"),
  entry("who", "JoinWho", JoinWhoSchema, "server", join, "ask a unit what it is"),
  entry("unit", "JoinUnit", JoinUnitSchema, "device", join, "what a unit says of itself"),
  entry("ticket", "JoinTicket", JoinTicketSchema, "server", join, "what the household gives it"),
  entry("kept", "JoinKept", JoinKeptSchema, "device", join, "the ticket is kept, or why not"),
  entry("label", "JoinLabel", JoinLabelSchema, "device", join, "a new setup code, said over the unit's cable alone"),
  entry("condition", "DraftConditionMessage", DraftConditionMessageSchema, "device", ["link", "endpoint"], "what it is doing"),
  entry("question", "DraftQuestionMessage", DraftQuestionMessageSchema, "device", ["link", "endpoint"], "it asks a person"),
];
