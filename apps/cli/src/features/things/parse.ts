import { PLUG_HOLDS, THING_KINDS, type PlugHolds, type SetTrait, type ThingKind } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/** `tavi home list|on|off|set|undo|place`: the home's lights, plugs, switches and meters, whoever made them. */
const HOME_ACTIONS = ["list", "on", "off", "set", "undo", "place"] as const;
type HomeAction = (typeof HOME_ACTIONS)[number];
const SETS = { "--level": "level", "--white": "colorTemp", "--color": "color" } as const satisfies Readonly<Record<string, SetTrait>>;

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const HOME_USAGE = `tavi home [<action>] [options]

The lights, plugs, switches and meters of your home, from the running owner.
A room and a thing go by the names you gave them, and a room's other names.

Actions:
  list                       What there is, by room, and how each is; those
                             that wait for a room come last, with their id.
                             This is what tavi home alone does
  on [<name>], off [<name>]  Switch one thing, or with --room the lights of a
                             room. It waits two seconds for each to say that
                             it did it
  set [<name>]               Dim, or change the white or the colour, with one
                             of --level, --white and --color
  undo                       Put back what you changed here in the last half
                             minute
  place <id>                 Say what a thing is called, which room it is in
                             and what is plugged in there. One that waits
                             comes into the home by this

Options:
  --room <room>              (list, on, off, set) Of this room; (place) the
                             room it is in, which is added when it is new.
                             all is the whole home
  --kind <kind>              (on, off, set) What of the room: light, plug or
                             switch (default: light)
  --level <1-100|+20>        (set) How bright, in percent, or by how much more;
                             less is said as --level=-20
  --white <kelvin|word>      (set) How warm a white: 2700, or warm, neutral
                             or cool
  --color <word>             (set) A colour: red, orange, yellow, green,
                             turquoise, blue, purple or pink
  --name <name>              (place) What you call it
  --holds <what>             (place) What is plugged in: lamp, screen,
                             charger, alwaysOn (a fridge, a router), heater,
                             pump or other. It decides when Tavi asks first
  --format <text|json>       Output format (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help
`;

export interface HomeCliOptions {
  readonly action: HomeAction;
  /** A thing's name, or its id for `place`. */
  readonly thing?: string;
  readonly room?: string;
  readonly kind?: ThingKind;
  readonly trait?: SetTrait;
  readonly value?: string;
  readonly name?: string;
  readonly holds?: PlugHolds;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

const COMMON = ["--format", "--data-dir"];
const FLAGS: Readonly<Record<HomeAction, readonly string[]>> = {
  list: ["--room"],
  on: ["--room", "--kind"],
  off: ["--room", "--kind"],
  set: ["--room", "--kind", ...Object.keys(SETS)],
  undo: [],
  place: ["--room", "--name", "--holds"],
};

function oneOf<Choice extends string>(flags: ReadonlyMap<string, string>, name: string, choices: readonly Choice[]): Choice | undefined {
  const given = flags.get(name);
  const choice = choices.find((one) => one === given);
  if (given !== undefined && choice === undefined) throw new UsageError(`${name} takes ${choices.join(", ")}`, HOME_USAGE);
  return choice;
}

export function parseHome(argv: readonly string[]): ParsedCommand {
  const [first] = argv;
  if (first === "-h" || first === "--help") return { command: "help", usage: HOME_USAGE };
  const isNamed = first !== undefined && !first.startsWith("-");
  if (isNamed && !(HOME_ACTIONS as readonly string[]).includes(first))
    throw new UsageError(`home takes ${HOME_ACTIONS.join(", ")}`, HOME_USAGE);
  const action = (isNamed ? first : "list") as HomeAction;
  const args = parseFlags(isNamed ? argv.slice(1) : argv, {
    usage: HOME_USAGE,
    valued: [...FLAGS[action], ...COMMON],
    switches: [],
    unknown: (name) => `home ${action} does not accept ${name}`,
    positional: (_token, taken) =>
      action === "list" || action === "undo"
        ? `home ${action} takes no positional arguments`
        : taken.length > 0
          ? `home ${action} takes one ${action === "place" ? "id" : 'name; one of several words goes in quotes, such as "floor lamp"'}`
          : undefined,
  });
  if (args === "help") return { command: "help", usage: HOME_USAGE };
  const { flags, positionals } = args;
  const [thing] = positionals;
  const wrong = (message: string): UsageError => new UsageError(message, HOME_USAGE);
  const sets = Object.entries(SETS).filter(([flag]) => flags.has(flag));
  if (action === "set" && sets.length !== 1)
    throw wrong("home set takes one of --level, --white and --color, such as: tavi home set --room kitchen --level 40");
  if (["on", "off", "set"].includes(action) && thing === undefined && !flags.has("--room"))
    throw wrong(
      `home ${action} needs a thing or --room, such as: tavi home ${action} --room kitchen${action === "set" ? " --level 40" : ""}`,
    );
  if (action === "place" && thing === undefined) throw wrong("home place needs the thing's id, as tavi home prints it");
  if (action === "place" && !["--room", "--name", "--holds"].some((flag) => flags.has(flag)))
    throw wrong("home place needs --room, --name or --holds");
  const [set] = sets;
  return {
    command: "home",
    home: {
      action,
      ...definedOnly({
        thing,
        room: flags.get("--room"),
        kind: oneOf(flags, "--kind", THING_KINDS),
        name: flags.get("--name"),
        holds: oneOf(flags, "--holds", PLUG_HOLDS),
        trait: set?.[1] ?? (action === "on" || action === "off" ? ("onOff" as const) : undefined),
        value: set === undefined ? (action === "on" || action === "off" ? action : undefined) : flags.get(set[0]),
        format: oneOf(flags, "--format", ["text", "json"] as const),
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}
