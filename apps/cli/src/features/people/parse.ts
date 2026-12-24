import { OPERATOR_NAME_MAX, PersonNameSchema } from "@tavi/contracts";

import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

export const PEOPLE_USAGE = `tavi people <action> [options]

The people who sign in to this Tavi (tavi hub).

Actions:
  password <name>       Give someone a new password, your own included, when
                        it was forgotten; it signs them out on every device

Options:
  --password-stdin      Read the password from standard input, one line
  --format <text|json>  Output format (default: text)
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export interface PeopleCommandOptions {
  readonly action: "password";
  readonly name: string;
  readonly passwordStdin: boolean;
  readonly format: "text" | "json";
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

export function parsePeople(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: PEOPLE_USAGE };
  if (action !== "password") {
    const said = action === undefined ? "people needs an action" : `Unknown people action ${JSON.stringify(action)}`;
    throw new UsageError(`${said}; expected password`, PEOPLE_USAGE);
  }
  const args = parseFlags(rest, {
    usage: PEOPLE_USAGE,
    valued: ["--format", "--data-dir"],
    switches: ["--password-stdin"],
    unknown: (flag) => `people password does not accept ${flag}`,
  });
  if (args === "help") return { command: "help", usage: PEOPLE_USAGE };
  const [name, ...more] = args.positionals;
  if (name === undefined || more.length > 0) throw new UsageError("people password needs one name; quote a name with spaces", PEOPLE_USAGE);
  if (!PersonNameSchema.safeParse(name).success)
    throw new UsageError(`a name has up to ${String(OPERATOR_NAME_MAX)} characters, on one line`, PEOPLE_USAGE);
  return {
    command: "people",
    people: {
      action,
      name,
      passwordStdin: args.switches.has("--password-stdin"),
      format: args.flags.get("--format") === "json" ? "json" : "text",
      ...dataDirectoryFlag(args.flags),
    },
  };
}
