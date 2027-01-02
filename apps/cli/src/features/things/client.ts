import {
  areFirstHeld,
  HomeThingIdSchema,
  weekOf,
  type Capability,
  type Catalogue,
  type CataloguePayload,
  type HomePlace,
  type PowerSum,
  type ThingsPower,
  englishOf,
  HOUSEHOLD_PRINCIPAL_ID,
  textRef,
  type ThingAddFail,
  type ThingAddStage,
  type ThingNow,
  type ThingsAdding,
  type ThingsBlinked,
  type ThingsChecks,
  type ThingsFound,
  type ThingsList,
  type ThingsPayload,
  type ThingsRemoved,
  type ThingsSet,
} from "@tavi/contracts";
import { isKindWord } from "@tavi/contracts/thing-words";
import { isSystem } from "./ids.js";
import { definedOnly, groupedBy } from "@tavi/contracts/util";
import { sleep } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import { readStdinLine, type CliIo } from "../../cli/io.js";
import { configFailureReporter, runFamily } from "../../cli/owner.js";
import { emitJson } from "../../cli/output.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { terminalText, typedWord } from "../../shared/terminal-text.js";
import { broughtBy, connectHomeAssistant, ownerAsker } from "./connect-client.js";
import { roomCalled } from "./meant.js";
import type { HomeCliOptions } from "./parse.js";
import { UNSAID } from "./said.js";

/** `tavi home`: the home's lights, plugs, switches and meters at the running owner, which alone hears of them. */

const STATE_WORDS: Readonly<Record<ThingNow["state"], string | undefined>> = {
  there: undefined,
  away: "does not answer",
  down: "cannot be reached",
  gone: "was taken out where it came from",
  unknown: "not heard of yet",
};

function valueWords({ trait, value }: ThingNow["has"][number]): string | undefined {
  if (value === undefined || UNSAID.has(trait)) return undefined;
  if (typeof value === "boolean") return value ? "on" : "off";
  // A lamp in white has the hue it had last.
  if (typeof value === "object" && value.saturation === 0) return undefined;
  if (typeof value === "object") return `hue ${String(value.hue)}, saturation ${String(value.saturation)}`;
  const units = { level: "%", colorTemp: " K", power: " W", energy: " kWh" } as const;
  return `${String(value)}${trait in units ? units[trait as keyof typeof units] : ""}`;
}

/** One thing as `tavi home` prints it: `  floor lamp (light): on, 40%`. */
function lineOf(thing: ThingNow): string {
  const { id, kind, name, holds, has, state, area } = thing;
  const how = [STATE_WORDS[state], ...has.map(valueWords)].filter((words) => words !== undefined);
  const what = holds === undefined ? kind : `${kind}, holds ${holds}`;
  // What one senses is in what the home's sensors say.
  const nothing = kind === "sensor" ? "is there" : "says nothing yet";
  const there = area === undefined ? "" : `, in ${terminalText(area)} there`;
  return `  ${terminalText(name ?? id)} (${what}): ${how.length === 0 ? nothing : how.join(", ")}${there}  ${id}\n`;
}

/** The home's systems as a list ends with them. */
const HA_WORDS = {
  there: "is here",
  down: "cannot be reached now",
  signedOut: "lets Tavi in no more: tavi home connect",
  off: "is not listened to: tavi plugins enable tavi.sensors",
} as const satisfies Record<NonNullable<ThingsList["homeAssistant"]>["how"], string>;

function printList({ rooms, things, down, changed, homeAssistant, mqtt }: ThingsList, io: CliIo): void {
  const whose = new Map(rooms.flatMap(({ name, whose: person }) => (person === undefined ? [] : [[name, person.name] as const])));
  const headOf = (room: string): string =>
    `${terminalText(room)}${whose.has(room) ? ` (${terminalText(whose.get(room) ?? "")}'s room)` : ""}`;
  const placed = things.filter(({ isNew }) => isNew !== true);
  const waiting = things.filter(({ isNew }) => isNew === true);
  if (things.length === 0) io.stdout("Nothing is in your home yet.\n");
  for (const [room, its] of groupedBy(placed, (one) => one.room))
    io.stdout(`${room === undefined ? "In no room" : headOf(room)}\n${its.map(lineOf).join("")}`);
  // A room with nothing in it yet, whose it is all the same.
  for (const { name } of rooms) if (whose.has(name) && !placed.some(({ room }) => room === name)) io.stdout(`${headOf(name)}\n`);
  if (waiting.length > 0)
    io.stdout(`Waiting for a room: tavi home place <id> --room <room> --name <name>\n${waiting.map(lineOf).join("")}`);
  if (homeAssistant !== undefined) io.stdout(`Home Assistant at ${terminalText(homeAssistant.url)} ${HA_WORDS[homeAssistant.how]}.\n`);
  if (mqtt !== undefined) io.stdout(`The MQTT broker at ${terminalText(mqtt.url)} ${HA_WORDS[mqtt.how]}.\n`);
  for (const by of down.filter((way) => !isSystem(way))) io.stdout(`${by} cannot be reached now.\n`);
  const { bySentence, byModel } = changed ?? { bySentence: 0, byModel: 0 };
  if (bySentence + byModel > 0)
    io.stdout(`Changed from chats and boards since Tavi started: ${String(bySentence)} at once, ${String(byModel)} by the model.\n`);
}

/** `412 W now; 3.2 kWh today, 2.9 by now on an ordinary day; 21.4 kWh in seven days`. */
function sumWords({ watts, today, usual, days, isLearning, isWorkedOut }: PowerSum): string {
  const said = [
    ...(watts === undefined ? [] : [`${String(watts)} W now`]),
    ...(today === undefined
      ? []
      : [
          `${isWorkedOut === true ? "about " : ""}${today.toFixed(2)} kWh today${usual === undefined ? "" : `, ${usual.toFixed(2)} by now on an ordinary day`}`,
        ]),
    ...(days.length === 0 || isLearning === true ? [] : [`${weekOf({ days }).toFixed(1)} kWh in seven days`]),
    ...(isLearning === true ? ["still learning"] : []),
  ];
  return said.length === 0 ? "says nothing yet" : said.join("; ");
}
function printPower({ home, rooms, things }: ThingsPower, room: string | undefined, io: CliIo): void {
  if (home === undefined) return io.stdout("Nothing in your home measures what it draws.\n");
  if (room === undefined) io.stdout(`${home.isWhole === true ? "The whole home, by its own meter" : "All of them"}: ${sumWords(home)}\n`);
  if (room !== undefined && !rooms.some((one) => one.room === room))
    return io.stdout(`Nothing in ${terminalText(room)} measures what it draws.\n`);
  for (const one of rooms) {
    if (room !== undefined && one.room !== room) continue;
    io.stdout(`${one.room === undefined ? "In no room" : terminalText(one.room)}: ${sumWords(one)}\n`);
    for (const thing of things)
      if (thing.room === one.room && thing.whole !== true) io.stdout(`  ${terminalText(thing.name)}: ${sumWords(thing)}\n`);
  }
  if (home.unremembered !== undefined) io.stdout("Some are not remembered: tavi home place <id> --remember year\n");
}

const END_WORDS = {
  done: "done",
  unanswered: "did not answer",
  replaced: "was told something else meanwhile",
  refused: "was not told",
} as const;
const WHY_WORDS = {
  down: "it cannot be reached",
  gone: "it was taken out where it came from",
  notThere: "it does not answer",
  cannot: "it cannot do that",
  failed: "it did not take it",
} as const;
function printSet({ ends, leftOut, unknown }: ThingsSet, io: CliIo): number {
  for (const { name, how, why } of ends)
    io.stdout(`${terminalText(name)}: ${END_WORDS[how]}${why === undefined ? "" : `, for ${WHY_WORDS[why]}`}\n`);
  for (const name of leftOut) io.stdout(`${terminalText(name)}: left on, as what it holds is to stay on. Switch it by its name\n`);
  for (const name of unknown) io.stdout(`${terminalText(name)}: left as it is, as it has not said how bright that is\n`);
  return isAllDone({ ends, unknown }) ? EXIT.ok : EXIT.taskFailed;
}
const isAllDone = ({ ends, unknown }: Pick<ThingsSet, "ends" | "unknown">): boolean =>
  unknown.length === 0 && ends.every(({ how }) => how === "done");

/** The rooms as a name is looked for among them: a list has no ids of theirs, so these are made up. */
const roomsToSearch = (rooms: ThingsList["rooms"]): HomePlace[] =>
  rooms.map(({ name, also }, at) => ({
    ...{ id: `r${String(at + 1)}`, name },
    ...definedOnly({ also: also === undefined ? undefined : [...also] }),
  }));

function payloadOf({
  action,
  thing = "",
  room,
  kind,
  part,
  trait,
  value,
  name,
  holds,
  remember,
  whole,
  withOthers,
  together,
  url,
  whose,
}: HomeCliOptions): ThingsPayload {
  if (action === "undo" || action === "power" || action === "find" || action === "forget-wifi" || action === "disconnect")
    return { action };
  if (action === "check") return { action: "checks" };
  if (action === "replace") return { action, id: thing, by: url ?? "" };
  if (action === "blink") return { action, id: thing };
  if (action === "remove") return { action, id: thing, ...definedOnly({ withOthers }) };
  if (action === "server") return { action, name: thing, url: url ?? null };
  if (action === "room") return { action, room: thing, whose: whose ?? HOUSEHOLD_PRINCIPAL_ID };
  if (action === "place") return { action: "change", id: thing, ...definedOnly({ name, room, holds, remember, whole, together }) };
  if (trait === undefined || value === undefined) return { action: "list" };
  // By the id that the list prints beside each, as `place` and `remove` take it: what is written so is the name of nothing.
  const one = HomeThingIdSchema.safeParse(thing).success ? { id: thing } : { thing: thing === "" ? undefined : thing };
  return { action: "set", trait, value, ...definedOnly({ ...one, room, kind, part }) };
}

/** Why adding failed, with what is likely, each on a line. */
const failWords = (why: ThingAddFail): string =>
  `${englishOf(textRef(`things.fail.${why}`))}\n${englishOf(textRef(`things.fail.${why}.why`)).replaceAll(/^/gmu, "  ")}\n`;
/** How often the owner is asked how it goes. */
const ADDING_LOOK_MS = 500;

/** Asked for where somebody can type it, and read where a program gives it. */
async function typed(label: string, io: CliIo, secret = true): Promise<string> {
  if (!io.isTty) return await readStdinLine(AbortSignal.timeout(STDIN_WITHIN_MS));
  const { createTerminalPrompter } = await import("../onboard/prompter.js");
  const prompter = await createTerminalPrompter({ input: process.stdin, write: io.stdout });
  try {
    return await prompter.text({ label, secret, exact: true });
  } finally {
    prompter.close();
  }
}
const STDIN_WITHIN_MS = 10_000;

/** Adds a thing and says how it goes, until it is there or it failed. */
async function addThing(
  { dataDirectory, thing = "", wifi, keepWifi, keptWifi, format }: ResolvedDataDirectory<HomeCliOptions>,
  io: CliIo,
): Promise<number> {
  const network =
    wifi === undefined
      ? keptWifi && ("kept" as const)
      : { name: wifi, password: await typed(`The password of ${terminalText(wifi)}`, io), ...definedOnly({ keep: keepWifi }) };
  return await runFamily(dataDirectory, "things", io, {
    label: "tavi home add",
    mutates: true,
    timeoutMs: ADD_BEGINS_WITHIN_MS,
    build: () => ({ action: "add", code: thing, ...definedOnly({ wifi: network }) }),
    render: async (begun, client) => {
      const owner = ownerAsker(client, ADD_BEGINS_WITHIN_MS);
      const ask = async (payload: ThingsPayload): Promise<unknown> => await owner("things", payload);
      let now = begun as ThingsAdding;
      let said: ThingAddStage | undefined;
      while (now.how === "going") {
        if (said !== now.stage && format !== "json") io.stdout(`${englishOf(textRef(`things.stage.${now.stage}`))}\n`);
        said = now.stage;
        await sleep(ADDING_LOOK_MS);
        now = (await ask({ action: "adding", job: now.job })) as ThingsAdding;
      }
      if (format === "json") emitJson(io, now);
      if (now.how === "failed") {
        if (format !== "json") io.stderr(failWords(now.why ?? "failed"));
        return EXIT.taskFailed;
      }
      if (format === "json") return EXIT.ok;
      const { things } = (await ask({ action: "list" })) as ThingsList;
      const came = things.filter(({ id }) => now.things?.includes(id) === true);
      // Said once, with the first of them.
      const isFirst = areFirstHeld(things, now.things ?? []);
      io.stdout(
        came.length === 0
          ? "It is added. It has nothing yet that Tavi can use.\n"
          : `It is added. Say where it is: tavi home place <id> --room <room> --name <name>\n${came.map(lineOf).join("")}`,
      );
      if (now.missing !== undefined) io.stdout(`${englishOf(textRef("things.flow.missing", { count: now.missing }))}\n`);
      if (isFirst)
        io.stdout(
          "A backup (tavi backup) holds the keys to your lights and plugs from now on: make one, or a broken disk means adding each again.\n",
        );
      return EXIT.ok;
    },
    failed: configFailureReporter(format ?? "text", io),
    offline: async () => needsOwner(io),
  });
}
/** The server is started for the first thing, which takes some seconds. */
const ADD_BEGINS_WITHIN_MS = 60_000;

/** Signs in at the home's Home Assistant, with a browser here or on another computer. */
async function connect({ dataDirectory, thing: url, paste }: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  return await runFamily(dataDirectory, "things", io, {
    label: "tavi home connect",
    mutates: true,
    build: () => ({ action: "list" }),
    follows: ["channels"],
    render: async (_list, client) =>
      await connectHomeAssistant(ownerAsker(client, ADD_BEGINS_WITHIN_MS), io, {
        url,
        goesOn: io.isTty ? async () => await typed("Press Enter to sign in there, or Ctrl+C to stop", io, false) : undefined,
        paste: paste === undefined ? undefined : async () => await typed("The address that the browser landed on", io, false),
      }),
    failed: configFailureReporter("text", io),
    offline: async () => needsOwner(io),
  });
}

/** Puts what waits into the room that Home Assistant has it in. */
async function bring({ dataDirectory, room, format = "text" }: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  return await runFamily(dataDirectory, "things", io, {
    label: "tavi home bring",
    mutates: true,
    build: async (client) => {
      const list = (await ownerAsker(client, ADD_BEGINS_WITHIN_MS)("things", { action: "list" })) as ThingsList;
      const change = broughtBy(list, room === "all" ? undefined : room);
      if (change.things.length > 0) return change;
      io.stdout("Nothing waits that has a room where it comes from. tavi home lists what waits\n");
      return EXIT.ok;
    },
    render: (result) => {
      if (format === "json") emitJson(io, result as ThingsList);
      else printList(result as ThingsList, io);
      return EXIT.ok;
    },
    failed: configFailureReporter(format, io),
    offline: async () => needsOwner(io),
  });
}

async function brokerOf({ thing: url, username, prefix }: HomeCliOptions, io: CliIo): Promise<ThingsPayload> {
  const secret = username === undefined ? "" : await typed(`The password of ${terminalText(username)}`, io);
  return { action: "broker", url: url ?? null, ...definedOnly({ username, prefix, secret: secret === "" ? undefined : secret }) };
}

/** `level 1 to 100 %`, `temperature (Cel)`, `grip`: a capability by its name, with its bounds and its unit where it has them. */
function capabilityWords({ name, part, min, max, unit, values }: Capability): string {
  const bounds = min !== undefined && max !== undefined ? ` ${String(min)} to ${String(max)}${unit === undefined ? "" : ` ${unit}`}` : "";
  const of = bounds !== "" ? bounds : values !== undefined ? `: ${values.join(" | ")}` : unit === undefined ? "" : ` (${unit})`;
  return terminalText(`${name}${of}${part === undefined ? "" : ` [${part}]`}`);
}
const SORT_WORDS = { read: "reads", set: "sets ", do: "does " } as const;
const IS_WORDS = { device: "a device of yours", thing: "a thing", group: "several that are one to say" } as const;

function printCatalogue({ entries }: Catalogue, io: CliIo): void {
  // What waits for a room is in no list of what the home has: said, or a home of two new plugs would seem to have none.
  if (entries.length === 0) io.stdout("Nothing is there. What waits for a room is not listed here: tavi home shows it with its id.\n");
  for (const { id, is, name, room, types, capabilities } of entries) {
    const what = [IS_WORDS[is], types.join(", "), room === undefined ? "" : `in ${room}`].filter((words) => words !== "");
    io.stdout(`${terminalText(name ?? id)} (${terminalText(what.join("; "))})  ${terminalText(id)}\n`);
    for (const [sort, of] of groupedBy(capabilities, (one) => one.sort))
      io.stdout(`  ${SORT_WORDS[sort]}  ${of.map(capabilityWords).join(", ")}\n`);
  }
}

/** `tavi home look`: all that the home has, as the owner's catalogue has it. */
async function look({ dataDirectory, room, format = "text" }: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  const asked: CataloguePayload = { action: "look", ...definedOnly({ room: room === "all" ? undefined : room }) };
  return await runFamily(dataDirectory, "catalogue", io, {
    label: "tavi home look",
    mutates: false,
    build: () => asked,
    render: (result) => {
      if (format === "json") emitJson(io, result);
      else printCatalogue(result as Catalogue, io);
      return EXIT.ok;
    },
    failed: configFailureReporter(format, io),
    offline: async () => needsOwner(io),
  });
}

function needsOwner(io: CliIo): number {
  io.stderr("tavi home: how your lights and plugs are is known while Tavi runs: start it with tavi serve\n");
  return EXIT.unavailable;
}

function printFound({ found }: ThingsFound, io: CliIo): void {
  if (found.length === 0) io.stdout("Nothing waits to be added on this network now.\n");
  else io.stdout(`Waiting to be added: tavi home add <the code on it>\n`);
  for (const { title, maker } of found)
    io.stdout(`  ${terminalText([maker, title].filter(Boolean).join(" ") || "one that does not say what it is")}\n`);
}
function printRemoved({ isTold, names }: ThingsRemoved, isReplaced: boolean, io: CliIo): void {
  io.stdout(`${terminalText(names.join(", "))}: ${isReplaced ? "the new one has its name and its room" : "taken out of your home"}\n`);
  if (!isTold) io.stdout("It did not answer, so it still believes that it is yours: reset it before another home can have it.\n");
}

function printChecks({ failed, hasBluetooth, wifi }: ThingsChecks, io: CliIo): number {
  if (failed !== undefined) {
    io.stdout(`${englishOf(textRef(`things.check.${failed}`))} ${englishOf(textRef(`things.check.${failed}.do`))}\n`);
    return EXIT.taskFailed;
  }
  io.stdout("This computer can bring lights and plugs into your home.\n");
  if (!hasBluetooth)
    io.stdout("It has no Bluetooth, so a new one goes into its maker's app first, and is shared from there with a code.\n");
  if (wifi !== undefined) io.stdout(`The Wi-Fi ${terminalText(wifi)} is kept for the next one: tavi home add <code> --kept-wifi\n`);
  return EXIT.ok;
}

export async function homeCliCommand(options: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  const { dataDirectory, action, room, format = "text" } = options;
  if (action === "add") return await addThing(options, io);
  if (action === "connect") return await connect(options, io);
  if (action === "bring") return await bring(options, io);
  if (action === "look") return await look(options, io);
  const asked = action === "broker" ? await brokerOf(options, io) : payloadOf(options);
  return await runFamily(dataDirectory, "things", io, {
    label: `tavi home ${action}`,
    mutates: !["list", "power", "check", "find", "blink"].includes(action),
    ...(["check", "find", "remove", "replace"].includes(action) ? { timeoutMs: ADD_BEGINS_WITHIN_MS } : {}),
    build: () => asked,
    render: (result) => {
      if (action === "check") {
        if (format === "text") return printChecks(result as ThingsChecks, io);
        emitJson(io, result);
        return (result as ThingsChecks).failed === undefined ? EXIT.ok : EXIT.taskFailed;
      }
      if (action === "find" || action === "blink" || action === "remove" || action === "replace") {
        if (format === "json") emitJson(io, result);
        else if (action === "find") printFound(result as ThingsFound, io);
        else if (action !== "blink") printRemoved(result as ThingsRemoved, action === "replace", io);
        else io.stdout((result as ThingsBlinked).blinks ? "It blinks now.\n" : "It cannot show which one it is.\n");
        return EXIT.ok;
      }
      if (action === "power") {
        const power = result as ThingsPower;
        if (format === "json") emitJson(io, power);
        else {
          const meant = room === undefined || room === "all" ? undefined : roomCalled({ rooms: roomsToSearch(power.places) }, room);
          if (meant !== undefined && "wrong" in meant) {
            io.stderr(`tavi home: ${terminalText(englishOf(textRef(meant.key, meant.params)))}\n`);
            return EXIT.usage;
          }
          printPower(power, meant?.name, io);
        }
        return EXIT.ok;
      }
      if (!["list", "place", "server", "forget-wifi", "disconnect", "broker", "room"].includes(action)) {
        const set = result as ThingsSet;
        if (format === "text") return printSet(set, io);
        emitJson(io, set);
        return isAllDone(set) ? EXIT.ok : EXIT.taskFailed;
      }
      let list = result as ThingsList;
      if (action === "list" && room !== undefined && room !== "all") {
        const meant = roomCalled({ rooms: roomsToSearch(list.rooms) }, room);
        if ("wrong" in meant) {
          io.stderr(`tavi home: ${terminalText(englishOf(textRef(meant.key, meant.params)))}\n`);
          return EXIT.usage;
        }
        list = { ...list, things: list.things.filter((one) => one.room === meant.name) };
      }
      if (format === "json") emitJson(io, list);
      else printList(list, io);
      // A room is made by a name that is new, and so by a slip of the hand too: said, with the way to take it out again.
      if (action === "place" && format !== "json" && list.newRoom !== undefined) {
        const said = terminalText(list.newRoom);
        io.stdout(
          `${said} is a new room of the home. To take it out again, once nothing is in it: tavi sensor room ${typedWord(said)} --remove\n`,
        );
      }
      if (action === "place" && format !== "json" && list.sameName !== undefined) {
        const { name, room: itsRoom } = list.sameName;
        const like =
          itsRoom === undefined
            ? textRef("things.names.elsewhereNoRoom", { name })
            : textRef("things.names.elsewhere", { name, room: itsRoom });
        io.stdout(`${terminalText(englishOf(like))}\n`);
      }
      // Said of a room, such a word would be taken for the things in it.
      if (action === "place" && format !== "json" && room !== undefined && isKindWord(room))
        io.stdout(`${terminalText(englishOf(textRef("things.names.isKind", { name: room.trim() })))}\n`);
      return EXIT.ok;
    },
    failed: configFailureReporter(format, io),
    offline: async () => needsOwner(io),
  });
}
