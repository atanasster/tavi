import { DisplayScreenNameSchema } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/** `tavi display pair|list|remove|set`: the screens on the LAN that show the device, a tablet's page or a Wi-Fi board. */
const DISPLAY_ACTIONS = ["pair", "list", "remove", "set"] as const;
type DisplayCliAction = (typeof DISPLAY_ACTIONS)[number];

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const DISPLAY_USAGE = `tavi display <action> [options]

Screens on your network that show the device: a tablet's page or a Wi-Fi
board, on the web canvas's address (tavi device ui --listen). Each is paired
once with a code and may then wake the device, stop it and answer a question
it was asked, never an approval. It shows the face and the state; captions
and cards only once you turn them on for it, and never your own words.

Actions:
  pair <name>                A one-time code for a screen of this name, for
                             ten minutes: type it on the screen. Paired
                             again, its old pairing stops working
  list                       The screens paired, and which are attached now
  remove <name>              Unpair a screen: it is let go at once
  set <name>                 What a screen shows beside the face and state

Options:
  --captions <on|off>        (set) The agent's words as it speaks them
  --cards <on|off>           (set) A question's choices and a message
  --format <text|json>       Output format (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help
`;

export interface DisplayCliOptions {
  readonly action: DisplayCliAction;
  readonly name?: string;
  readonly captions?: boolean;
  readonly cards?: boolean;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

const onOff = (flag: string, value: string | undefined): boolean | undefined => {
  if (value === undefined) return undefined;
  if (value === "on") return true;
  if (value === "off") return false;
  throw new UsageError(`${flag} must be on or off`, DISPLAY_USAGE);
};

export function parseDisplay(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: DISPLAY_USAGE };
  if (action === undefined || !(DISPLAY_ACTIONS as readonly string[]).includes(action))
    throw new UsageError(`display takes ${DISPLAY_ACTIONS.join(", ")}`, DISPLAY_USAGE);
  const args = parseFlags(rest, {
    usage: DISPLAY_USAGE,
    valued: action === "set" ? ["--captions", "--cards", "--format", "--data-dir"] : ["--format", "--data-dir"],
    switches: [],
    unknown: (name) => `display ${action} does not accept ${name}`,
    positional: (_token, taken) =>
      action === "list" ? "display list takes no positional arguments" : taken.length > 0 ? `display ${action} takes one name` : undefined,
  });
  if (args === "help") return { command: "help", usage: DISPLAY_USAGE };
  const { flags, positionals } = args;
  const name = positionals[0];
  if (action !== "list") {
    if (name === undefined)
      throw new UsageError(`display ${action} needs the screen's name, such as: tavi display ${action} kitchen`, DISPLAY_USAGE);
    if (!DisplayScreenNameSchema.safeParse(name).success)
      throw new UsageError(
        `${JSON.stringify(name)} is not a screen's name: lowercase letters, digits and dashes, at most 32`,
        DISPLAY_USAGE,
      );
  }
  const captions = onOff("--captions", flags.get("--captions"));
  const cards = onOff("--cards", flags.get("--cards"));
  if (action === "set" && captions === undefined && cards === undefined)
    throw new UsageError("display set needs --captions or --cards", DISPLAY_USAGE);
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", DISPLAY_USAGE);
  return {
    command: "display",
    display: {
      action: action as DisplayCliAction,
      ...definedOnly({ name, captions, cards, format: format as "text" | "json" | undefined }),
      ...dataDirectoryFlag(flags),
    },
  };
}
