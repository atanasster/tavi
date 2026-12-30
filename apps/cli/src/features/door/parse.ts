import { DEFAULT_DOOR_PORT, HubListenSchema, type HubListen } from "@tavi/contracts";
import { csvList, definedOnly } from "@tavi/contracts/util";

import { UsageError, dataDirectoryFlag, integerFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

const DOOR_ACTIONS = ["on", "off", "status", "name", "root", "renew", "serve"] as const;
/** `speech` is `tavi setup speech`: what the door hears and speaks with. */
type DoorAction = (typeof DOOR_ACTIONS)[number] | "speech";

export const DOOR_USAGE = `tavi door <action> [options]

Let the home's own boards and sensors reach Tavi over your network. Off, which
is how Tavi starts, nothing listens for them. On, \`tavi door serve\`, a process
beside \`tavi serve\`, listens at this computer's addresses on the home network
over TLS, with a certificate made on this computer.

Actions:
  on                    Turn it on, here at the computer Tavi runs on
  off                   Stop listening, and let every board go
  status                Whether it is on, and where it listens now
  name [<name>]         What a new device lists this Tavi as when it looks for one
                        near it: up to 32 bytes that everybody on the network
                        can read. "Tavi" and four signs until you choose
  root                  Print the certificate a board is given at setup, the
                        only one it trusts (PEM)
  renew                 Make a new certificate and give it to the boards that
                        can take one; with --finish it takes the old one's
                        place, once they all trust it
  serve                 Listen while it is on, until stopped (its unit:
                        \`tavi service unit --door\`)

Options:
  --listen <list>       on: "auto" for every address this computer has on a
                        home network (default), or the ones named, separated
                        by commas
  --port <n>            on: the port there, 1024-65535 (default: ${String(DEFAULT_DOOR_PORT)})
  --default             name: the one it had before you chose
  --finish              renew: put the new certificate in force
  --force               renew --finish: also while some board does not trust it,
                        which then has to be set up again
  --windowless          serve, Windows only: run with no console window, as the
                        logon task does
  --format <text|json>  Output format, of all but serve (default: text)
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export interface DoorCommandOptions {
  readonly action: DoorAction;
  readonly listen?: HubListen;
  readonly port?: number;
  readonly windowless?: boolean;
  /** `name`: the one to take, or null for the one made of its id. */
  readonly name?: string | null;
  readonly finish?: true;
  readonly force?: true;
  /** `speech`: a list of models in place of Tavi's own, and whether to fetch them. */
  readonly list?: string;
  readonly yes?: boolean;
  /** `speech`: the voices alone. */
  readonly voices?: boolean;
  readonly format: "text" | "json";
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

const SWITCHES: Partial<Record<DoorAction, readonly string[]>> = {
  serve: ["--windowless"],
  renew: ["--finish", "--force"],
  name: ["--default"],
};

export function parseDoor(argv: readonly string[]): ParsedCommand {
  const [typed, ...rest] = argv;
  if (typed === "-h" || typed === "--help") return { command: "help", usage: DOOR_USAGE };
  const action = DOOR_ACTIONS.find((one) => one === typed);
  if (action === undefined) {
    const said = typed === undefined ? "door needs an action" : `Unknown door action ${JSON.stringify(typed)}`;
    throw new UsageError(`${said}; expected one of ${DOOR_ACTIONS.join(", ")}`, DOOR_USAGE);
  }
  const args = parseFlags(rest, {
    usage: DOOR_USAGE,
    valued: [...(action === "on" ? ["--listen", "--port"] : []), ...(action === "serve" ? [] : ["--format"]), "--data-dir"],
    switches: SWITCHES[action] ?? [],
    unknown: (name) => `door ${action} does not accept ${name}`,
    positional: (token, before) =>
      action !== "name"
        ? `door ${action} takes no arguments; got ${token}`
        : before.length > 0
          ? "door name takes one name: put quotes around one with a space in it"
          : undefined,
  });
  if (args === "help") return { command: "help", usage: DOOR_USAGE };
  const { flags, switches, positionals } = args;
  const [name] = positionals;
  if (switches.has("--default") && name !== undefined) throw new UsageError("--default goes with no name", DOOR_USAGE);
  if (switches.has("--force") && !switches.has("--finish")) throw new UsageError("--force goes with --finish", DOOR_USAGE);
  const listen = flags.get("--listen");
  const port = flags.get("--port");
  return {
    command: "door",
    door: {
      action,
      format: flags.get("--format") === "json" ? "json" : "text",
      ...definedOnly({
        listen: listen === undefined ? undefined : listenOf(listen),
        // Below 1024 an ordinary account may not listen.
        port:
          port === undefined
            ? undefined
            : integerFlag(port, { min: 1024, max: 65_535 }, "--port must be a port number from 1024 to 65535", DOOR_USAGE),
        name: switches.has("--default") ? null : name,
        windowless: switches.has("--windowless") || undefined,
        finish: switches.has("--finish") || undefined,
        force: switches.has("--force") || undefined,
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}

function listenOf(given: string): HubListen {
  const listen = HubListenSchema.safeParse(given === "auto" ? given : csvList(given));
  if (!listen.success) throw new UsageError("--listen must be auto, or addresses of this computer separated by commas", DOOR_USAGE);
  return listen.data;
}
