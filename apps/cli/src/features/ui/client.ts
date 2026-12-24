import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";

import { readOwner } from "@tavi/client/node";
import { DEFAULT_HUB_PORT, IPC_PROTOCOL_VERSION, SignInStateResultSchema } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { openerShowsUrl, openUrl, prefixedId, privacyProblem, sleep } from "@tavi/node-kit";

import { builtCanvasDirectory } from "../../canvas-directory.js";
import { EXIT } from "../../cli/exit.js";
import { discoveryDialer, startUiBridge, type UiBridge } from "../../server/ui-bridge.js";
import { deviceProfileOf } from "../../server/device-profile.js";
import { startServiceOutputTrim } from "../../server/service-output.js";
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
  /** A service manager keeps it running: no browser and no link, one port, and the owner waited for. */
  readonly service?: boolean;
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
  /** The environment the device profile, and whether a service manager started this, are read from: `process.env` by default. */
  readonly env?: NodeJS.ProcessEnv;
  /** This machine's network addresses (`os.networkInterfaces`): what `lanAddress` must be one of. */
  readonly localAddresses?: () => readonly string[];
  /** How often the idle exit looks for open tabs (every 30 s by default), and its clock. */
  readonly idleCheckMs?: number;
  readonly now?: () => number;
  /** How often a service looks for an owner that is not there (every 2 s by default). */
  readonly ownerCheckMs?: number;
}

const OWNER_CHECK_MS = 2_000;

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
  const { service = false } = options;
  const ended = new AbortController();
  try {
    if (service) startServiceOutputTrim({ env: hooks.env ?? process.env, every }, ended.signal);
    return await serveUi(options, io, exit, hooks, service);
  } finally {
    ended.abort();
  }
}

/** Calls `tick` every `ms`, without keeping the process running for it, until the answer is called. */
function every(tick: () => void, ms: number): () => void {
  const timer = setInterval(tick, ms);
  timer.unref();
  return () => clearInterval(timer);
}

async function serveUi(
  options: UiCommandOptions,
  io: UiCommandIo,
  exit: { readonly ok: number; readonly unavailable: number },
  hooks: UiCommandHooks,
  service: boolean,
): Promise<number> {
  const waited = service ? await ownerAnswers(options.dataDirectory, io, hooks) : undefined;
  if (service && waited === undefined) return exit.ok;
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
  const asksPort = followsHub && options.port === undefined;
  const preferredPort = asksPort ? (waited ?? (await askHub(options.dataDirectory).catch(() => undefined)))?.hubPort : undefined;
  // A service's address is one people keep: another port would be no use to them.
  const port = options.port ?? (service ? (preferredPort ?? DEFAULT_HUB_PORT) : undefined);
  let outdated = (): void => undefined;
  const ownerMoved = new Promise<"outdated">((resolve) => (outdated = () => resolve("outdated")));
  let bridge: UiBridge;
  try {
    bridge = await startUiBridge({
      dataDirectory: options.dataDirectory,
      ...definedOnly({ staticDirectory, port, preferredPort, lanAddress }),
      followsHub,
      onOtherProtocol: outdated,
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
  if (service) io.stderr(`tavi ui is serving ${bridge.origin} for ${options.dataDirectory}, as a service.\n`);
  else {
    await offer();
    io.stderr(
      `tavi ui is serving ${bridge.origin} for ${options.dataDirectory}. Each link opens one tab, once, within a minute; ` +
        `${io.input === undefined ? "" : "press Enter for another, "}Ctrl-C to stop.\n`,
    );
  }

  const idleExitMinutes = service
    ? undefined
    : (options.idleExitMinutes ?? (deviceProfileOf(undefined, hooks.env ?? process.env) ? DEVICE_UI_IDLE_EXIT_MINUTES : undefined));
  const idle =
    idleExitMinutes === undefined
      ? undefined
      : idleExit(bridge, idleExitMinutes * 60_000, hooks.idleCheckMs ?? 30_000, hooks.now ?? Date.now);
  const lines = service || io.input === undefined ? undefined : createInterface({ input: io.input });
  lines?.on("line", () => {
    idle?.touch();
    void offer();
  });
  const interrupt = hooks.stopped === undefined ? interrupted() : undefined;
  try {
    const reason = await Promise.race([
      (hooks.stopped ?? interrupt?.done ?? Promise.resolve()).then(() => "stopped" as const),
      idle?.elapsed ?? new Promise<never>(() => {}),
      ...(service ? [ownerMoved] : []),
    ]);
    if (reason === "outdated") {
      // Tavi was upgraded under it: started again, it runs what is installed now.
      io.stderr("tavi ui stopped: `tavi serve` is another version now, and the service manager starts this again\n");
      return exit.unavailable;
    }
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
 * Resolves once an owner this program can talk to has answered, with the port of its hub if that is on; undefined when
 * told to stop first. Its discovery record alone is no answer: a power cut leaves one behind.
 */
async function ownerAnswers(
  dataDirectory: string,
  io: UiCommandIo,
  hooks: UiCommandHooks,
): Promise<{ readonly hubPort: number | undefined } | undefined> {
  let stopped = false;
  void hooks.stopped?.then(() => (stopped = true));
  let said: string | undefined;
  for (;;) {
    let why = `waiting for \`tavi serve\` on ${dataDirectory}`;
    try {
      const owner = readOwner(dataDirectory, { privacyProblem });
      if (owner?.protocolVersion === IPC_PROTOCOL_VERSION) {
        const answer = await askHub(dataDirectory).catch(() => undefined);
        if (answer !== undefined) return stopped ? undefined : answer;
      } else if (owner !== undefined) why = `\`tavi serve\` on ${dataDirectory} is another version of Tavi; waiting for this one's`;
    } catch (error) {
      why = `${errorMessage(error)}; waiting`;
    }
    if (stopped) return undefined;
    // Once for each reason, not at every look.
    if (why !== said) io.stderr(`tavi ui: ${why}\n`);
    said = why;
    await sleep(hooks.ownerCheckMs ?? OWNER_CHECK_MS);
  }
}

/** Whether a Windows task's web UI is started again after ending with `code`: always, but for a wrong command line. */
export const uiStartsAgain = (code: number): boolean => code !== EXIT.usage;

/** `--windowless`: a Windows logon task's web UI, started again after any exit but a clean stop or a wrong command line. */
export async function runUiWindowless(io: UiCommandIo): Promise<number> {
  if (process.platform !== "win32") {
    io.stderr("tavi ui: --windowless is for a Windows logon task (tavi service unit --ui --kind task)\n");
    return EXIT.usage;
  }
  const { runWindowless } = await import("../../server/windowless.js");
  return await runWindowless({ argv: process.argv.slice(1), again: uiStartsAgain });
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

/**
 * The port the hub is served at, with it on: this computer's own address answers there too then, the same from one
 * start to the next. Undefined when no owner answered.
 */
async function askHub(dataDirectory: string): Promise<{ readonly hubPort: number | undefined } | undefined> {
  const owner = await discoveryDialer(dataDirectory)();
  if (owner === undefined) return undefined;
  try {
    const state = await owner.request("sign-in", { action: "state" }, prefixedId("ui"));
    const answer = SignInStateResultSchema.safeParse(state.result);
    return answer.success ? { hubPort: answer.data.reach?.port } : undefined;
  } finally {
    owner.close();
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
