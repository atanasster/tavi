import { englishOf, textRef, type ThingNow, type ThingsList, type ThingsPayload, type ThingsSet } from "@tavi/contracts";
import { definedOnly, groupedBy } from "@tavi/contracts/util";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { configFailureReporter, runFamily } from "../../cli/owner.js";
import { emitJson } from "../../cli/output.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { terminalText } from "../../shared/terminal-text.js";
import { roomCalled } from "./meant.js";
import type { HomeCliOptions } from "./parse.js";

/** `tavi home`: the home's lights, plugs, switches and meters at the running owner, which alone hears of them. */

const STATE_WORDS: Readonly<Record<ThingNow["state"], string | undefined>> = {
  there: undefined,
  away: "does not answer",
  down: "cannot be reached",
  gone: "was taken out where it came from",
  unknown: "not heard of yet",
};

function valueWords({ trait, value }: ThingNow["has"][number]): string | undefined {
  if (value === undefined || trait === "voltage" || trait === "current") return undefined;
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

function printList({ things, down }: ThingsList, io: CliIo): void {
  const placed = things.filter(({ isNew }) => isNew !== true);
  const waiting = things.filter(({ isNew }) => isNew === true);
  if (things.length === 0) io.stdout("Nothing is in your home yet.\n");
  for (const [room, its] of groupedBy(placed, (one) => one.room))
    io.stdout(`${room === undefined ? "In no room" : terminalText(room)}\n${its.map(lineOf).join("")}`);
  if (waiting.length > 0)
    io.stdout(`Waiting for a room: tavi home place <id> --room <room> --name <name>\n${waiting.map(lineOf).join("")}`);
  for (const by of down) io.stdout(`${by} cannot be reached now.\n`);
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

function payloadOf({ action, thing, room, kind, trait, value, name, holds }: HomeCliOptions): ThingsPayload {
  if (action === "undo") return { action };
  if (action === "place") return { action: "change", id: thing ?? "", ...definedOnly({ name, room, holds }) };
  if (trait === undefined || value === undefined) return { action: "list" };
  return { action: "set", trait, value, ...definedOnly({ thing, room, kind }) };
}

export async function homeCliCommand(options: ResolvedDataDirectory<HomeCliOptions>, io: CliIo): Promise<number> {
  const { dataDirectory, action, room, format = "text" } = options;
  return await runFamily(dataDirectory, "things", io, {
    label: `tavi home ${action}`,
    mutates: action !== "list",
    build: () => payloadOf(options),
    render: (result) => {
      if (action !== "list" && action !== "place") {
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
    offline: async () => {
      io.stderr("tavi home: how your lights and plugs are is known while Tavi runs: start it with tavi serve\n");
      return EXIT.unavailable;
    },
  });
}
