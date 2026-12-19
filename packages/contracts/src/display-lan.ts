import { z } from "zod";

import type { DeviceInputResult } from "./device-ipc.js";
import { DisplayCapabilitiesSchema, type DisplayFrame, DisplayFrameSchema, DisplayInputSchema } from "./display.js";
import type { ClientEvent } from "./events.js";

/**
 * A screen on the LAN: a tablet's page or a Wi-Fi board, paired once with a code and then known by a token of its own.
 * It is `paired`: it may wake the device, stop it and answer a question it was asked (`select`), never an approval.
 * It is sent the face and the state; captions and cards are a setting for each screen, off until the person turns
 * them on, and nothing private ever reaches it.
 */

/** A paired screen's name: what `tavi display` calls it and its sink's id (`lan:<name>`). */
export const DisplayScreenNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "a screen's name is lowercase letters, digits and dashes, at most 32");
export type DisplayScreenName = z.infer<typeof DisplayScreenNameSchema>;

/** How long a pairing code may be used, once. */
export const DISPLAY_PAIRING_TTL_MS = 10 * 60_000;
/** A pairing code's digits. */
export const DISPLAY_PAIRING_CODE_DIGITS = 6;
/** Wrong codes, in all, before every code waiting is void: a code is not to be guessed. */
export const DISPLAY_PAIRING_TRIES = 5;
/** At most this many screens are paired. */
export const DISPLAY_PAIRED_MAX = 16;

const PairingCodeSchema = z.string().regex(new RegExp(`^\\d{${String(DISPLAY_PAIRING_CODE_DIGITS)}}$`));
const ScreenTokenSchema = z.string().min(32).max(128);

/** `display`: the person pairs, lists, removes and sets screens (`tavi display`); a screen redeems a code and attaches. */
export const DisplayPayloadSchema = z.discriminatedUnion("action", [
  /** A one-time code for a new screen of this name (or one paired again, whose old token stops working). */
  z.strictObject({ action: z.literal("pair"), name: DisplayScreenNameSchema }),
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("remove"), name: DisplayScreenNameSchema }),
  /** What the screen is shown beside the face and the state. */
  z.strictObject({
    action: z.literal("set"),
    name: DisplayScreenNameSchema,
    captions: z.boolean().optional(),
    cards: z.boolean().optional(),
  }),
  /** A screen's code, for its token: the code is used up. */
  z.strictObject({ action: z.literal("redeem"), code: PairingCodeSchema }),
  /** A paired screen, by its token: answered with the subscription its frames arrive on, as `device display`'s. */
  z.strictObject({ action: z.literal("attach"), token: ScreenTokenSchema, capabilities: DisplayCapabilitiesSchema }),
  /** Whether this connection's screen is still held: let go when it was removed, or attached again elsewhere. */
  z.strictObject({ action: z.literal("held") }),
  /** What a person did on the screen this connection attached, through the owner's one gate. */
  z.strictObject({ action: z.literal("input"), input: DisplayInputSchema }),
]);
export type DisplayPayload = z.infer<typeof DisplayPayloadSchema>;
export type DisplayAction = DisplayPayload["action"];

/** The actions only the person may take, never a page through the web bridge. */
export const DISPLAY_PERSON_ACTIONS: readonly DisplayAction[] = ["pair", "list", "remove", "set"];

/** A paired screen, as `display list` shows it. */
export interface PairedScreen {
  readonly name: DisplayScreenName;
  readonly pairedAt: number;
  /** Shown the captions: the agent's words, never the person's own. */
  readonly captions: boolean;
  /** Shown the cards it can answer: a question's choices and a message. */
  readonly cards: boolean;
  /** Attached now. */
  readonly attached: boolean;
}

export type DisplayResult =
  | { readonly action: "pair"; readonly name: DisplayScreenName; readonly code: string; readonly expiresInMs: number }
  | {
      readonly action: "list";
      readonly screens: readonly PairedScreen[];
      /** Names a pairing code waits for, not typed on a screen yet. */
      readonly waiting?: readonly { readonly name: string; readonly expiresInMs: number }[];
    }
  | { readonly action: "remove"; readonly removed: boolean }
  | { readonly action: "set"; readonly screen: PairedScreen }
  | { readonly action: "redeem"; readonly name: DisplayScreenName; readonly token: string }
  | { readonly action: "attach"; readonly name: DisplayScreenName; readonly subscriptionId: string }
  | { readonly action: "held"; readonly held: boolean }
  | ({ readonly action: "input" } & DeviceInputResult);

/** Where a screen on the LAN connects: a WebSocket on the web bridge's address. */
export const DISPLAY_LAN_PATH = "/display/socket";

/** What a screen sends on its WebSocket: a code to pair with, its token and capabilities to attach, then its inputs. */
export const DisplayLanClientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pair"), code: PairingCodeSchema }),
  z.strictObject({ type: z.literal("hello"), token: ScreenTokenSchema, capabilities: DisplayCapabilitiesSchema }),
  z.strictObject({ type: z.literal("input"), input: DisplayInputSchema }),
]);
export type DisplayLanClientMessage = z.infer<typeof DisplayLanClientMessageSchema>;

/** Why a screen on the LAN was refused: its code or token is not one the owner gave, or the owner is not a device. */
export const DISPLAY_LAN_REFUSALS = ["unpaired", "bad-code", "unavailable", "full", "malformed"] as const;
export type DisplayLanRefusal = (typeof DISPLAY_LAN_REFUSALS)[number];

/**
 * What the owner's side says to a screen beside the frames: paired, attached, refused, how an input went, or a beat,
 * sent while it is attached so that a screen that hears nothing for `DISPLAY_LIVENESS_MS` knows it lost the owner.
 */
export const DisplayLanServerMessageSchema = z.union([
  z.strictObject({ type: z.literal("beat") }),
  z.strictObject({ type: z.literal("paired"), name: DisplayScreenNameSchema, token: ScreenTokenSchema }),
  z.strictObject({ type: z.literal("attached"), name: DisplayScreenNameSchema }),
  z.strictObject({ type: z.literal("refused"), reason: z.enum(DISPLAY_LAN_REFUSALS), message: z.string().max(500) }),
  z.strictObject({
    type: z.literal("answer"),
    inputId: z.string(),
    accepted: z.boolean(),
    reason: z.string().optional(),
  }),
  DisplayFrameSchema,
]);
export type DisplayLanServerMessage = z.infer<typeof DisplayLanServerMessageSchema>;

/** The frame a screen's subscription event carries; nothing for an event that is no screen's. */
export function displayFrameOfEvent(event: ClientEvent): DisplayFrame | undefined {
  switch (event.kind) {
    case "display.scene":
      return { type: "scene", scene: event.scene };
    case "device.cue":
      return event.rev === undefined ? undefined : { type: "cue", rev: event.rev, cue: event.cue, expressive: event.expressive };
    case "display.attend":
      return { type: "attend", rev: event.rev, gaze: event.gaze };
    case "display.speech":
      return { type: "speech", rev: event.rev, track: event.track };
    case "display.caption":
      return { type: "caption", caption: event.caption };
    case "display.card":
      return { type: "card", card: event.card };
    case "display.status":
      return { type: "status", status: event.status };
    case "display.clear":
      return { type: "clear", clear: event.clear };
    case "display.prefs":
      return { type: "prefs", prefs: event.prefs };
    default:
      return undefined;
  }
}
