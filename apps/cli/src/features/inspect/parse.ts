import { INSPECT_EVENT_KINDS, type InspectEventKind } from "@tavi/contracts";

import { UsageError, dataDirectoryFlag, integerFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

/** `tavi inspect [snapshot]`. */
export interface InspectCommandOptions {
  /** `watch` follows the feed until stopped; `snapshot` prints what can be read without having watched. */
  readonly action: "watch" | "snapshot";
  readonly taskId?: string;
  readonly kinds?: readonly InspectEventKind[];
  /** Stop after this many events (`watch`). */
  readonly count?: number;
  readonly format: "text" | "json";
  readonly dataDirectory?: string;
}

export const INSPECT_USAGE = `tavi inspect [snapshot] [options]

Follow what the running owner does, as ids and numbers: each run as it opens,
what each model call was given and what it cost, the memory a turn used and
proposed, label changes, heartbeat ticks, routine runs and the device's
decisions and load. Never the words of a prompt, a reply, a memory or a tool's
input or output: look a record up with \`tavi memory get <id>\`.

It attaches to the owner (\`tavi serve\`) on this computer, or on the one
\`tavi remote connect\` reaches; with no owner running there is nothing to watch.

  tavi inspect               Follow the feed until Ctrl-C
  tavi inspect snapshot      Print what can be read now without having watched

Options:
  --task <id>                Only events of this task
  --kinds <a,b,…>            Only these kinds (${INSPECT_EVENT_KINDS.join(", ")})
  --count <n>                Stop after n events
  --format <text|json>       One line per event, as words or as a JSON object (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help
`;

/** Parse `tavi inspect`. */
export function parseInspect(argv: readonly string[]): ParsedCommand {
  const args = parseFlags(argv, {
    usage: INSPECT_USAGE,
    valued: ["--task", "--kinds", "--count", "--format", "--data-dir"],
    unknown: (name) => `inspect does not accept ${name}`,
  });
  if (args === "help") return { command: "help", usage: INSPECT_USAGE };
  const { flags, positionals } = args;
  const [action = "watch", ...extra] = positionals;
  if ((action !== "watch" && action !== "snapshot") || extra.length > 0)
    throw new UsageError(`Unexpected argument ${JSON.stringify(extra[0] ?? action)} for inspect`, INSPECT_USAGE);
  const format = flags.get("--format") ?? "text";
  if (format !== "text" && format !== "json")
    throw new UsageError(`--format must be "text" or "json", received ${JSON.stringify(format)}`, INSPECT_USAGE);
  const kindsRaw = flags.get("--kinds");
  const kinds = kindsRaw?.split(",").map((kind) => kind.trim());
  const unknownKind = kinds?.find((kind) => !(INSPECT_EVENT_KINDS as readonly string[]).includes(kind));
  if (unknownKind !== undefined)
    throw new UsageError(`--kinds names no event ${JSON.stringify(unknownKind)}; one of ${INSPECT_EVENT_KINDS.join(", ")}`, INSPECT_USAGE);
  const countRaw = flags.get("--count");
  const count =
    countRaw === undefined
      ? undefined
      : integerFlag(countRaw, { min: 1 }, `--count must be a positive integer (received ${JSON.stringify(countRaw)})`, INSPECT_USAGE);
  const taskId = flags.get("--task");
  if (action === "snapshot" && (kinds !== undefined || count !== undefined))
    throw new UsageError("inspect snapshot takes no --kinds or --count", INSPECT_USAGE);
  return {
    command: "inspect",
    inspect: {
      action,
      format,
      ...(taskId === undefined ? {} : { taskId }),
      ...(kinds === undefined ? {} : { kinds: [...new Set(kinds)] as InspectEventKind[] }),
      ...(count === undefined ? {} : { count }),
      ...dataDirectoryFlag(flags),
    },
  };
}
