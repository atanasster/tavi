import {
  HOME_HISTORY_KEEPS,
  HomeNameSchema,
  homeNameTyped,
  PLUG_HOLDS,
  THING_KINDS,
  type HomeHistoryKeep,
  type PlugHolds,
  type SetTrait,
  type ThingKind,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/** `tavi home <action>`: the home's lights, plugs, switches and meters, whoever made them. */
const HOME_ACTIONS = [
  "list",
  "on",
  "off",
  "set",
  "undo",
  "power",
  "look",
  "place",
  "room",
  "check",
  "find",
  "add",
  "forget-wifi",
  "blink",
  "replace",
  "remove",
  "server",
  "connect",
  "bring",
  "disconnect",
  "broker",
] as const;
type HomeAction = (typeof HOME_ACTIONS)[number];
const SETS = {
  "--level": "level",
  "--white": "colorTemp",
  "--color": "color",
  "--colour": "color",
} as const satisfies Readonly<Record<string, SetTrait>>;

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const HOME_USAGE = `tavi home [<action>] [options]

The lights, plugs, switches and meters of your home, from the running owner.
A room and a thing go by the names you gave them, and a room's other names.

Actions:
  list                       What there is, by room, and how each is; those
                             that wait for a room come last, with their id.
                             This is what tavi home alone does
  on [<name>], off [<name>]  Switch one thing, by its name or its id, or with
                             --room the lights of a room. It waits two seconds
                             for each to say that it did it
  set [<name>]               Dim, or change the white or the colour, with one
                             of --level, --white and --color
  undo                       Put back what you changed here in the last half
                             minute
  power                      What the home draws now, and what it used today
                             and over the last seven days, by room and thing.
                             Only of those whose power is remembered
  look                       All that the home has, your own devices among
                             it: what each can be read for, set to and told
                             to do
  place <id>                 Say what a thing is called, which room it is in
                             and what is plugged in there. One that waits
                             comes into the home by this
  room <name>                Say whose room it is (--whose). In one person's,
                             only they and admins switch the lights and plugs
                             and are told which are on. A room is renamed and
                             taken out with tavi sensor room
  find                       New things that speak Matter and wait to be added,
                             as far as this computer can see
  add <code>                 Add one: the digits printed on it, or what its QR
                             code says, which begins with MT:. It takes up to
                             three minutes
  check                      Whether this computer can bring things in, and
                             what to do where it cannot
  forget-wifi                Keep the home's Wi-Fi no longer (--keep-wifi)
  blink <id>                 Have it show which one it is
  replace <id> <new id>      Put a new one in the place of one that died: it
                             gets its name and its room, and the old one is
                             let go of
  remove <id>                Let go of it, so that another home can have it
  connect [<address>]        Bring the lights, plugs and sensors of your Home
                             Assistant: you sign in on its own page, and they
                             stay in it. With no address, the one that is
                             found on the network
  bring                      Put all that waits into the room that Home
                             Assistant has it in, which is added when it is
                             new; with --room, only those of that room there
  disconnect                 Take Home Assistant out again, with all that came
                             by it
  broker [<address>]         Hear what your sensors, plugs and buttons say at
                             an MQTT broker, such as Zigbee2MQTT's at
                             mqtt://192.168.1.20:1883, with no Home Assistant.
                             Nothing is switched by it
  server <name> [<address>]  Bring the things of a Matter server that the home
                             runs already, such as ws://127.0.0.1:5580/ws

Options:
  --room <room>              (list, on, off, set, power, look) Of this room;
                             (place) the room it is in, which is added when
                             it is new; (bring) the room there. all is the
                             whole home
  --kind <kind>              (on, off, set) What of the room: light, plug or
                             switch (default: light)
  --part <part>              (on, off, set) One part of it alone, such as one
                             outlet of a strip, as tavi home look names it
  --level <0-100|+20>        (set) How bright, in percent, 0 being off, or by
                             how much more; less is said as --level=-20
  --white <kelvin|word>      (set) How warm a white: 2700, or warm, neutral
                             or cool
  --color, --colour <word>   (set) A colour: red, orange, yellow, green,
                             turquoise, blue, purple or pink
  --name <name>              (place) What you call it
  --holds <what>             (place) What is plugged in: lamp, screen,
                             charger, alwaysOn (a fridge, a router), heater,
                             pump or other. It decides when Tavi asks first
  --remember <year|month|no> (place) For how long what it draws is remembered:
                             by the hour for a year, or for a month alone,
                             which deletes what is older. no deletes all of it
  --whole <yes|no>           (place) Whether it measures all that the home
                             draws, of which what the others say is a part
  --wifi <name>              (add) For one that is on no network yet: the
                             home's Wi-Fi, whose password is asked for, or read
                             from standard input. It needs Bluetooth here
  --keep-wifi                (add) Keep that Wi-Fi for the next one, once this
                             one came in by it
  --kept-wifi                (add) Use the one that is kept
  --whose <person|household> (room) A person with an account here, by name, or
                             household: everybody's, as each room is at first
  --together                 (place) Another in the room has this name, and
                             they are one light, which switch and dim together
  --with-others              (remove) All that came with it by one bridge too
  --forget                   (server, broker) Hear of it no more
  --paste                    (connect) The browser is on another computer: the
                             address that it lands on is typed in here
  --username <name>          (broker) Who Tavi is there; the password is asked
                             for, or read from standard input
  --prefix <topic>           (broker) Where things say there what they are
                             (default: homeassistant)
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
  /** One part of a thing alone. */
  readonly part?: string;
  readonly trait?: SetTrait;
  readonly value?: string;
  readonly name?: string;
  readonly holds?: PlugHolds;
  /** Null: no more. */
  readonly remember?: HomeHistoryKeep | null;
  readonly whole?: true | null;
  readonly wifi?: string;
  readonly keepWifi?: true;
  readonly keptWifi?: true;
  readonly whose?: string;
  readonly together?: true;
  readonly withOthers?: true;
  readonly forget?: true;
  readonly paste?: true;
  readonly username?: string;
  readonly prefix?: string;
  /** A server's address, or the id of the new one that replaces another. */
  readonly url?: string;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

const COMMON = ["--format", "--data-dir"];
const FLAGS: Readonly<Record<HomeAction, readonly string[]>> = {
  list: ["--room"],
  on: ["--room", "--kind", "--part"],
  off: ["--room", "--kind", "--part"],
  set: ["--room", "--kind", "--part", ...Object.keys(SETS)],
  undo: [],
  power: ["--room"],
  look: ["--room"],
  place: ["--room", "--name", "--holds", "--remember", "--whole"],
  room: ["--whose"],
  check: [],
  find: [],
  add: ["--wifi"],
  "forget-wifi": [],
  blink: [],
  replace: [],
  remove: [],
  server: [],
  connect: [],
  bring: ["--room"],
  disconnect: [],
  broker: ["--username", "--prefix"],
};
const SWITCHES: Partial<Record<HomeAction, readonly string[]>> = {
  ...{ place: ["--together"], add: ["--keep-wifi", "--kept-wifi"] },
  ...{ remove: ["--with-others"], server: ["--forget"], broker: ["--forget"], connect: ["--paste"] },
};
/** What the one word after an action is; those that are not here take a name, and none is `null`. */
const TAKES: Partial<Record<HomeAction, string | null>> = {
  ...{
    list: null,
    undo: null,
    power: null,
    look: null,
    check: null,
    find: null,
    "forget-wifi": null,
    place: "id",
    blink: "id",
    remove: "id",
  },
  ...{ bring: null, disconnect: null, connect: "address", broker: "address" },
  ...{ add: "code; one with spaces goes in quotes", server: "name and one address", replace: "id and one new id" },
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
    switches: SWITCHES[action] ?? [],
    unknown: (name) => `home ${action} does not accept ${name}`,
    positional: (_token, taken) =>
      TAKES[action] === null
        ? `home ${action} takes no positional arguments`
        : taken.length > (action === "server" || action === "replace" ? 1 : 0)
          ? `home ${action} takes one ${TAKES[action] ?? 'name; one of several words goes in quotes, such as "floor lamp"'}`
          : undefined,
  });
  if (args === "help") return { command: "help", usage: HOME_USAGE };
  const { flags, positionals, switches } = args;
  const [thing, url] = positionals;
  const wrong = (message: string): UsageError => new UsageError(message, HOME_USAGE);
  const sets = Object.entries(SETS).filter(([flag]) => flags.has(flag));
  if (action === "set" && sets.length !== 1)
    throw wrong("home set takes one of --level, --white and --color, such as: tavi home set --room kitchen --level 40");
  if (["on", "off", "set"].includes(action) && thing === undefined && !flags.has("--room"))
    throw wrong(
      `home ${action} needs a thing or --room, such as: tavi home ${action} --room kitchen${action === "set" ? " --level 40" : ""}`,
    );
  if (["place", "blink", "remove"].includes(action) && thing === undefined)
    throw wrong(`home ${action} needs the thing's id, as tavi home list prints it`);
  if (action === "replace" && (thing === undefined || url === undefined))
    throw wrong("home replace needs the id of the one that died and that of the new one, as tavi home list prints them");
  if (switches.has("--keep-wifi") && !flags.has("--wifi")) throw wrong("--keep-wifi goes with --wifi, whose password is asked for");
  if (switches.has("--kept-wifi") && flags.has("--wifi")) throw wrong("home add takes --wifi or --kept-wifi, not both");
  if (action === "add" && thing === undefined)
    throw wrong("home add needs the code that is printed on it, such as: tavi home add 1234-567-8901");
  if (action === "server" && (thing === undefined || (url === undefined) !== switches.has("--forget")))
    throw wrong("home server needs a name with an address, or with --forget: tavi home server attic ws://127.0.0.1:5580/ws");
  if (action === "broker" && (thing === undefined) !== switches.has("--forget"))
    throw wrong("home broker needs an address, or --forget: tavi home broker mqtt://192.168.1.20:1883");
  if (action === "broker" && switches.has("--forget") && (flags.has("--username") || flags.has("--prefix")))
    throw wrong("--forget goes with no other flag");
  if (action === "place" && !FLAGS.place.some((flag) => flags.has(flag))) throw wrong(`home place needs one of ${FLAGS.place.join(", ")}`);
  // Refused here, in words: the owner refuses a name by its form, and says of it only where in the request it stood.
  const named = (flag: string): string | undefined => {
    const given = flags.get(flag);
    if (action !== "place" || given === undefined) return given;
    // Sent as the home keeps it, with one plain space for a run of them: the owner checks a thing's name as it comes.
    const typed = homeNameTyped(given);
    if (!HomeNameSchema.safeParse(typed).success)
      throw wrong(`${flag} takes a name of 1 to 32 characters, on one line, at most 64 bytes and with none that is hidden`);
    return typed;
  };
  if (action === "room" && (thing === undefined || !flags.has("--whose")))
    throw wrong("home room needs a room and --whose, such as: tavi home room Bedroom --whose household");
  const [set] = sets;
  const remember = oneOf(flags, "--remember", [...HOME_HISTORY_KEEPS, "no"]);
  const whole = oneOf(flags, "--whole", ["yes", "no"]);
  return {
    command: "home",
    home: {
      action,
      ...definedOnly({
        thing,
        room: named("--room"),
        kind: oneOf(flags, "--kind", THING_KINDS),
        part: flags.get("--part"),
        name: named("--name"),
        holds: oneOf(flags, "--holds", PLUG_HOLDS),
        remember: remember === "no" ? null : remember,
        whole: whole === undefined ? undefined : whole === "yes" ? (true as const) : null,
        trait: set?.[1] ?? (action === "on" || action === "off" ? ("onOff" as const) : undefined),
        value: set === undefined ? (action === "on" || action === "off" ? action : undefined) : flags.get(set[0]),
        whose: flags.get("--whose"),
        wifi: flags.get("--wifi"),
        keepWifi: switches.has("--keep-wifi") || undefined,
        keptWifi: switches.has("--kept-wifi") || undefined,
        together: switches.has("--together") || undefined,
        withOthers: switches.has("--with-others") || undefined,
        forget: switches.has("--forget") || undefined,
        paste: switches.has("--paste") || undefined,
        username: flags.get("--username"),
        prefix: flags.get("--prefix"),
        url,
        format: oneOf(flags, "--format", ["text", "json"] as const),
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}
