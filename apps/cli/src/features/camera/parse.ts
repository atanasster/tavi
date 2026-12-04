import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/** `tavi camera add|list|remove`: the home's own cameras `camera.look` may look through, each listed by hand. */
const CAMERA_ACTIONS = ["add", "list", "remove"] as const;
type CameraAction = (typeof CAMERA_ACTIONS)[number];
/** The systems a camera is listed from. */
const CAMERA_SOURCES = ["home-assistant"] as const;

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const CAMERA_USAGE = `tavi camera <action> [options]

The home's own cameras Tavi may look through when you ask, each one listed
by hand: nothing is found or added on its own. A picture is taken only when
asked, kept in memory only and shown only to a model on a local connection.

Actions:
  add home-assistant         List a Home Assistant camera, through the
                             connection tavi sensor source add home-assistant
                             made, under the name you call it by
  list                       The cameras listed, by name
  remove <name>              Take a camera off the list

Options:
  --entity <id>              (add) The camera entity, such as
                             camera.front_door
  --name <name>              (add) What you call it, such as "front door"
  --format <text|json>       Output format (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help
`;

export interface CameraCliOptions {
  readonly action: CameraAction;
  readonly entity?: string;
  readonly name?: string;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

export function parseCamera(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: CAMERA_USAGE };
  if (action === undefined || !(CAMERA_ACTIONS as readonly string[]).includes(action))
    throw new UsageError(`camera takes ${CAMERA_ACTIONS.join(", ")}`, CAMERA_USAGE);
  const args = parseFlags(rest, {
    usage: CAMERA_USAGE,
    valued: action === "add" ? ["--entity", "--name", "--format", "--data-dir"] : ["--format", "--data-dir"],
    switches: [],
    unknown: (name) => `camera ${action} does not accept ${name}`,
    positional: (token, taken) =>
      action === "list"
        ? "camera list takes no positional arguments"
        : taken.length > 0
          ? `camera ${action} takes one ${action === "add" ? "system" : "name"}`
          : action === "add" && !(CAMERA_SOURCES as readonly string[]).includes(token)
            ? `camera add takes ${CAMERA_SOURCES.join(", ")}, received ${JSON.stringify(token)}`
            : undefined,
  });
  if (args === "help") return { command: "help", usage: CAMERA_USAGE };
  const { flags, positionals } = args;
  if (action === "add" && (positionals.length !== 1 || !flags.has("--entity") || !flags.has("--name")))
    throw new UsageError(
      'camera add needs the system, --entity and --name, such as: tavi camera add home-assistant --entity camera.front_door --name "front door"',
      CAMERA_USAGE,
    );
  if (action === "remove" && positionals.length !== 1)
    throw new UsageError('camera remove needs the camera\'s name, such as: tavi camera remove "front door"', CAMERA_USAGE);
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", CAMERA_USAGE);
  return {
    command: "camera",
    camera: {
      action: action as CameraAction,
      ...definedOnly({
        entity: flags.get("--entity"),
        name: action === "remove" ? positionals[0] : flags.get("--name"),
        format: format as "text" | "json" | undefined,
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}
