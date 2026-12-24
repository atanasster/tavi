import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import { DEFAULT_HUB_PORT } from "@tavi/contracts";
import type { ParsedCommand } from "../../cli/parse.js";

/** How long `tavi ui` waits with no tab open on a device (`TAVI_PROFILE=device`, `tavi device ui`) before it stops. */
export const DEVICE_UI_IDLE_EXIT_MINUTES = 15;

export interface UiCommandParsed {
  readonly printUrl: boolean;
  readonly port?: number;
  /** `--idle-exit <minutes>`: stop once no tab has been open this long. */
  readonly idleExitMinutes?: number;
  /** `--service`: kept running by a service manager; no browser, no link, one port. */
  readonly service?: boolean;
  /** `--windowless` (Windows): start again with no console window and wait for it. */
  readonly windowless?: boolean;
  /** `tavi device ui --listen <address>`: an address of this machine on its network, served in place of 127.0.0.1. */
  readonly lanAddress?: string;
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

export const UI_USAGE = `tavi ui [options]

Serve the web canvas on a loopback port and bridge it to a live \`tavi serve\`
(exit 4 without one). The browser opens a one-time link: its token, in the
URL's fragment, is exchanged once, within a minute, for a session cookie and a
secret the tab keeps — neither alone reaches the owner. A reload keeps the
session and the page's last task; press Enter for another link (a new tab
needs its own); Ctrl-C stops.

The page reaches what a browser needs — runs, their streams, approvals,
reviews, replies, aborts, cancellations, tasks, agents and the configuration
families — and never \`shutdown\`, \`recover\` or \`doctor\`. What a run shows is
sent to the page as it is, tool input and output included: a browser extension
with access to 127.0.0.1 reads it too.

Options:
  --print-url           Print the link instead of opening a browser
  --port <n>            Listen on this port (default: any free one, or the
                        hub's when it is on and that is free)
  --idle-exit <minutes> Stop once no tab has been open for this long, 1-1440
                        (default: never; 15 under TAVI_PROFILE=device)
  --service             For a service manager (its unit: \`tavi service unit\`):
                        open no browser and print no link, wait for \`tavi serve\` rather
                        than exit, and listen on --port or the hub's port
                        (default ${DEFAULT_HUB_PORT}) and no other
  --windowless          Windows only, with --service: run with no console window,
                        as the logon task does
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

/** Parse `tavi ui`, the web canvas's bridge to a live owner. */
export function parseUi(argv: readonly string[]): ParsedCommand {
  const args = parseFlags(argv, {
    usage: UI_USAGE,
    valued: ["--port", "--idle-exit", "--data-dir"],
    switches: ["--print-url", "--service", "--windowless"],
    unknown: (name) => `ui does not accept ${name}`,
    switchValue: (name) => `${name} takes no value`,
    positional: (token) => `ui takes no arguments; got ${token}`,
  });
  if (args === "help") return { command: "help", usage: UI_USAGE };
  const { flags } = args;
  const printUrl = args.switches.has("--print-url");
  const port = flags.get("--port");
  if (port !== undefined && !/^\d{1,5}$/.test(port)) throw new UsageError("--port must be a port number", UI_USAGE);
  const portNumber = port === undefined ? undefined : Number(port);
  if (portNumber !== undefined && portNumber > 65_535) throw new UsageError("--port must be a port number", UI_USAGE);
  const idleExit = flags.get("--idle-exit");
  if (idleExit !== undefined && !/^\d{1,4}$/.test(idleExit))
    throw new UsageError("--idle-exit must be a number of minutes from 1 to 1440", UI_USAGE);
  const idleExitMinutes = idleExit === undefined ? undefined : Number(idleExit);
  if (idleExitMinutes !== undefined && (idleExitMinutes < 1 || idleExitMinutes > 1440))
    throw new UsageError("--idle-exit must be a number of minutes from 1 to 1440", UI_USAGE);
  const service = args.switches.has("--service");
  const windowless = args.switches.has("--windowless");
  if (service && (printUrl || idleExitMinutes !== undefined))
    throw new UsageError("--service prints no link and does not stop by itself: leave out --print-url and --idle-exit", UI_USAGE);
  if (windowless && !service) throw new UsageError("--windowless goes with --service", UI_USAGE);
  return {
    command: "ui",
    ui: {
      printUrl,
      ...(service ? { service } : {}),
      ...(windowless ? { windowless } : {}),
      ...(portNumber === undefined ? {} : { port: portNumber }),
      ...(idleExitMinutes === undefined ? {} : { idleExitMinutes }),
      ...dataDirectoryFlag(flags),
    },
  };
}
