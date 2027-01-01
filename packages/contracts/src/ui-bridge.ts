import { z } from "zod";

import { IdSchema } from "./ids.js";
import { IPC_COMMANDS, type IpcCommand } from "./ipc.js";
import { HUB_MODES } from "./hub-ipc.js";
import { PasswordInputSchema } from "./password-input.js";
import { PairingWaitsSchema, LinkTokenSchema } from "./people-ipc.js";
import { SignInCodeSchema, PersonNameSchema } from "./people.js";
import { TextRefSchema } from "./text-ref.js";

/**
 * `tavi ui`'s bridge, as a page and the bridge both see it.
 *
 * The bridge is its own process: it serves the web canvas on a loopback port
 * and carries IPC frames between a page's WebSocket and the owner's socket,
 * over one IPC connection. A page speaks the IPC protocol itself — the same
 * frames, one per WebSocket text message — so `@tavi/client`'s handshake,
 * cursors, reconnect and reducers work unchanged over it; what differs is only
 * who the page authenticates to, and how it finds the owner:
 *
 * 1. The URL `tavi ui` opens carries a one-time token in its fragment. The
 *    page exchanges it (`POST UI_SESSION_PATH`) for a session cookie and a
 *    session secret; neither alone authenticates.
 * 2. `POST UI_OWNER_PATH` (cookie and secret) answers the owner the bridge is
 *    connected to now — its session, which a restart changes.
 * 3. The WebSocket at `UI_IPC_PATH` opens with the IPC `hello`, whose `token`
 *    is the session secret and whose `sessionId` is that owner's session; the
 *    bridge answers `ready` for the owner. Resuming (`since`) is the client's
 *    own: it resubscribes from its cursors, as over the socket. (A
 *    `{ hello, secret, since }` first message, carried by frames that already
 *    exist: the IPC `hello`, and each subscription's `subscribe` from its
 *    cursor.)
 *
 * A person with an account needs no link: `POST UI_SIGN_IN_PATH` takes a name
 * and a password for a cookie that outlives the bridge, and answers the same
 * kind of secret. A new tab on that cookie asks for one at `UI_TAB_PATH`; steps
 * 2 and 3 are then the same.
 *
 * Tavi's phone app signs in as another browser does and is held to the same
 * checks: it says the server's own address as its `Origin`. It opens no
 * WebSocket, and asks one thing at a time at `UI_ASK_PATH`.
 */

/** The token exchange: a one-time token for a session. */
export const UI_SESSION_PATH = "/session";
/**
 * The owner the bridge reaches now. The bridge applies the same check here as
 * on the `UI_IPC_PATH` upgrade — exact `Host` and `Origin`, the session cookie
 * and its secret — so a page refused one is refused the other: a page cannot
 * read why an upgrade failed, and learns it from this answer (401) instead.
 */
export const UI_OWNER_PATH = "/api/owner";
/** One request of a signed-in person's and its answer, with no WebSocket: for what follows nothing, as the phone app. */
export const UI_ASK_PATH = "/api/ask";
/** The WebSocket carrying IPC frames. */
export const UI_IPC_PATH = "/ipc";
/** A name and a password for a sign-in's cookie and a secret. */
export const UI_SIGN_IN_PATH = "/auth/sign-in";
/** Sign this browser out. */
export const UI_SIGN_OUT_PATH = "/auth/sign-out";
/** Whether there is anything to sign in to, and who this browser is signed in as. */
export const UI_AUTH_STATE_PATH = "/auth/state";
/** A secret for one more tab of a browser that is signed in. */
export const UI_TAB_PATH = "/auth/tab";
/** What a link says before it is answered: what it does, who made it, for whom, and until when it is good. */
export const UI_LINK_PATH = "/auth/link";
/** An invite's link, a name and a new password for an account, a sign-in's cookie and a secret. */
export const UI_JOIN_PATH = "/auth/join";
/** A reset link and a new password for a sign-in's cookie and a secret. */
export const UI_RESET_PATH = "/auth/reset";
/** A code from a device its person is signed in on, for a claim to ask `UI_PAIRED_PATH` with. */
export const UI_PAIR_PATH = "/auth/pair";
/** Whether that device's person allowed this one: then a sign-in's cookie and a secret, once. */
export const UI_PAIRED_PATH = "/auth/paired";
/** The header a state-changing HTTP request carries the session secret in. */
export const UI_SECRET_HEADER = "x-tavi-secret";
/** The session cookie's name. */
export const UI_SESSION_COOKIE = "tavi_ui";
/** The cookie's name that keeps a person signed in. */
export const UI_SIGN_IN_COOKIE = "tavi_sign_in";

/**
 * Why the bridge closed a tab's WebSocket, beyond the standard codes: for the
 * bridge's log and a page that wants to say why. `@tavi/client/browser` does
 * not branch on them — on any close it reconnects, asking the bridge which
 * owner serves now (`UI_OWNER_PATH`); that answer (401 for a session that
 * ended) is what says whether a new link is needed.
 */
export const UI_CLOSE = {
  /** A frame the bridge could not handle. */
  internal: 1011,
  /** The owner stopped or restarted. */
  ownerGone: 1012,
  /** The tab left more unread than its bound. */
  fallingBehind: 1013,
  /** No `hello` in time, or one without this session's secret. */
  unauthenticated: 4401,
  /** The session ended: expired, signed out, or forgotten for newer ones. */
  sessionExpired: 4403,
  /** The bridge holds as many tabs as it serves. */
  busy: 4429,
} as const;

/**
 * The commands a page may send: what a browser needs to run,
 * follow, decide and configure. `shutdown`, `recover` and `doctor` are refused
 * by the bridge itself — a page never stops the owner, repairs its tasks or
 * reads its full diagnostics (`models video-status` answers doctor's `video`
 * section alone, for Settings → Models). `reset-instance` is the one exception: the
 * owner stops to wipe its directory and starts again on it.
 */
export const UI_BRIDGE_COMMANDS = [
  "routines",
  "artifacts",
  "run",
  "subscribe",
  "unsubscribe",
  "approve",
  "review",
  "reply",
  "abort",
  "cancel",
  "tasks",
  "approvals",
  "agents",
  // With `video-status`: doctor's `video` section alone, for Settings → Models' Video analysers.
  "models",
  "credentials",
  "channels",
  "ui-preferences",
  "projects",
  "schedules",
  "search",
  "system-prompt",
  "plugins",
  // MCP servers' own section: the owner refuses from a page whatever weakens a server's
  // sandbox or turns MCP on; those stay `tavi mcp`'s.
  "mcp",
  // Connected apps: a façade over the sources' own commands, so the owner's
  // page refusals for `mcp` and `plugins` apply unchanged; a page never adds an allow rule.
  "apps",
  // Listing and revoking only: the owner refuses `add` from a page,
  // whose standing rules come from the approvals a person made on it.
  "permissions",
  "workspace-settings",
  // Read-only: the Command Center's summary and change feed.
  "center",
  // The operator's memory: listing, review and edits authored by the operator.
  "memory",
  // The operator's skills: listing, reading a version's body, review, activation and rollback.
  "skills",
  // Every person's reminders, and the operator's edits, snoozes and
  // acknowledgements.
  "reminders",
  // The operator's heartbeat: Center → Heartbeat and the rail's pill.
  "heartbeat",
  // The Ideas tab: reading, trying and steering the operator's ideas. The owner refuses
  // a page's switch of provider or digest, which send the person's words somewhere new.
  "ideas",
  // Setup's Welcome: status, the flow, detection in the owner's own environment,
  // a key typed or signed in, and verify. The owner refuses a page's `reset` and provider change.
  "onboarding",
  // Browser history as stored, scrubbed URLs only,
  // and the operator's Close browser.
  "browser",
  // A chat's own instructions, read and saved by the chat panel.
  "chat-context",
  // What the person calls their chats, and which of them may write to which.
  "chats",
  // The live view of the agent's browser: a
  // watch is a subscription the bridge routes to its tab, and a tab may ack or
  // unwatch only its own.
  "browser-live",
  // Settings → Advanced's Delete everything: a typed confirmation, then the
  // owner stops, deletes its state and starts again.
  "reset-instance",
  // Plugins' slash commands: listed and run from the chat's composer.
  "plugin-commands",
  // A chat's working folder: the header's
  // chip and its panel — show, list, download, detach, reset — and attaching a
  // folder the picker offered. A page never names a host path: the
  // owner refuses `set`/`attach` with a `path` from the bridge, and redeems
  // only the picker tokens it issued on the bridge's own connection.
  "folder",
  // The attach picker over the `--fs-root` folders: directories only, each
  // with an owner-issued token in place of a path the page could send.
  "browse",
  // The signed-in person's own account and devices.
  // `sign-in`, which checks a password and resolves a cookie, is the bridge's own and never a page's.
  "people",
  // Setup's "Who will use Tavi here?": the owner answers a page opened from a terminal link, never a signed-in one.
  "hub",
  // The home's own small devices: an admin's, but for which of them may approve, which is the terminal's.
  "hardware",
  // Its lights, plugs, switches and meters.
  "things",
  // All that it has, of devices and of things, as whoever asks may have it.
  "catalogue",
] as const satisfies readonly IpcCommand[];
export type UiBridgeCommand = (typeof UI_BRIDGE_COMMANDS)[number];

/** Whether a page may send `command` through the bridge. */
export function isUiBridgeCommand(command: string): command is UiBridgeCommand {
  return (UI_BRIDGE_COMMANDS as readonly string[]).includes(command);
}

/** The commands the bridge refuses: every IPC command the allowlist leaves out. */
export const UI_BRIDGE_REFUSED: readonly IpcCommand[] = IPC_COMMANDS.filter((command) => !isUiBridgeCommand(command));

/** `POST UI_SESSION_PATH`'s body. */
export const UiSessionRequestSchema = z.object({ token: z.string().min(1).max(128) });
export type UiSessionRequest = z.infer<typeof UiSessionRequestSchema>;

/** `POST UI_SESSION_PATH`'s answer: the secret, beside the cookie the response sets. */
export const UiSessionAnswerSchema = z.object({ secret: z.string().min(1).max(128) });
export type UiSessionAnswer = z.infer<typeof UiSessionAnswerSchema>;

/** `POST UI_OWNER_PATH`'s answer: the owner the WebSocket's `hello` names. */
export const UiOwnerAnswerSchema = z.object({
  sessionId: z.string().min(1).max(128),
  protocolVersion: z.number().int().positive(),
});
export type UiOwnerAnswer = z.infer<typeof UiOwnerAnswerSchema>;

/** What may be asked at `UI_ASK_PATH`: what the phone app does, and nothing that is answered in more than one message. */
export const UI_ASK_COMMANDS = ["hardware", "things", "catalogue"] as const satisfies readonly UiBridgeCommand[];

/** `POST UI_ASK_PATH`'s body. */
export const UiAskRequestSchema = z.strictObject({ command: z.enum(UI_ASK_COMMANDS), payload: z.unknown() });
export type UiAskRequest = z.infer<typeof UiAskRequestSchema>;

/** `POST UI_ASK_PATH`'s answer, with status 200 whichever it is: the owner's own, as a tab gets it. */
export const UiAskAnswerSchema = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
      i18n: TextRefSchema.optional().catch(undefined),
    }),
  }),
]);
export type UiAskAnswer = z.infer<typeof UiAskAnswerSchema>;

/** `POST UI_SIGN_IN_PATH`'s body. */
export const UiSignInRequestSchema = z.strictObject({ name: PersonNameSchema, password: PasswordInputSchema, keep: z.boolean() });
export type UiSignInRequest = z.infer<typeof UiSignInRequestSchema>;

/** `POST UI_LINK_PATH`'s body; its answer is a `LinkLook`. */
export const UiLinkRequestSchema = z.strictObject({ token: LinkTokenSchema });
/** `POST UI_JOIN_PATH`'s body. */
export const UiJoinRequestSchema = UiSignInRequestSchema.extend({ token: LinkTokenSchema });
export type UiJoinRequest = z.infer<typeof UiJoinRequestSchema>;
/** `POST UI_RESET_PATH`'s body. */
export const UiResetRequestSchema = UiJoinRequestSchema.omit({ name: true });
export type UiResetRequest = z.infer<typeof UiResetRequestSchema>;

/** `POST UI_PAIR_PATH`'s body; its answer is a `SignInClaimResult`. */
export const UiPairRequestSchema = z.strictObject({ code: SignInCodeSchema, keep: z.boolean() });
export type UiPairRequest = z.infer<typeof UiPairRequestSchema>;
/** `POST UI_PAIRED_PATH`'s body. */
export const UiPairedRequestSchema = z.strictObject({ claim: LinkTokenSchema });

/** Who a browser is signed in as. */
const UiPersonSchema = z.object({ id: IdSchema, name: PersonNameSchema });

/** The answer of `UI_SIGN_IN_PATH`, `UI_JOIN_PATH`, `UI_RESET_PATH` and `UI_TAB_PATH`: a session's secret, and whose it is. */
export const UiSignedInAnswerSchema = UiSessionAnswerSchema.extend({ person: UiPersonSchema });
export type UiSignedInAnswer = z.infer<typeof UiSignedInAnswerSchema>;

/** `POST UI_PAIRED_PATH`'s answer. */
export const UiPairedAnswerSchema = z.union([PairingWaitsSchema, UiSignedInAnswerSchema]);
export type UiPairedAnswer = z.infer<typeof UiPairedAnswerSchema>;

/**
 * `POST UI_AUTH_STATE_PATH`'s answer; `person` is absent when this browser is signed in as nobody. `home` is what the
 * household calls it, which anybody who opens the sign-in page reads.
 */
export const UiAuthStateSchema = z.object({
  mode: z.enum(HUB_MODES),
  person: UiPersonSchema.optional(),
  home: PersonNameSchema.optional(),
});
export type UiAuthState = z.infer<typeof UiAuthStateSchema>;

/** Why one of the `/auth/` requests was refused, in words a page can say in its own language. */
export const UiRefusalSchema = z.object({
  error: z.string(),
  i18n: TextRefSchema.optional().catch(undefined),
  /** With status 429: how long until a try is taken. */
  retryAfterMs: z.number().int().nonnegative().optional(),
});
export type UiRefusal = z.infer<typeof UiRefusalSchema>;
