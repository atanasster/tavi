import { dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

export interface UninstallCommandOptions {
  /** `--yes`: without asking. */
  readonly yes: boolean;
  /** `--delete-data`: the data too. */
  readonly deleteData: boolean;
  readonly dataDirectory?: string;
}

export const UNINSTALL_USAGE = `tavi uninstall [options]

Remove Tavi from this computer: the program with its Node.js and its browser,
the services that start it, the \`tavi\` command and the PATH line the installer
added. Your data (chats, memory, settings, files) stays, and a later install
finds it again. For a Tavi that the installer put here.

Options:
  --yes                 Do it without asking
  --delete-data         Delete your data too. It cannot be brought back:
                        \`tavi backup\` makes a copy first
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export function parseUninstall(argv: readonly string[]): ParsedCommand {
  const args = parseFlags(argv, {
    usage: UNINSTALL_USAGE,
    valued: ["--data-dir"],
    switches: ["--yes", "--delete-data"],
    unknown: (name) => `uninstall does not accept ${name}`,
    switchValue: (name) => `${name} takes no value`,
    positional: (token) => `uninstall takes no arguments; got ${token}`,
  });
  if (args === "help") return { command: "help", usage: UNINSTALL_USAGE };
  const { flags, switches } = args;
  return {
    command: "uninstall",
    uninstall: { yes: switches.has("--yes"), deleteData: switches.has("--delete-data"), ...dataDirectoryFlag(flags) },
  };
}
