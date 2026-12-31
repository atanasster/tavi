import {
  englishOf,
  textRef,
  type ThingAddFail,
  type ThingAddStage,
  type ThingNow,
  type ThingsAdding,
  type ThingsBlinked,
  type ThingsFound,
  type ThingsList,
  type ThingsPayload,
  type ThingsRemoved,
  type ThingsSet,
} from "@tavi/contracts";
import { definedOnly, groupedBy } from "@tavi/contracts/util";
import { prefixedId, sleep } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import { readStdinLine, type CliIo } from "../../cli/io.js";
import { configFailureReporter, runFamily } from "../../cli/owner.js";
import { emitJson } from "../../cli/output.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { terminalText } from "../../shared/terminal-text.js";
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
  const { id, kind, name, holds, has, state, isNew } = thing;
  const how = [STATE_WORDS[state], ...has.map(valueWords)].filter((words) => words !== undefined);
  const what = holds === undefined ? kind : `${kind}, holds ${holds}`;
  return `  ${terminalText(name ?? id)} (${what}): ${how.length === 0 ? "says nothing yet" : how.join(", ")}${isNew === true || name === undefined ? `  ${id}` : ""}\n`;
}

function printList({ things, down, changed }: ThingsList, io: CliIo): void {
  const placed = things.filter(({ isNew }) => isNew !== true);
  const waiting = things.filter(({ isNew }) => isNew === true);
  if (things.length === 0) io.stdout("Nothing is in your home yet.\n");
  for (const [room, its] of groupedBy(placed, (one) => one.room))
    io.stdout(`${room === undefined ? "In no room" : terminalText(room)}\n${its.map(lineOf).join("")}`);
  if (waiting.length > 0)
    io.stdout(`Waiting for a room: tavi home place <id> --room <room> --name <name>\n${waiting.map(lineOf).join("")}`);
  for (const by of down) io.stdout(`${by} cannot be reached now.\n`);
  const { bySentence, byModel } = changed;
  if (bySentence + byModel > 0)
    io.stdout(`Changed from chats and boards since Tavi started: ${String(bySentence)} at once, ${String(byModel)} by the model.\n`);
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

function payloadOf({ action, thing = "", room, kind, trait, value, name, holds, withOthers, url }: HomeCliOptions): ThingsPayload {
  if (action === "undo" || action === "find") return { action };
  if (action === "blink") return { action, id: thing };
  if (action === "remove") return { action, id: thing, ...definedOnly({ withOthers }) };
  if (action === "server") return { action, name: thing, url: url ?? null };
  if (action === "place") return { action: "change", id: thing, ...definedOnly({ name, room, holds }) };
  if (trait === undefined || value === undefined) return { action: "list" };
  return { action: "set", trait, value, ...definedOnly({ thing: thing === "" ? undefined : thing, room, kind }) };
}

const STAGE_WORDS: Readonly<Record<ThingAddStage, string>> = {
  finding: "Looking for it",
  securing: "Making sure that it is the one with this code",
  joining: "Bringing it onto the home's network",
  finishing: "Asking what it can do",
};
const FAIL_WORDS: Readonly<Record<ThingAddFail, string>> = {
  notFound:
    "It was not found. Is it on, near, and waiting to be added? One that another app has already is to be shared from there, and that app shows a new code",
  badCode: "The code is not its code. Look at it again, or scan the QR code and give what it says",
  full: "It is in as many homes as it can be. Take it out of one of them first",
  noBluetooth:
    "One that is on no network yet is reached by Bluetooth, which this computer has none of. Add it with your phone's own app first, and share it from there",
  notJoined:
    "It did not come onto the network. Is the Wi-Fi's password right, and is it one that the thing can use? Many use 2.4 GHz alone",
  stopped: "It was stopped",
  failed: "It did not work, and it did not say why. Turn it off and on, and try again",
};
/** How often the owner is asked how it goes. */
const ADDING_LOOK_MS = 500;

/** Asked for where somebody can type it, and read where a program gives it. */
async function wifiPassword(name: string, io: CliIo): Promise<string> {
  if (!io.isTty) return await readStdinLine(AbortSignal.timeout(STDIN_WITHIN_MS));
  const { createTerminalPrompter } = await import("../onboard/prompter.js");
  const prompter = await createTerminalPrompter({ input: process.stdin, write: io.stdout });
  try {
    return await prompter.text({ label: `The password of ${terminalText(name)}`, secret: true, exact: true });
  } finally {
    prompter.close();
  }
}
const STDIN_WITHIN_MS = 10_000;

/** Adds a thing and says how it goes, until it is there or it failed. */
async function addThing({ dataDirectory, thing = "", wifi, format }: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  const network = wifi === undefined ? undefined : { name: wifi, password: await wifiPassword(wifi, io) };
  return await runFamily(dataDirectory, "things", io, {
    label: "tavi home add",
    mutates: true,
    timeoutMs: ADD_BEGINS_WITHIN_MS,
    build: () => ({ action: "add", code: thing, ...definedOnly({ wifi: network }) }),
    render: async (begun, client) => {
      const ask = async (payload: ThingsPayload): Promise<unknown> => {
        const answer = await client.request("things", payload, prefixedId("things"), { timeoutMs: ADD_BEGINS_WITHIN_MS });
        if (!answer.ok) throw new Error(answer.error?.message ?? "the owner did not answer");
        return answer.result;
      };
      let now = begun as ThingsAdding;
      let said: ThingAddStage | undefined;
      while (now.how === "going") {
        if (said !== now.stage && format !== "json") io.stdout(`${STAGE_WORDS[now.stage]}\n`);
        said = now.stage;
        await sleep(ADDING_LOOK_MS);
        now = (await ask({ action: "adding", job: now.job })) as ThingsAdding;
      }
      if (format === "json") emitJson(io, now);
      if (now.how === "failed") {
        if (format !== "json") io.stderr(`${FAIL_WORDS[now.why ?? "failed"]}.\n`);
        return EXIT.taskFailed;
      }
      if (format === "json") return EXIT.ok;
      const { things } = (await ask({ action: "list" })) as ThingsList;
      const came = things.filter(({ id }) => now.things?.includes(id) === true);
      // Said once, with the first of them.
      const isFirst = !things.some(({ id }) => id.startsWith("matter:home/") && now.things?.includes(id) !== true);
      io.stdout(
        came.length === 0
          ? "It is added. It has nothing yet that Tavi can use.\n"
          : `It is added. Say where it is: tavi home place <id> --room <room> --name <name>\n${came.map(lineOf).join("")}`,
      );
      if (isFirst && came.length > 0)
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
function printRemoved({ isTold, names }: ThingsRemoved, io: CliIo): void {
  io.stdout(`${terminalText(names.join(", "))}: taken out of your home\n`);
  if (!isTold) io.stdout("It did not answer, so it still believes that it is yours: reset it before another home can have it.\n");
}

export async function homeCliCommand(options: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  const { dataDirectory, action, room, format = "text" } = options;
  if (action === "add") return await addThing(options, io);
  return await runFamily(dataDirectory, "things", io, {
    label: `tavi home ${action}`,
    mutates: action !== "list" && action !== "find" && action !== "blink",
    ...(action === "find" || action === "remove" ? { timeoutMs: ADD_BEGINS_WITHIN_MS } : {}),
    build: () => payloadOf(options),
    render: (result) => {
      if (action === "find" || action === "blink" || action === "remove") {
        if (format === "json") emitJson(io, result);
        else if (action === "find") printFound(result as ThingsFound, io);
        else if (action === "remove") printRemoved(result as ThingsRemoved, io);
        else io.stdout((result as ThingsBlinked).blinks ? "It blinks now.\n" : "It cannot show which one it is.\n");
        return EXIT.ok;
      }
      if (action !== "list" && action !== "place" && action !== "server") {
        const set = result as ThingsSet;
        if (format === "text") return printSet(set, io);
        emitJson(io, set);
        return isAllDone(set) ? EXIT.ok : EXIT.taskFailed;
      }
      let list = result as ThingsList;
      if (action === "list" && room !== undefined && room !== "all") {
        const rooms = list.rooms.map((one, at) => ({
          id: `r${String(at + 1)}`,
          name: one.name,
          ...definedOnly({ also: one.also === undefined ? undefined : [...one.also] }),
        }));
        const meant = roomCalled({ rooms }, room);
        if ("wrong" in meant) {
          io.stderr(`tavi home: ${terminalText(englishOf(textRef(meant.key, meant.params)))}\n`);
          return EXIT.usage;
        }
        list = { ...list, things: list.things.filter((one) => one.room === meant.name) };
      }
      if (format === "json") emitJson(io, list);
      else printList(list, io);
      return EXIT.ok;
    },
    failed: configFailureReporter(format, io),
    offline: async () => needsOwner(io),
  });
}
