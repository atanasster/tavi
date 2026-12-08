import { DEFAULT_HOME_ASSISTANT_TOKEN_REF, SENSOR_SOURCE_ADAPTERS, type SensorSourceAdapter } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/**
 * `tavi sensor review|report|source`: what the owner's sensors learned, telling the owner something yourself, and
 * the home systems it reads.
 */
const SENSOR_ACTIONS = ["review", "report", "source"] as const;
type SensorAction = (typeof SENSOR_ACTIONS)[number];

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const SENSOR_USAGE = `tavi sensor <action> [options]

What Tavi's sensors learned, telling Tavi yourself what they cannot see, and
the home systems it reads sensors from.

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
  source add home-assistant  Read the entities you list from Home Assistant:
                             presence, doors and windows, smoke, CO and water
                             alarms, readings, buttons and doorbells. Store a
                             long-lived access token first with tavi
                             credentials set ${DEFAULT_HOME_ASSISTANT_TOKEN_REF} --file <path>.
                             Adding it again replaces the entities
  source add mqtt            Read the entities you list from an MQTT broker
                             that carries Home Assistant's discovery messages,
                             such as Zigbee2MQTT's, with no Home Assistant
  source add matter          Read the Matter endpoints you list from a
                             matterjs-server you run, with no Home Assistant
  source list                The home systems read, with their entities
  source remove <system>     Stop reading home-assistant, mqtt or matter

Options:
  --accept <n|all>           (review) Accept the statement numbered n, or all
  --reset <n|all>            (review) Reset the statement numbered n, or all
  --relearn                  (review) Learn again from the decision log now,
                             in this command, with no owner needed: the new
                             lessons replace the ones in use only when a
                             replay of the log scores them better (or as
                             well, moving less). Prints both scores and
                             whether they were adopted
  --dry-run                  (review --relearn) Score, and adopt nothing
  --adopt <file>             (review --relearn) Judge the shifts in <file> (a
                             learned file, or its shifts alone) in place of
                             what the log teaches, and take them if the replay
                             scores them no worse; a shift for an alarm is
                             refused
  --url <address>            (source add) Home Assistant's address, such as
                             http://homeassistant.local:8123, or the broker's,
                             such as mqtt://192.168.1.20:1883 or mqtts://…, or
                             the Matter server's, such as ws://127.0.0.1:5580/ws
  --entity <id>              (source add) An entity to read, such as
                             binary_sensor.front_door, or for matter an
                             endpoint, <node id>/<endpoint> such as 4/1;
                             repeat it for more
  --token-ref <ref>          (source add home-assistant) The credential
                             holding the token (default:
                             ${DEFAULT_HOME_ASSISTANT_TOKEN_REF})
  --username <name>          (source add mqtt) The broker's user name
  --password-ref <ref>       (source add mqtt) The credential holding the
                             broker's password; without it, none is sent
  --discovery-prefix <p>     (source add mqtt) Where the discovery messages
                             are (default: homeassistant)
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

/** What `source` does. */
const SENSOR_SOURCE_VERBS = ["add", "list", "remove"] as const;
type SensorSourceVerb = (typeof SENSOR_SOURCE_VERBS)[number];

export interface SensorCliOptions {
  readonly action: SensorAction;
  /** (source) What to do, to which adapter, and (add) with what. */
  readonly sourceVerb?: SensorSourceVerb;
  readonly adapter?: SensorSourceAdapter;
  readonly url?: string;
  readonly entities?: readonly string[];
  readonly tokenRef?: string;
  readonly username?: string;
  readonly passwordRef?: string;
  readonly discoveryPrefix?: string;
  /** (report) The kind reported, and whether it is on. */
  readonly kind?: SensorReportKind;
  readonly on?: boolean;
  readonly deviceDirectory?: string;
  readonly accept?: SensorPick;
  readonly reset?: SensorPick;
  /** (review) Learn again now, in this command; with `dryRun`, adopt nothing; with `adopt`, judge that file's shifts. */
  readonly relearn?: true;
  readonly dryRun?: true;
  readonly adopt?: string;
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
  if (action === "source") return parseSource(rest);
  const args = parseFlags(rest, {
    usage: SENSOR_USAGE,
    valued: action === "review" ? ["--accept", "--reset", "--adopt", "--device-dir", "--format", "--data-dir"] : ["--format", "--data-dir"],
    switches: action === "review" ? ["--relearn", "--dry-run"] : [],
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
  const { flags, positionals, switches } = args;
  if (action === "report" && positionals.length !== 2)
    throw new UsageError("sensor report needs a kind and on or off, such as: tavi sensor report os.focus on", SENSOR_USAGE);
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", SENSOR_USAGE);
  const accept = pickOf("--accept", flags.get("--accept"));
  const reset = pickOf("--reset", flags.get("--reset"));
  if (accept !== undefined && reset !== undefined) throw new UsageError("--accept and --reset go one at a time", SENSOR_USAGE);
  const relearn = switches.has("--relearn");
  const dryRun = switches.has("--dry-run");
  const adopt = flags.get("--adopt");
  if (relearn && (accept !== undefined || reset !== undefined))
    throw new UsageError("--relearn goes apart from --accept and --reset", SENSOR_USAGE);
  if (!relearn && (dryRun || adopt !== undefined)) throw new UsageError("--dry-run and --adopt go with --relearn", SENSOR_USAGE);
  return {
    command: "sensor",
    sensor: {
      action: action as SensorAction,
      ...(action === "report" ? { kind: positionals[0] as SensorReportKind, on: positionals[1] === "on" } : {}),
      ...definedOnly({
        deviceDirectory: flags.get("--device-dir"),
        accept,
        reset,
        relearn: relearn ? (true as const) : undefined,
        dryRun: dryRun ? (true as const) : undefined,
        adopt,
        format: format as "text" | "json" | undefined,
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}

/** `tavi sensor source add|list|remove [adapter]`. */
function parseSource(argv: readonly string[]): ParsedCommand {
  const [verb, ...rest] = argv;
  if (verb === "-h" || verb === "--help") return { command: "help", usage: SENSOR_USAGE };
  if (verb === undefined || !(SENSOR_SOURCE_VERBS as readonly string[]).includes(verb))
    throw new UsageError(`sensor source takes ${SENSOR_SOURCE_VERBS.join(", ")}`, SENSOR_USAGE);
  const adds = verb === "add";
  const args = parseFlags(rest, {
    usage: SENSOR_USAGE,
    valued: adds
      ? ["--url", "--entity", "--token-ref", "--username", "--password-ref", "--discovery-prefix", "--format", "--data-dir"]
      : ["--format", "--data-dir"],
    lists: ["--entity"],
    switches: [],
    unknown: (name) => `sensor source ${verb} does not accept ${name}`,
    positional: (token, taken) =>
      verb === "list"
        ? "sensor source list takes no positional arguments"
        : taken.length > 0
          ? `sensor source ${verb} takes one home system`
          : (SENSOR_SOURCE_ADAPTERS as readonly string[]).includes(token)
            ? undefined
            : `sensor source ${verb} takes ${SENSOR_SOURCE_ADAPTERS.join(", ")}, received ${JSON.stringify(token)}`,
  });
  if (args === "help") return { command: "help", usage: SENSOR_USAGE };
  const { flags, positionals, lists } = args;
  if (verb !== "list" && positionals.length !== 1)
    throw new UsageError(`sensor source ${verb} needs the home system, such as: tavi sensor source ${verb} home-assistant`, SENSOR_USAGE);
  const entities = lists.get("--entity") ?? [];
  const url = flags.get("--url");
  if (adds && (url === undefined || entities.length === 0))
    throw new UsageError(
      "sensor source add needs --url and at least one --entity, such as: tavi sensor source add home-assistant --url http://homeassistant.local:8123 --entity binary_sensor.front_door",
      SENSOR_USAGE,
    );
  const mqttOnly = ["--username", "--password-ref", "--discovery-prefix"].find((flag) => flags.has(flag));
  if (positionals[0] !== "mqtt" && mqttOnly !== undefined) throw new UsageError(`${mqttOnly} is for sensor source add mqtt`, SENSOR_USAGE);
  if (positionals[0] === "mqtt" && flags.has("--token-ref"))
    throw new UsageError("--token-ref is for sensor source add home-assistant; an MQTT broker takes --password-ref", SENSOR_USAGE);
  if (positionals[0] === "matter" && flags.has("--token-ref"))
    throw new UsageError("--token-ref is for sensor source add home-assistant; a Matter server takes no credential", SENSOR_USAGE);
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", SENSOR_USAGE);
  return {
    command: "sensor",
    sensor: {
      action: "source",
      sourceVerb: verb as SensorSourceVerb,
      ...(positionals[0] === undefined ? {} : { adapter: positionals[0] as SensorSourceAdapter }),
      ...(adds && positionals[0] === "home-assistant" ? { tokenRef: flags.get("--token-ref") ?? DEFAULT_HOME_ASSISTANT_TOKEN_REF } : {}),
      ...(adds ? { entities } : {}),
      ...definedOnly({
        url,
        username: flags.get("--username"),
        passwordRef: flags.get("--password-ref"),
        discoveryPrefix: flags.get("--discovery-prefix"),
        format: format as "text" | "json" | undefined,
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}
