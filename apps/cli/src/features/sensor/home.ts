import {
  deviceKey,
  MATTER_ENDPOINT_PATTERN,
  BOARD_SENSOR_SOURCE,
  HOME_COMFORT_KINDS,
  HOME_COMFORTABLE,
  HOME_MESSAGE,
  HOME_ROOM_ALSO_MAX,
  HOME_ROOMS_MAX,
  HomeNameSchema,
  HomeSchema,
  HomeThingIdSchema,
  homeFactOf,
  homeShowOf,
  isKindWord,
  isOtherKind,
  isThingTrait,
  newPlace,
  NO_HOME,
  partSensorId,
  placeCalled,
  placesOf,
  type Home,
  type HomeComfortable,
  HomeComfortableSchema,
  type HomeComfortKind,
  type HomeHistoryKeep,
  type HomePlace,
  type HomePlaces,
  type HomeThing,
  type NamedSensor,
  type SensorSources,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import type { SensorCliOptions } from "./parse.js";
import { comfortableIn, sensorsEdited } from "./home-rooms.js";
import { readSensorSetting, saveSensorSetting } from "./setting.js";

/**
 * `tavi sensor place|unplace|room|home|history|comfortable`: the home's rooms, which sensor is what in them, which readings
 * are remembered and what is comfortable (`home`). A person says each: what a home system calls a sensor is text of somebody else's, and "ZG-204ZL occupancy" is nobody's bedroom.
 */

/** Why a command did nothing, for the person: a usage error's exit. */
class Refused extends Error {}

/**
 * A sensor as it is kept, with the source it is read through: an endpoint is a Matter server's, any other path a sensor of
 * a device served by name, and the rest the home system's that is read.
 */
function homeSensorId(said: string, sources: SensorSources, home: HomePlaces): string {
  const id = said.includes(":")
    ? said
    : said.includes("/")
      ? `${/^\d+\/\d+$/.test(said) ? "matter" : BOARD_SENSOR_SOURCE}:${said}`
      : `${sources["home-assistant"] === undefined && sources.mqtt !== undefined ? "mqtt" : "ha"}:${said}`;
  const [source, own = ""] = id.split(/:(.*)/s);
  // What nothing reads would be kept, and never heard of.
  const isRead = source === "matter" ? MATTER_ENDPOINT_PATTERN.test(own) : ["ha", "mqtt", BOARD_SENSOR_SOURCE].includes(source ?? "");
  if (!HomeThingIdSchema.safeParse(id).success || !(isRead || home.sensors.some(({ sensor }) => sensor === id)))
    throw new Refused(
      `${JSON.stringify(said)} is not a sensor: give an entity id, such as binary_sensor.front_door, a Matter endpoint, such as 4/1, or a sensor of a device of yours, such as greenhouse/coach/air.temp`,
    );
  return id;
}

const nameOf = (flag: string, given: string | undefined): string | undefined => {
  const said = given?.trim();
  if (said !== undefined && !HomeNameSchema.safeParse(said).success)
    throw new Refused(`${flag} takes a name of 1 to 32 characters, on one line and at most 64 bytes, received ${JSON.stringify(said)}`);
  return said;
};

type HomeEdit = Pick<
  SensorCliOptions,
  | "action"
  | "sensor"
  | "is"
  | "name"
  | "battery"
  | "room"
  | "picture"
  | "rename"
  | "at"
  | "kinds"
  | "keep"
  | "outside"
  | "also"
  | "add"
  | "remove"
  | HomeComfortKind
>;

const noRoom = (room: string | undefined): Refused => new Refused(`there is no room ${JSON.stringify(room)}; tavi sensor home lists them`);

/** `home` with one of its rooms added, changed or taken out. */
function editedRoom(home: Home, edit: HomeEdit): Home {
  const { picture, at } = edit;
  const room = (edit.room ?? "").trim();
  const there = placeCalled(home.rooms, room);
  if (edit.add === true && there !== undefined) throw new Refused(`there is a room ${JSON.stringify(there.name)} already`);
  if (edit.add === true && home.rooms.length >= HOME_ROOMS_MAX)
    throw new Refused(`the home has ${String(HOME_ROOMS_MAX)} rooms already, which is as many as it can`);
  const before = edit.add === true ? newPlace(home.rooms, nameOf("sensor room", room) ?? room) : there;
  if (before === undefined)
    throw new Refused(`there is no room ${JSON.stringify(room)}; add it with --add, or see them with tavi sensor home`);
  const others = home.rooms.filter((one) => one !== before);
  if (edit.remove === true) {
    const its = home.things.filter((thing) => thing.room === before.name);
    if (its.length > 0)
      throw new Refused(`${JSON.stringify(before.name)} is not empty: ${its.map(({ id }) => id).join(", ")}; move or take out those first`);
    return { ...home, rooms: others };
  }
  const name = nameOf("--rename", edit.rename) ?? before.name;
  const also =
    edit.also?.flatMap((one) => nameOf("--also", one) ?? []) ??
    // One of its other names that is its name now is no other name.
    (before.also ?? []).filter((one) => deviceKey(one) !== deviceKey(name));
  if (also.length > HOME_ROOM_ALSO_MAX) throw new Refused(`a room has at most ${String(HOME_ROOM_ALSO_MAX)} other names`);
  for (const called of [name, ...also]) {
    const taken = placeCalled(others, called);
    if (taken !== undefined) throw new Refused(`${JSON.stringify(called)} is the room ${JSON.stringify(taken.name)} already`);
  }
  const { also: _also, ...rest } = before;
  const next: HomePlace = { ...rest, name, ...(also.length === 0 ? {} : { also: [...also] }), ...definedOnly({ picture }) };
  return {
    ...home,
    rooms: others.toSpliced(at === undefined ? (there === undefined ? others.length : home.rooms.indexOf(before)) : at - 1, 0, next),
    things: home.things.map((thing) => (thing.room === before.name ? { ...thing, room: name } : thing)),
  };
}

/** `home` once the command is carried out; throws `Refused`, saying why, where it cannot be. */
function editedHome(home: Home, edit: HomeEdit, sources: SensorSources): Home {
  const next = edit.action === "room" ? editedRoom(home, edit) : changedHome(home, edit, sources);
  if (!HomeSchema.safeParse(next).success) throw new Refused(`it does not fit: ${HOME_MESSAGE}`);
  return next;
}
function changedHome(home: Home, edit: HomeEdit, sources: SensorSources): Home {
  if (edit.action === "history") {
    const { history, ...rest } = home;
    const kinds = edit.kinds ?? history?.kinds ?? [];
    if (kinds.length === 0) {
      if (edit.keep !== undefined) throw new Refused("say which readings to remember with --kinds, such as --kinds temperature,humidity");
      return rest;
    }
    return { ...rest, history: { kinds: [...new Set(kinds)], keep: edit.keep ?? history?.keep ?? "month" } };
  }
  if (edit.action === "comfortable") {
    const its = edit.room === undefined ? undefined : placeCalled(home.rooms, edit.room);
    if (edit.room !== undefined && its === undefined) throw noRoom(edit.room);
    const comfortable: HomeComfortable = { ...(its ?? home).comfortable };
    for (const kind of HOME_COMFORT_KINDS) {
      const range = edit[kind];
      if (range === "usual") delete comfortable[kind];
      else if (range !== undefined) comfortable[kind] = [...range];
    }
    if (!HomeComfortableSchema.safeParse(comfortable).success)
      throw new Refused(
        "a temperature is from 5 to 35 °C, by the half, and a humidity from 0 to 100%, whole; each with the lower one first",
      );
    const isRange = [edit.temperature, edit.humidity].some((range) => range !== undefined && range !== "usual");
    if (edit.outside === true && isRange) throw new Refused("a room that is outside has no range: say one or the other");
    const { comfortable: _before, ...rest } = home;
    return { ...rest, ...comfortableIn(home, its?.name, { comfortable, outside: edit.outside, isRange }) };
  }
  return sensorsEdited(home, (places) => placed(places, edit, sources));
}

/** `home` with a sensor given its place, or with that taken from it. */
function placed(home: HomePlaces, edit: HomeEdit, sources: SensorSources): HomePlaces {
  const sensor = homeSensorId(edit.sensor ?? "", sources, home);
  const theirs = (one: NamedSensor): boolean => one.sensor === sensor && (edit.is === undefined || one.is === edit.is);
  if (edit.action === "unplace") {
    if (!home.sensors.some(theirs)) throw new Refused(`${sensor} has no place; tavi sensor home lists those that have`);
    return { ...home, sensors: home.sensors.filter((one) => !theirs(one)) };
  }
  const { is } = edit;
  if (is === undefined) throw new Refused("say what it is with --is");
  // Its unit and its name are in the device's own description, which its page reads.
  if (isOtherKind(is))
    throw new Refused("what else a device of yours measures is given its room on the device's page, or in the phone app");
  // A door that is a window after all is the same one: both say whether it is open.
  const at = home.sensors.findIndex((other) => other.sensor === sensor && homeFactOf(other.is) === homeFactOf(is));
  // What else it is besides goes by the name it has, where it is.
  const same = at === -1 ? home.sensors.find((other) => other.sensor === sensor) : undefined;
  const said = nameOf("--room", edit.room) ?? same?.room;
  const there = said === undefined ? undefined : placeCalled(home.rooms, said);
  const room = there?.name ?? said;
  const name = nameOf("--name", edit.name) ?? same?.name;
  if (room === undefined && (homeShowOf(is) === is || name === undefined))
    throw new Refused(
      homeShowOf(is) === is
        ? `say which room it is in with --room: a ${is} sensor is shown there`
        : "say what it is called with --name, or its room with --room",
    );
  if (room !== undefined && there === undefined && home.rooms.length >= HOME_ROOMS_MAX)
    throw new Refused(`the home has ${String(HOME_ROOMS_MAX)} rooms already, which is as many as it can`);
  const battery = edit.battery === undefined ? undefined : homeSensorId(edit.battery, sources, home);
  if (battery?.startsWith("matter:") === true)
    throw new Refused("no battery is read from a Matter server yet: leave --battery out, and look at the sensor's battery yourself");
  if (battery?.startsWith(`${BOARD_SENSOR_SOURCE}:`) === true)
    throw new Refused("a device's own battery is on its page, and is no sensor's here: leave --battery out");
  const one: NamedSensor = { sensor, is, ...definedOnly({ room, name, battery: battery ?? same?.battery }) };
  return {
    ...home,
    rooms: room === undefined || there !== undefined ? home.rooms : [...home.rooms, newPlace(home.rooms, room)],
    sensors: at === -1 ? [...home.sensors, one] : home.sensors.map((other, index) => (index === at ? one : other)),
  };
}

/** One thing as `sensor home` prints it: a line for each kind of sensor that it is, and one for what others made. */
const thingLines = ({ id, kind, name, battery, has }: HomeThing): string => {
  const called = name === undefined ? "" : ` ${JSON.stringify(name)}`;
  const sensors = has.flatMap(({ part, is }) => (isThingTrait(is) ? [] : [{ sensor: partSensorId(id, part), is }]));
  return [
    ...(kind === "sensor" ? [] : [`  ${kind}${called}: ${id}\n`]),
    ...sensors.map(({ sensor, is }) => `  ${is}${called}: ${sensor}${battery === undefined ? "" : `, battery ${battery}`}\n`),
  ].join("");
};

/** The home as `sensor home` prints it: each room with what is in it, then what is in none. */
function homeText({ rooms, things }: Home): string {
  if (things.length === 0 && rooms.length === 0) return "Nothing has a place yet. Give a sensor one with tavi sensor place.\n";
  const none = things.filter(({ room }) => room === undefined);
  const about = ({ also = [], picture }: HomePlace): string => {
    const words = [...(also.length === 0 ? [] : [`also ${also.join(", ")}`]), ...(picture === undefined ? [] : [picture])];
    return words.length === 0 ? "" : ` (${words.join("; ")})`;
  };
  return [
    ...rooms.map(
      (room) =>
        `${room.name}${about(room)}\n${things
          .filter((thing) => thing.room === room.name)
          .map(thingLines)
          .join("")}`,
    ),
    ...(none.length === 0 ? [] : [`In no room\n${none.map(thingLines).join("")}`]),
  ].join("");
}

const KEPT = {
  month: "every ten minutes for 30 days",
  year: "every ten minutes for 30 days, and every hour for a year",
} as const satisfies Record<HomeHistoryKeep, string>;

/** What is remembered, as `sensor history` prints it. */
function historyText(home: Home): string {
  const { sensors, history } = placesOf(home);
  if (history === undefined) return "No reading is remembered. Choose which with tavi sensor history --kinds <kinds>.\n";
  const none = history.kinds.filter((kind) => !sensors.some(({ is }) => is === kind));
  return `Remembered: ${history.kinds.join(", ")}, ${KEPT[history.keep]}.\n${
    none.length === 0 ? "" : `No sensor of ${none.join(", ")} has a place yet: give it one with tavi sensor place.\n`
  }${history.kinds.includes("co2") ? "CO₂ over a day also shows when somebody was in a room.\n" : ""}`;
}

/** What is comfortable, whether a person said so or not. */
const comfortableOf = ({ comfortable }: Pick<Home, "comfortable">) => ({
  temperature: comfortable?.temperature ?? HOME_COMFORTABLE.temperature,
  humidity: comfortable?.humidity ?? HOME_COMFORTABLE.humidity,
});
/** With the rooms where it is otherwise; or of one room alone. */
function comfortsOf(home: Home, room?: string) {
  if (room !== undefined) {
    const { comfortable, outside } = home.rooms.find(({ name }) => name === room) ?? {};
    return outside === true ? { outside } : { ...comfortableOf(home), ...definedOnly({ ...comfortable }) };
  }
  const rooms = home.rooms.flatMap(({ name, comfortable, outside }) =>
    comfortable === undefined && outside === undefined ? [] : [{ name, ...definedOnly({ comfortable, outside }) }],
  );
  return { ...comfortableOf(home), ...(rooms.length === 0 ? {} : { rooms }) };
}
/** The same as `sensor comfortable` prints it, of one room or of all. */
function comfortableText(home: Home, room?: string): string {
  const said = (of: HomeComfortable): string => {
    const { temperature, humidity } = { ...comfortableOf(home), ...definedOnly(of) };
    return `${temperature.join(" to ")} °C, and ${humidity.join(" to ")}% humidity`;
  };
  return [
    ...(room === undefined ? [`Comfortable: ${said({})}.\n`] : []),
    ...home.rooms.flatMap(({ name, comfortable, outside }) =>
      (room === undefined ? comfortable === undefined && outside === undefined : name !== room)
        ? []
        : [outside === true ? `${name}: outside.\n` : `${name}: ${said(comfortable ?? {})}.\n`],
    ),
  ].join("");
}

export async function homeCommand(options: ResolvedDataDirectory<SensorCliOptions>, io: CliIo): Promise<number> {
  const read = await readSensorSetting(options.dataDirectory, "home", io);
  if (read.code !== EXIT.ok) return read.code;
  const home = read.value ?? NO_HOME;
  const { action } = options;
  const print = (shown: Home, room?: string): void => {
    const [told, text] =
      action === "history"
        ? [shown.history ?? null, historyText]
        : action === "comfortable"
          ? [comfortsOf(shown, room), (all: Home) => comfortableText(all, room)]
          : [shown, homeText];
    io.stdout(options.format === "json" ? `${JSON.stringify(told, null, 2)}\n` : text(shown));
  };
  const changes =
    action === "history"
      ? options.kinds !== undefined || options.keep !== undefined
      : action === "comfortable"
        ? options.temperature !== undefined || options.humidity !== undefined || options.outside !== undefined
        : action !== "home";
  if (!changes) {
    const room = options.room === undefined ? undefined : placeCalled(home.rooms, options.room);
    if (options.room !== undefined && room === undefined) {
      io.stderr(`sensor ${action}: ${noRoom(options.room).message}\n`);
      return EXIT.usage;
    }
    print(home, room?.name);
    return EXIT.ok;
  }
  const sources = await readSensorSetting(options.dataDirectory, "sensor.sources", io);
  if (sources.code !== EXIT.ok) return sources.code;
  let next: Home;
  try {
    next = editedHome(home, options, sources.value ?? {});
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    io.stderr(`sensor ${options.action}: ${error.message}\n`);
    return EXIT.usage;
  }
  const code = await saveSensorSetting(options.dataDirectory, "home", next, read.revision, io);
  if (code !== EXIT.ok) return code;
  print(next);
  if (options.format !== "json") {
    const before = new Set(home.rooms.flatMap(({ name, also = [] }) => [name, ...also]));
    for (const word of next.rooms.flatMap(({ name, also = [] }) => [name, ...also]))
      if (!before.has(word) && isKindWord(word))
        io.stdout(`${JSON.stringify(word)} is also what a kind of thing is called: another name would be told apart more easily.\n`);
  }
  if (options.action === "place" && options.format !== "json") {
    const isBoards = homeSensorId(options.sensor ?? "", sources.value ?? {}, placesOf(next)).startsWith(`${BOARD_SENSOR_SOURCE}:`);
    if (!isBoards && Object.keys(sources.value ?? {}).length === 0)
      io.stdout("No home system is read yet: add one with tavi sensor source add.\n");
    io.stdout("A device shows it once you turn its kind on: tavi device shows <id> --kinds <kinds>\n");
  }
  return EXIT.ok;
}
