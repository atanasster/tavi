import {
  DEFAULT_HOME_ASSISTANT_TOKEN_REF,
  HOME_HISTORY_KEEPS,
  HOME_PICTURES,
  HOME_READING_KINDS,
  HOME_ROOMS_MAX,
  HOME_SENSOR_KINDS,
  homeReadingOf,
  quantityOf,
  HomeOtherKindSchema,
  SENSOR_SOURCE_ADAPTERS,
  type HomeHistoryKeep,
  type HomePicture,
  type HomeOtherKind,
  type HomeReadingKind,
  type HomeSensorKind,
  type SensorSourceAdapter,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, choicesFlag, dataDirectoryFlag, integerFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/**
 * `tavi sensor review|report|source|place|unplace|room|home|history|comfortable`: what the owner's sensors learned, telling the owner
 * something yourself, the home systems it reads, what the home's sensors are called and in which rooms they are, which
 * of their readings are remembered, and what is comfortable.
 */
const SENSOR_ACTIONS = ["review", "report", "source", "place", "unplace", "room", "home", "history", "comfortable"] as const;
type SensorAction = (typeof SENSOR_ACTIONS)[number];

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const SENSOR_USAGE = `tavi sensor <action> [options]

What Tavi's sensors learned, telling Tavi yourself what they cannot see, the
home systems it reads sensors from, and which sensor is in which room.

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
  place <sensor>             Say what a sensor is and where, for the screens
                             of your devices to show: --is <kind>, and --room,
                             --name or both. Placing it again changes it. It is
                             read from its home system, and starts nothing.
                             What a device of yours measures or watches is a
                             sensor too, as <device>/<board>/<sensor>. A device
                             shows it once you turn that kind on (tavi device
                             shows)
  unplace <sensor>           Take it out again, all that it is or one --is
  room <name>                Change a room: its --picture, its name (--rename),
                             its other names (--also) or its place among the
                             rooms (--at). With --add it is a new one, and
                             --remove takes out one that nothing is in: a
                             device that stood there stands nowhere then
  home                       The rooms, and what is in them
  history [--kinds <a,b>|none] [--keep <month|year>]
                             Which readings are remembered, for the charts on
                             your devices: temperature, humidity, co2, noise,
                             or what else a device of yours measures, as
                             of:soilMoisture; none to begin with. Of each, the lowest,
                             the average and the highest of every ten minutes
                             are kept for 30 days, and with --keep year those
                             of every hour for a year. A kind you leave out,
                             and a sensor you unplace, is deleted with all
                             that was remembered of it. Doors, alarms and
                             presence are never remembered. CO₂ over a day
                             also shows when somebody was in a room
  comfortable [--room <name>] [--temperature <from-to|usual>]
              [--humidity <from-to|usual>] [--outside <yes|no>]
                             What is comfortable in this home, for what your
                             devices call cool, warm, dry or damp: 19 to 24 °C
                             and 30 to 60% until you say otherwise. With
                             --room, in that room alone; with --outside yes, a
                             balcony or a cellar is called none of them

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
  --is <kind>                (place, unplace) temperature, humidity, co2,
                             noise, presence, door, window, water, smoke or co;
                             to unplace, also what else a device of yours
                             measures, as of:soilMoisture
  --room <name>              (place) The room it is in, added if it is new;
                             (comfortable) the one it is about
  --name <name>              (place) What it is called: a door's or an alarm's
                             own name, such as "Front door"
  --battery <sensor>         (place) The sensor that says how full its battery
                             is; none of a Matter server is read
  --picture <picture>        (room) sofa, bed, pot, tub, desk or room
  --rename <name>            (room) Its new name; the devices that stand in it
                             go with it
  --also <a,b|none>          (room) What else it is called, such as a second
                             language's word or a short one; replaces those
                             it had
  --add                      (room) Add it
  --remove                   (room) Take it out
  --at <n>                   (room) Its place in the list, from 1
  --kinds <a,b>|none         (history) The kinds of reading remembered, or none
  --keep <month|year>        (history) For how long (default: month)
  --temperature <range>      (comfortable) From and to, in °C, such as
                             20-23.5, or usual
  --humidity <range>         (comfortable) From and to, in %, such as 35-55, or
                             usual
  --outside <yes|no>         (comfortable) That room is outside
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
  /** (place, unplace) The sensor, as its home system names it, and what it is; (place) the room, the name and the battery. */
  readonly sensor?: string;
  readonly is?: HomeSensorKind;
  readonly name?: string;
  readonly battery?: string;
  /** (place) The room a sensor is in; (room) the one that is changed, and to what; (comfortable) the one it is about. */
  readonly room?: string;
  readonly picture?: HomePicture;
  readonly rename?: string;
  readonly also?: readonly string[];
  readonly add?: true;
  readonly remove?: true;
  readonly at?: number;
  /** (history) Which readings are remembered, and for how long. */
  readonly kinds?: readonly HomeReadingKind[];
  readonly keep?: HomeHistoryKeep;
  /** (comfortable) From where to where, or as it is with no word of a person's. */
  readonly temperature?: readonly [number, number] | "usual";
  readonly humidity?: readonly [number, number] | "usual";
  /** (comfortable) Of one room: nothing is, and it is called neither cool nor damp. */
  readonly outside?: boolean;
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
  if (
    action === "place" ||
    action === "unplace" ||
    action === "room" ||
    action === "home" ||
    action === "history" ||
    action === "comfortable"
  )
    return parseHome(action, rest);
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

/** What each of the home's actions takes, and what it is about. */
const HOME_ACTIONS = {
  place: {
    flags: ["--is", "--room", "--name", "--battery"],
    about: "a sensor",
    example: "place binary_sensor.front_door --is door --name 'Front door'",
  },
  unplace: { flags: ["--is"], about: "a sensor", example: "unplace binary_sensor.front_door" },
  room: { flags: ["--picture", "--rename", "--at", "--also"], about: "a room", example: "room Bedroom --picture bed" },
  home: { flags: [], about: undefined, example: "home" },
  history: { flags: ["--kinds", "--keep"], about: undefined, example: "history --kinds temperature,humidity" },
  comfortable: {
    flags: ["--room", "--temperature", "--humidity", "--outside"],
    about: undefined,
    example: "comfortable --temperature 20-23",
  },
} as const satisfies Partial<Record<SensorAction, { flags: readonly string[]; about: string | undefined; example: string }>>;

/** A kind that only the description of a device of theirs has. */
export const OTHER_KINDS = {
  says: "or a device's own such as of:soilMoisture",
  /** One that Tavi has a word for is said by that word: nothing goes by another. */
  is: (said: string): said is HomeOtherKind => {
    const kind = HomeOtherKindSchema.safeParse(said);
    return kind.success && homeReadingOf(quantityOf(kind.data)) === undefined;
  },
} as const;

/** One of `of`, or a usage error naming them. */
function oneOf<T extends string>(flag: string, value: string | undefined, of: readonly T[]): T | undefined {
  if (value === undefined || (of as readonly string[]).includes(value)) return value as T | undefined;
  throw new UsageError(`${flag} must be one of ${of.join(", ")}, received ${JSON.stringify(value)}`, SENSOR_USAGE);
}

/** `20-23.5` as from where to where, or `usual` for as it is with no word of a person's. */
function rangeFlag(flags: ReadonlyMap<string, string>, flag: string): readonly [number, number] | "usual" | undefined {
  const value = flags.get(flag);
  if (value === undefined || value === "usual") return value;
  const [, low, high] = /^(\d{1,3}(?:\.\d)?)-(\d{1,3}(?:\.\d)?)$/.exec(value) ?? [];
  if (low === undefined || high === undefined)
    throw new UsageError(`${flag} takes from and to, such as 20-23, or usual, received ${JSON.stringify(value)}`, SENSOR_USAGE);
  return [Number(low), Number(high)];
}

/** `tavi sensor place|unplace <sensor>`, `room <name>`, `home`, `history` and `comfortable`. */
function parseHome(action: keyof typeof HOME_ACTIONS, argv: readonly string[]): ParsedCommand {
  const { flags: valued, about, example } = HOME_ACTIONS[action];
  const args = parseFlags(argv, {
    usage: SENSOR_USAGE,
    valued: [...valued, "--format", "--data-dir"],
    switches: action === "room" ? ["--add", "--remove"] : [],
    unknown: (name) => `sensor ${action} does not accept ${name}`,
    positional: (_token, taken) =>
      about === undefined
        ? `sensor ${action} takes no positional arguments`
        : taken.length > 0
          ? `sensor ${action} takes ${about}`
          : undefined,
  });
  if (args === "help") return { command: "help", usage: SENSOR_USAGE };
  const { flags, positionals } = args;
  const [subject] = positionals;
  const missing = about !== undefined && subject === undefined;
  if (missing) throw new UsageError(`sensor ${action} needs ${about}, such as: tavi sensor ${example}`, SENSOR_USAGE);
  const kind = flags.get("--is");
  const is = kind !== undefined && OTHER_KINDS.is(kind) ? kind : oneOf("--is", kind, HOME_SENSOR_KINDS);
  if (action === "place" && is === undefined)
    throw new UsageError(`sensor place needs --is, such as: tavi sensor ${example}`, SENSOR_USAGE);
  const at = flags.get("--at");
  const [adds, removes] = [args.switches.has("--add"), args.switches.has("--remove")];
  const changes = valued.some((flag) => flags.has(flag));
  if (action === "room" && !adds && !removes && !changes)
    throw new UsageError("sensor room needs --add, --remove, --also, --picture, --rename or --at", SENSOR_USAGE);
  if (removes && (adds || changes)) throw new UsageError("--remove takes a room out, and goes with no other flag", SENSOR_USAGE);
  if (adds && flags.has("--rename"))
    throw new UsageError("a room that is added has the name it is added by: leave --rename out", SENSOR_USAGE);
  const also = flags.get("--also");
  const outside = oneOf("--outside", flags.get("--outside"), ["yes", "no"]);
  if (outside !== undefined && !flags.has("--room")) throw new UsageError("--outside is of one room: say which with --room", SENSOR_USAGE);
  const format = oneOf("--format", flags.get("--format"), ["text", "json"]);
  return {
    command: "sensor",
    sensor: {
      action,
      ...definedOnly({
        sensor: action === "room" ? undefined : subject,
        room: action === "room" ? subject : flags.get("--room"),
        is,
        name: flags.get("--name"),
        battery: flags.get("--battery"),
        picture: oneOf("--picture", flags.get("--picture"), HOME_PICTURES),
        rename: flags.get("--rename"),
        also:
          also === undefined
            ? undefined
            : also === "none"
              ? []
              : also
                  .split(",")
                  .map((one) => one.trim())
                  .filter((one) => one !== ""),
        kinds: choicesFlag(flags, "--kinds", HOME_READING_KINDS, SENSOR_USAGE, OTHER_KINDS),
        temperature: rangeFlag(flags, "--temperature"),
        humidity: rangeFlag(flags, "--humidity"),
        outside: outside === undefined ? undefined : outside === "yes",
        keep: oneOf("--keep", flags.get("--keep"), HOME_HISTORY_KEEPS),
        at:
          at === undefined
            ? undefined
            : integerFlag(
                at,
                { min: 1, max: HOME_ROOMS_MAX },
                `--at must be a place in the list, from 1 to ${String(HOME_ROOMS_MAX)}`,
                SENSOR_USAGE,
              ),
        format,
      }),
      ...(adds ? { add: true } : {}),
      ...(removes ? { remove: true } : {}),
      ...dataDirectoryFlag(flags),
    },
  };
}
