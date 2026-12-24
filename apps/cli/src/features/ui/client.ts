import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";

import { readOwner } from "@tavi/client/node";
import { IPC_PROTOCOL_VERSION, SignInStateResultSchema } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { openerShowsUrl, openUrl, prefixedId, privacyProblem } from "@tavi/node-kit";

import { builtCanvasDirectory } from "../../canvas-directory.js";
import { discoveryDialer, startUiBridge, type UiBridge } from "../../server/ui-bridge.js";
import { deviceProfileOf } from "../../server/device-profile.js";
import { DEVICE_UI_IDLE_EXIT_MINUTES } from "./parse.js";
import { onInterrupt } from "../../shared/interrupt.js";

/** `tavi ui`'s options, the data directory resolved. */
export interface UiCommandOptions {
  readonly dataDirectory: string;
  /** Print the link instead of opening a browser. */
  readonly printUrl: boolean;
  /** `0`, any free port, by default. */
  readonly port?: number;
  /** Stop once no tab has been open this many minutes; under `TAVI_PROFILE=device`, 15 when unset. */
  readonly idleExitMinutes?: number;
  /** `tavi device ui --listen`: an address of this machine to serve on, for a phone on the same network. */
  readonly lanAddress?: string;
}

export interface UiCommandIo {
  readonly stdout: (chunk: string) => void;
  readonly stderr: (chunk: string) => void;
  /** Lines typed at the terminal, when it is one: each asks for a new link. */
  readonly input?: NodeJS.ReadableStream;
}

export interface UiCommandHooks {
  /**
   * Open `url` in the operator's browser; resolves false when it could not.
   * Taken to put the link on a command line, so the shared-host note follows.
   */
  readonly openBrowser?: (url: string) => Promise<boolean>;
  /** Resolves when the command should stop; SIGINT or SIGTERM otherwise. */
  readonly stopped?: Promise<void>;
  /** Called once the bridge listens: for a test to drive it. */
  readonly onListening?: (bridge: UiBridge) => void;
  readonly staticDirectory?: string;
  /** The environment the device profile is read from: `process.env` by default. */
  readonly env?: NodeJS.ProcessEnv;
  /** This machine's network addresses (`os.networkInterfaces`): what `lanAddress` must be one of. */
  readonly localAddresses?: () => readonly string[];
  /** How often the idle exit looks for open tabs (every 30 s by default), and its clock. */
  readonly idleCheckMs?: number;
  readonly now?: () => number;
}

/**
 * `tavi ui`: serve the web canvas on a loopback port and bridge it
 * to the running owner, until interrupted. Refused (exit `unavailable`) when
 * no owner serves the data directory — the bridge is a client, not an owner.
 */
export async function runUi(
  options: UiCommandOptions,
  io: UiCommandIo,
  exit: { readonly ok: number; readonly unavailable: number },
  hooks: UiCommandHooks = {},
): Promise<number> {
  let owner;
  try {
    owner = readOwner(options.dataDirectory, { privacyProblem });
  } catch (error) {
    io.stderr(`tavi ui: ${errorMessage(error)}\n`);
    return exit.unavailable;
  }
  if (owner === undefined) {
    const { readRemoteMirror } = await import("@tavi/runtime/owner-attach");
    const mirror = readRemoteMirror(options.dataDirectory);
    io.stderr(
      mirror === undefined
        ? `tavi ui: no tavi owner is serving ${options.dataDirectory}; start \`tavi serve\` first\n`
        : `tavi ui: no owner on ${mirror.target} is published in ${options.dataDirectory}; keep \`tavi remote connect ${mirror.target}\` running, and \`tavi serve\` running on ${mirror.target}\n`,
    );
    return exit.unavailable;
  }
  // A bridge that could never reach this owner serves no page at all.
  if (owner.protocolVersion !== IPC_PROTOCOL_VERSION) {
    io.stderr(
      `tavi ui: the running \`tavi serve\` speaks IPC protocol ${owner.protocolVersion}; this CLI speaks ${IPC_PROTOCOL_VERSION} — restart the service\n`,
    );
    return exit.unavailable;
  }

  const { lanAddress } = options;
  if (lanAddress !== undefined) {
    // One address this machine has, never "every address": the page's one origin is that address.
    const addresses = (hooks.localAddresses ?? networkAddresses)();
    if (!addresses.includes(lanAddress)) {
      // An interface that is down (docker0 with no container) still shows in `ip -brief address`, but nothing can be
      // served on it, and Node lists only the ones that are up (SER8 DEV-18): say both, and which may be named.
      const usable = addresses.filter((address) => address !== "127.0.0.1" && address !== "::1" && !address.startsWith("fe80:"));
      io.stderr(
        `tavi ui: ${lanAddress} is not an address of this machine that is up (one on an interface that is down, such as docker0 with no container running, cannot be served on)` +
          (usable.length === 0 ? "" : `; addresses up now: ${usable.slice(0, 8).join(", ")}`) +
          "\n",
      );
      return exit.unavailable;
    }
    io.stderr(LAN_NOTE);
  }
  const staticDirectory = hooks.staticDirectory ?? builtCanvasDirectory();
  // The network is the owner's computer's to serve: not a page's at the one address it was given, nor a page's here of an owner elsewhere.
  const followsHub = lanAddress === undefined && (await isOwnersComputer(options.dataDirectory));
  const port = options.port;
  const preferredPort = followsHub && port === undefined ? await hubPort(options.dataDirectory) : undefined;
  let bridge: UiBridge;
  try {
    bridge = await startUiBridge({
      dataDirectory: options.dataDirectory,
      ...definedOnly({ staticDirectory, port, preferredPort, lanAddress }),
      followsHub,
      log: (line) => io.stderr(`${line}\n`),
    });
  } catch (error) {
    io.stderr(`tavi ui: ${errorMessage(error)}\n`);
    return exit.unavailable;
  }
  hooks.onListening?.(bridge);

  const offer = async (): Promise<void> => {
    const link = bridge.mintLink();
    if (options.printUrl) {
      io.stdout(`${link}\n`);
      return;
    }
    const opened = await (hooks.openBrowser ?? openUrl)(link);
    // A browser that would not open still gets the link, by hand.
    if (!opened) io.stdout(`${link}\n`);
    // The opener's command line held the link, where other users of this computer can read it (not macOS's, which reads it on stdin).
    else if (hooks.openBrowser !== undefined || openerShowsUrl()) io.stderr(SHARED_HOST_NOTE);
  };
  await offer();
  io.stderr(
    `tavi ui is serving ${bridge.origin} for ${options.dataDirectory}. Each link opens one tab, once, within a minute; ` +
      `${io.input === undefined ? "" : "press Enter for another, "}Ctrl-C to stop.\n`,
  );

  const idleExitMinutes =
    options.idleExitMinutes ?? (deviceProfileOf(undefined, hooks.env ?? process.env) ? DEVICE_UI_IDLE_EXIT_MINUTES : undefined);
  const idle =
    idleExitMinutes === undefined
      ? undefined
      : idleExit(bridge, idleExitMinutes * 60_000, hooks.idleCheckMs ?? 30_000, hooks.now ?? Date.now);
  const lines = io.input === undefined ? undefined : createInterface({ input: io.input });
  lines?.on("line", () => {
    idle?.touch();
    void offer();
  });
  const interrupt = hooks.stopped === undefined ? interrupted() : undefined;
  try {
    const reason = await Promise.race([
      (hooks.stopped ?? interrupt?.done ?? Promise.resolve()).then(() => "stopped" as const),
      idle?.elapsed ?? new Promise<never>(() => {}),
    ]);
    if (reason === "idle") io.stderr(`tavi ui stopped: no tab was open for ${idleExitMinutes} minutes.\n`);
  } finally {
    // Stopped by the idle wait, the Ctrl-C listener goes now: a Ctrl-C while the bridge closes stops the process.
    interrupt?.stop();
    idle?.cancel();
    lines?.close();
    await bridge.close();
  }
  return exit.ok;
}

/**
 * Resolves `"idle"` once the bridge has had no tab open for `idleMs`, looking
 * every `checkMs`; an open tab, or a new link asked for, starts the wait again.
 */
function idleExit(bridge: UiBridge, idleMs: number, checkMs: number, now: () => number) {
  let lastActive = now();
  let timer: NodeJS.Timeout | undefined;
  const elapsed = new Promise<"idle">((resolve) => {
    timer = setInterval(() => {
      if (bridge.tabs() > 0) lastActive = now();
      else if (now() - lastActive >= idleMs) resolve("idle");
    }, checkMs);
    timer.unref();
  });
  return {
    elapsed,
    touch: () => {
      lastActive = now();
    },
    cancel: () => clearInterval(timer),
  };
}

export { builtCanvasDirectory };

async function isOwnersComputer(dataDirectory: string): Promise<boolean> {
  const { readRemoteMirror } = await import("@tavi/runtime/owner-attach");
  return readRemoteMirror(dataDirectory) === undefined;
}

/** The port the hub is served at, with it on: this computer's own address answers there too then, the same from one start to the next. */
async function hubPort(dataDirectory: string): Promise<number | undefined> {
  try {
    const owner = await discoveryDialer(dataDirectory)();
    if (owner === undefined) return undefined;
    try {
      const state = await owner.request("sign-in", { action: "state" }, prefixedId("ui"));
      return SignInStateResultSchema.safeParse(state.result).data?.reach?.port;
    } finally {
      owner.close();
    }
  } catch {
    return undefined;
  }
}

/** This machine's own addresses, on every interface. */
function networkAddresses(): readonly string[] {
  return Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address));
}

/** Said before the page is served on the network (`tavi device ui --listen`). */
export const LAN_NOTE =
  "The page is served over plain HTTP on your network: anyone who can watch its traffic can read the page, and take its " +
  "sign-in link, cookie and secret to use the page as you, approvals included. On a network you do not fully trust, leave " +
  "--listen out and forward the port over SSH (ssh -L) instead.\n";

/** Said after a link is opened by an opener whose command line held it, which other users can list. */
export const SHARED_HOST_NOTE =
  "If other people have accounts on this computer, use `tavi ui --print-url` instead: it keeps the sign-in link out of the process list, where they could copy it.\n";

/** Resolves `done` at the first SIGINT or SIGTERM; `stop` removes the listener when the command ends otherwise. */
function interrupted(): { readonly done: Promise<void>; readonly stop: () => void } {
  let stop = (): void => undefined;
  const done = new Promise<void>((resolve) => {
    stop = onInterrupt(() => {
      stop();
      resolve();
    });
  });
  return { done, stop };
}
