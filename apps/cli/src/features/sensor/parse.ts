import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/** `tavi sensor review|report`: what the owner's sensors learned, and telling the owner something yourself. */
const SENSOR_ACTIONS = ["review", "report"] as const;
type SensorAction = (typeof SENSOR_ACTIONS)[number];

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const SENSOR_USAGE = `tavi sensor <action> [options]

What Tavi's sensors learned, and telling Tavi yourself what they cannot see.

Actions:
  review                     What the decision model learned from the times
                             you let a greeting, a goodbye, a wave's answer
                             or a doorbell stand or stopped it (sensor.learn
                             on), as plain statements, numbered, such as
                             "Greets you less often before 09:00". Accepting
                             one keeps it as it is; resetting one forgets it,
                             and only what happens after is learned from
                             again. Run it on the device
  report <kind> <on|off>     Tell the running owner something of you from your
                             own automation, such as a Shortcut that runs when
                             a Focus starts: os.focus (Do Not Disturb or a
                             Focus), os.mic (a call) or os.meeting. It holds
                             until you report it off (twelve hours at most),
                             and starts nothing

Options:
  --accept <n|all>           (review) Accept the statement numbered n, or all
  --reset <n|all>            (review) Reset the statement numbered n, or all
  --device-dir <path>        The device folder (default: TAVI_DEVICE_DIR, else
                             <data-dir>/device)
  --format <text|json>       Output format (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help
`;

/** The kinds `report` takes: those a person's own automation may report (`REPORTABLE_SENSOR_KINDS`). */
export const SENSOR_REPORT_KINDS = ["os.focus", "os.mic", "os.meeting"] as const;
export type SensorReportKind = (typeof SENSOR_REPORT_KINDS)[number];

/** A statement's number, from 1, or every statement. */
export type SensorPick = number | "all";

export interface SensorCliOptions {
  readonly action: SensorAction;
  /** (report) The kind reported, and whether it is on. */
  readonly kind?: SensorReportKind;
  readonly on?: boolean;
  readonly deviceDirectory?: string;
  readonly accept?: SensorPick;
  readonly reset?: SensorPick;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

const pickOf = (flag: string, value: string | undefined): SensorPick | undefined => {
  if (value === undefined) return undefined;
  if (value === "all") return "all";
  if (!/^[1-9]\d{0,2}$/.test(value)) throw new UsageError(`${flag} must be a statement's number or all`, SENSOR_USAGE);
  return Number(value);
};

export function parseSensor(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: SENSOR_USAGE };
  if (action === undefined) throw new UsageError(`sensor needs an action; expected one of ${SENSOR_ACTIONS.join(", ")}`, SENSOR_USAGE);
  if (!(SENSOR_ACTIONS as readonly string[]).includes(action))
    throw new UsageError(`Unknown sensor action ${JSON.stringify(action)}; expected ${SENSOR_ACTIONS.join(", ")}`, SENSOR_USAGE);
  const args = parseFlags(rest, {
    usage: SENSOR_USAGE,
    valued: action === "review" ? ["--accept", "--reset", "--device-dir", "--format", "--data-dir"] : ["--format", "--data-dir"],
    switches: [],
    unknown: (name) => `sensor ${action} does not accept ${name}`,
    positional: (token, taken) =>
      action !== "report"
        ? `sensor ${action} takes no positional arguments`
        : taken.length === 0
          ? (SENSOR_REPORT_KINDS as readonly string[]).includes(token)
            ? undefined
            : `sensor report takes one of ${SENSOR_REPORT_KINDS.join(", ")}, received ${JSON.stringify(token)}`
          : taken.length === 1
            ? token === "on" || token === "off"
              ? undefined
              : `sensor report takes on or off, received ${JSON.stringify(token)}`
            : "sensor report takes a kind and on or off",
  });
  if (args === "help") return { command: "help", usage: SENSOR_USAGE };
  const { flags, positionals } = args;
  if (action === "report" && positionals.length !== 2)
    throw new UsageError("sensor report needs a kind and on or off, such as: tavi sensor report os.focus on", SENSOR_USAGE);
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", SENSOR_USAGE);
  const accept = pickOf("--accept", flags.get("--accept"));
  const reset = pickOf("--reset", flags.get("--reset"));
  if (accept !== undefined && reset !== undefined) throw new UsageError("--accept and --reset go one at a time", SENSOR_USAGE);
  return {
    command: "sensor",
    sensor: {
      action: action as SensorAction,
      ...(action === "report" ? { kind: positionals[0] as SensorReportKind, on: positionals[1] === "on" } : {}),
      ...definedOnly({ deviceDirectory: flags.get("--device-dir"), accept, reset, format: format as "text" | "json" | undefined }),
      ...dataDirectoryFlag(flags),
    },
  };
}
