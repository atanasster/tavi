import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const MATTER_USAGE = `tavi matter serve [options]

The server for your home's lights, plugs, switches and sensors that speak
Matter: the Open Home Foundation's, run beside \`tavi serve\`. Tavi starts it by
itself once you add the first of them (\`tavi home add\`). It keeps their keys
in the data directory, and answers Tavi alone, on this computer.

Options:
  --offline             Ask nothing of the internet. A thing that is newer than
                        this server may then be refused, as nobody can say
                        that its maker made it
  --log                 Say what it does, and not only what goes wrong
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export interface MatterCommandOptions {
  readonly isOffline?: true;
  readonly isLoud?: true;
  readonly dataDirectory?: string;
}

export function parseMatter(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: MATTER_USAGE };
  if (action !== "serve") throw new UsageError("matter takes one action, serve", MATTER_USAGE);
  const args = parseFlags(rest, {
    usage: MATTER_USAGE,
    valued: ["--data-dir"],
    switches: ["--offline", "--log"],
    unknown: (name) => `matter serve does not accept ${name}`,
    positional: (token) => `matter serve takes no arguments; got ${token}`,
  });
  if (args === "help") return { command: "help", usage: MATTER_USAGE };
  const { flags, switches } = args;
  return {
    command: "matter",
    matter: {
      ...(switches.has("--offline") ? { isOffline: true } : {}),
      ...(switches.has("--log") ? { isLoud: true } : {}),
      ...dataDirectoryFlag(flags),
    },
  };
}
