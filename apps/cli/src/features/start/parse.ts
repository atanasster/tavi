import { DEFAULT_HUB_PORT } from "@tavi/contracts";

import { UsageError, dataDirectoryFlag, integerFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

export interface StartCommandOptions {
  /** Whether Tavi starts at login from now on; undefined: as it was chosen before, else asked. */
  readonly login?: boolean;
  /** Print the link instead of opening a browser. */
  readonly printUrl: boolean;
  /** The web page's port on this computer. */
  readonly port?: number;
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

export interface StopCommandOptions {
  /** `--no-login`: it does not start at the next login either. */
  readonly forget: boolean;
  readonly dataDirectory?: string;
}

export const START_USAGE = `tavi start [options]

Start Tavi in the background, and open its web page signed in: on a new
install, that is where it is set up. Run it again to open the page.

It is this account's service manager (launchd, systemd --user, Task Scheduler)
that runs it: the owner, its web page and, once home devices were turned on,
the door for the home's boards. Nothing needs an administrator. Tavi asks once
before it is started at every login.

Options:
  --login               Start at every login too, without asking
  --no-login            Start now only, without asking
  --print-url           Print the page's sign-in link instead of opening a browser
  --port <n>            The page's port on this computer, 1024-65535 (default: the
                        hub's, ${DEFAULT_HUB_PORT} unless another was chosen, or the next free one)
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export const STOP_USAGE = `tavi stop [options]

Stop what \`tavi start\` started. It starts again at the next login, if that was
chosen, or with \`tavi start\`.

Options:
  --no-login            Nor start at the next login
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export function parseStart(argv: readonly string[]): ParsedCommand {
  const args = parseFlags(argv, {
    usage: START_USAGE,
    valued: ["--port", "--data-dir"],
    switches: ["--login", "--no-login", "--print-url"],
    unknown: (name) => `start does not accept ${name}`,
    switchValue: (name) => `${name} takes no value`,
    positional: (token) => `start takes no arguments; got ${token}`,
  });
  if (args === "help") return { command: "help", usage: START_USAGE };
  const { flags, switches } = args;
  const login = switches.has("--login");
  if (login && switches.has("--no-login")) throw new UsageError("--login and --no-login say opposite things", START_USAGE);
  const given = flags.get("--port");
  const port =
    given === undefined
      ? undefined
      : integerFlag(given, { min: 1024, max: 65_535 }, "--port must be a port number, 1024-65535", START_USAGE);
  return {
    command: "start",
    start: {
      printUrl: switches.has("--print-url"),
      ...(login || switches.has("--no-login") ? { login } : {}),
      ...(port === undefined ? {} : { port }),
      ...dataDirectoryFlag(flags),
    },
  };
}

export function parseStop(argv: readonly string[]): ParsedCommand {
  const args = parseFlags(argv, {
    usage: STOP_USAGE,
    valued: ["--data-dir"],
    switches: ["--no-login"],
    unknown: (name) => `stop does not accept ${name}`,
    switchValue: (name) => `${name} takes no value`,
    positional: (token) => `stop takes no arguments; got ${token}`,
  });
  if (args === "help") return { command: "help", usage: STOP_USAGE };
  return { command: "stop", stop: { forget: args.switches.has("--no-login"), ...dataDirectoryFlag(args.flags) } };
}
