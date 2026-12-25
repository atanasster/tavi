import { DEFAULT_HUB_PORT, HubListenSchema, OPERATOR_NAME_MAX, PersonNameSchema, type HubListen } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { UsageError, dataDirectoryFlag, integerFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

const HUB_ACTIONS = ["on", "off", "status", "url", "tailscale"] as const;
type HubAction = (typeof HUB_ACTIONS)[number];

export const HUB_USAGE = `tavi hub <action> [options]

Use Tavi from the other computers, phones and tablets of your home. With the
hub on, \`tavi ui\` also answers at this computer's addresses on the home
network, and each person signs in there with a name and a password. Off, which
is how Tavi starts, it opens on this computer only.

The pages are plain http on your network: anyone who can watch its traffic can
read them. Turn it on only on a network you trust.

Actions:
  on                    Turn it on; asks your name and a password the first time
  off                   Close every network address and sign everybody out
                        (accounts and their data stay)
  status                Whether it is on, and which addresses answer now
  url                   Print one address to open on another device
  tailscale on|off      Also answer at this computer's Tailscale name, over
                        https: away from home too, and with the microphone and
                        the camera. Tailscale has to be installed and signed in
                        here, and on each device that opens it

Options:
  --name <name>         on: the name you sign in with
  --home <name>         on: what you call your home; the sign-in page shows it
  --password-stdin      on: read your password from standard input, one line
  --listen <list>       on: "auto" for every address this computer has on a
                        home network (default), or the ones named, separated
                        by commas
  --port <n>            on: the port there (default: ${String(DEFAULT_HUB_PORT)})
  --format <text|json>  Output format (default: text)
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export interface HubCommandOptions {
  readonly action: HubAction;
  /** `tailscale`: on, or off. */
  readonly tailscale?: boolean;
  readonly name?: string;
  readonly home?: string;
  readonly passwordStdin: boolean;
  readonly listen?: HubListen;
  readonly port?: number;
  readonly format: "text" | "json";
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

export function parseHub(argv: readonly string[]): ParsedCommand {
  const [typed, ...rest] = argv;
  if (typed === "-h" || typed === "--help") return { command: "help", usage: HUB_USAGE };
  const action = HUB_ACTIONS.find((one) => one === typed);
  if (action === undefined) {
    const said = typed === undefined ? "hub needs an action" : `Unknown hub action ${JSON.stringify(typed)}`;
    throw new UsageError(`${said}; expected one of ${HUB_ACTIONS.join(", ")}`, HUB_USAGE);
  }
  const turnsOn = action === "on";
  const [switched, ...afterSwitch] = rest;
  const tailscale = action !== "tailscale" || switched === undefined ? undefined : { on: true, off: false }[switched];
  if (action === "tailscale" && tailscale === undefined) {
    if (switched === "-h" || switched === "--help") return { command: "help", usage: HUB_USAGE };
    throw new UsageError("hub tailscale needs on or off", HUB_USAGE);
  }
  const args = parseFlags(tailscale === undefined ? rest : afterSwitch, {
    usage: HUB_USAGE,
    valued: [...(turnsOn ? ["--name", "--home", "--listen", "--port"] : []), "--format", "--data-dir"],
    switches: turnsOn ? ["--password-stdin"] : [],
    unknown: (name) => `hub ${action} does not accept ${name}`,
    positional: (token) => `hub ${action} takes no arguments; got ${token}`,
  });
  if (args === "help") return { command: "help", usage: HUB_USAGE };
  const { flags } = args;
  const name = nameOf("--name", flags);
  const home = nameOf("--home", flags);
  const port = flags.get("--port");
  return {
    command: "hub",
    hub: {
      action,
      passwordStdin: args.switches.has("--password-stdin"),
      format: flags.get("--format") === "json" ? "json" : "text",
      ...definedOnly({
        tailscale,
        name,
        home,
        listen: listenOf(flags.get("--listen")),
        port: port === undefined ? undefined : integerFlag(port, { min: 1, max: 65_535 }, "--port must be a port number", HUB_USAGE),
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}

function nameOf(flag: string, flags: ReadonlyMap<string, string>): string | undefined {
  const name = flags.get(flag);
  if (name !== undefined && !PersonNameSchema.safeParse(name).success)
    throw new UsageError(`${flag} must be a name of up to ${String(OPERATOR_NAME_MAX)} characters, on one line`, HUB_USAGE);
  return name;
}

function listenOf(given: string | undefined): HubListen | undefined {
  if (given === undefined) return undefined;
  const listen = HubListenSchema.safeParse(given === "auto" ? "auto" : given.split(",").map((address) => address.trim()));
  if (!listen.success) throw new UsageError("--listen must be auto, or addresses of this computer separated by commas", HUB_USAGE);
  return listen.data;
}
