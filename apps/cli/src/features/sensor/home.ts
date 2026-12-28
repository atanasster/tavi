import {
  BOARD_SENSOR_SOURCE,
  HOME_COMFORT_KINDS,
  HOME_COMFORTABLE,
  HOME_READING_KINDS,
  HOME_SENSORS_MESSAGE,
  HomeNameSchema,
  HomeSensorIdSchema,
  HomeSensorsSchema,
  homeFactOf,
  homeShowOf,
  isOtherKind,
  isReadingKind,
  type HomeComfortable,
  HomeComfortableSchema,
  type HomeComfortKind,
  type HomeHistoryKeep,
  type HomeSensors,
  type NamedSensor,
  type SensorSources,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import type { SensorCliOptions } from "./parse.js";
import { readSensorSetting, saveSensorSetting } from "./setting.js";

/**
 * `tavi sensor place|unplace|room|home|history|comfortable`: the home's rooms, which sensor is what in them, which readings
 * are remembered and what is comfortable (`sensor.home`). A person says each: what a home system calls a sensor is text of somebody else's, and "ZG-204ZL occupancy" is nobody's bedroom.
 */

const NOTHING: HomeSensors = { rooms: [], sensors: [] };

/** Why a command did nothing, for the person: a usage error's exit. */
class Refused extends Error {}

/**
 * A sensor as it is kept, with the source it is read through: an endpoint is a Matter server's, any other path a reading of
 * a device served by name, and the rest the home system's that is read.
 */
function homeSensorId(said: string, sources: SensorSources): string {
  const id = said.includes(":")
    ? said
    : said.includes("/")
      ? `${/^\d+\/\d+$/.test(said) ? "matter" : BOARD_SENSOR_SOURCE}:${said}`
      : `${sources["home-assistant"] === undefined && sources.mqtt !== undefined ? "mqtt" : "ha"}:${said}`;
  if (!HomeSensorIdSchema.safeParse(id).success)
    throw new Refused(
      `${JSON.stringify(said)} is not a sensor: give an entity id, such as binary_sensor.front_door, a Matter endpoint, such as 4/1, or a reading of a device of yours, such as greenhouse/coach/air.temp`,
    );
  return id;
}

const nameOf = (flag: string, said: string | undefined): string | undefined => {
  if (said !== undefined && !HomeNameSchema.safeParse(said).success)
    throw new Refused(`${flag} takes a name of 1 to 32 characters, on one line and at most 64 bytes, received ${JSON.stringify(said)}`);
  return said;
};

/** Without the rooms that nothing is in any more. */
export const withoutEmpty = ({ rooms, sensors, ...rest }: HomeSensors): HomeSensors => ({
  ...rest,
  rooms: rooms.filter(({ name }) => sensors.some(({ room }) => room === name)),
  sensors,
});

/** Where nothing of it is said, no word that it was. */
const comfortSaid = (comfortable: HomeComfortable) => (Object.keys(comfortable).length === 0 ? {} : { comfortable });
/**
 * `home` with what is comfortable in it, or in one of its rooms. `isRange`: a range was said just now, by which that room is
 * from now on, and not outside.
 */
export function comfortableIn(
  home: HomeSensors,
  room: string | undefined,
  said: { readonly comfortable: HomeComfortable; readonly outside: boolean | undefined; readonly isRange: boolean },
): HomeSensors {
  if (room === undefined) {
    const { comfortable: _before, ...rest } = home;
    return { ...rest, ...comfortSaid(said.comfortable) };
  }
  return {
    ...home,
    rooms: home.rooms.map((one) => {
      if (one.name !== room) return one;
      const { comfortable: _before, outside: was, ...rest } = one;
      const outside = said.outside ?? (said.isRange ? false : was === true);
      return { ...rest, ...comfortSaid(said.comfortable), ...(outside ? { outside } : {}) };
    }),
  };
}

type HomeEdit = Pick<
  SensorCliOptions,
  "action" | "sensor" | "is" | "name" | "battery" | "room" | "picture" | "rename" | "at" | "kinds" | "keep" | "outside" | HomeComfortKind
>;

/** `home` once the command is carried out; throws `Refused`, saying why, where it cannot be. */
function editedHome(home: HomeSensors, edit: HomeEdit, sources: SensorSources): HomeSensors {
  if (edit.action === "room") {
    const { room = "", picture } = edit;
    const from = home.rooms.findIndex(({ name }) => name === room);
    const before = home.rooms[from];
    if (before === undefined) throw new Refused(`there is no room ${JSON.stringify(room)}; tavi sensor home lists them`);
    const name = nameOf("--rename", edit.rename) ?? room;
    if (name !== room && home.rooms.some((one) => one.name === name)) throw new Refused(`there is a room ${JSON.stringify(name)} already`);
    const rooms = home.rooms.filter((one) => one !== before);
    rooms.splice(edit.at === undefined ? from : edit.at - 1, 0, { ...before, name, ...definedOnly({ picture }) });
    return { ...home, rooms, sensors: home.sensors.map((one) => (one.room === room ? { ...one, room: name } : one)) };
  }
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
    const { room } = edit;
    const its = home.rooms.find(({ name }) => name === room);
    if (room !== undefined && its === undefined) throw new Refused(`there is no room ${JSON.stringify(room)}; tavi sensor home lists them`);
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
    return comfortableIn(home, room, { comfortable, outside: edit.outside, isRange });
  }
  const sensor = homeSensorId(edit.sensor ?? "", sources);
  const theirs = (one: NamedSensor): boolean => one.sensor === sensor && (edit.is === undefined || one.is === edit.is);
  if (edit.action === "unplace") {
    if (!home.sensors.some(theirs)) throw new Refused(`${sensor} has no place; tavi sensor home lists those that have`);
    return withoutEmpty({ ...home, sensors: home.sensors.filter((one) => !theirs(one)) });
  }
  const { is } = edit;
  if (is === undefined) throw new Refused("say what it is with --is");
  // Its unit and its name are in the device's own description, which its page reads.
  if (isOtherKind(is))
    throw new Refused("what else a device of yours measures is given its room on the device's page, or in the phone app");
  const room = nameOf("--room", edit.room);
  const name = nameOf("--name", edit.name);
  if (room === undefined && (homeShowOf(is) === is || name === undefined))
    throw new Refused(
      homeShowOf(is) === is
        ? `say which room it is in with --room: a ${is} sensor is shown there`
        : "say what it is called with --name, or its room with --room",
    );
  const other = home.sensors.find((one) => homeShowOf(is) === is && one.is === is && one.room === room && one.sensor !== sensor);
  if (other !== undefined)
    throw new Refused(
      `${JSON.stringify(room)} has a ${is} sensor already, ${other.sensor}: take it out first with tavi sensor unplace ${other.sensor} --is ${is}`,
    );
  const battery = edit.battery === undefined ? undefined : homeSensorId(edit.battery, sources);
  if (battery?.startsWith("matter:") === true)
    throw new Refused("no battery is read from a Matter server yet: leave --battery out, and look at the sensor's battery yourself");
  if (battery?.startsWith(`${BOARD_SENSOR_SOURCE}:`) === true)
    throw new Refused("a device's own battery is on its page, and is no sensor's here: leave --battery out");
  if (sensor.startsWith(`${BOARD_SENSOR_SOURCE}:`) && !isReadingKind(is))
    throw new Refused(`a reading of a device is a number: place it as one of ${HOME_READING_KINDS.join(", ")}`);
  const placed: NamedSensor = { sensor, is, ...definedOnly({ room, name, battery }) };
  // A door that is a window after all is the same one: both say whether it is open.
  const at = home.sensors.findIndex((one) => one.sensor === sensor && homeFactOf(one.is) === homeFactOf(is));
  const next = withoutEmpty({
    ...home,
    rooms: room === undefined || home.rooms.some((one) => one.name === room) ? home.rooms : [...home.rooms, { name: room }],
    sensors: at === -1 ? [...home.sensors, placed] : home.sensors.map((one, index) => (index === at ? placed : one)),
  });
  if (!HomeSensorsSchema.safeParse(next).success) throw new Refused(`it does not fit: ${HOME_SENSORS_MESSAGE}`);
  return next;
}

const sensorLine = ({ sensor, is, name, battery }: NamedSensor): string =>
  `  ${is}${name === undefined ? "" : ` ${JSON.stringify(name)}`}: ${sensor}${battery === undefined ? "" : `, battery ${battery}`}\n`;

/** The home as `sensor home` prints it: each room with its sensors, then those of no room. */
function homeText({ rooms, sensors }: HomeSensors): string {
  if (sensors.length === 0) return "No sensor has a place yet. Give one its place with tavi sensor place.\n";
  const none = sensors.filter(({ room }) => room === undefined);
  return [
    ...rooms.map(
      ({ name, picture }) =>
        `${name}${picture === undefined ? "" : ` (${picture})`}\n${sensors
          .filter(({ room }) => room === name)
          .map(sensorLine)
          .join("")}`,
    ),
    ...(none.length === 0 ? [] : [`In no room\n${none.map(sensorLine).join("")}`]),
  ].join("");
}

const KEPT = {
  month: "every ten minutes for 30 days",
  year: "every ten minutes for 30 days, and every hour for a year",
} as const satisfies Record<HomeHistoryKeep, string>;

/** What is remembered, as `sensor history` prints it. */
function historyText({ sensors, history }: HomeSensors): string {
  if (history === undefined) return "No reading is remembered. Choose which with tavi sensor history --kinds <kinds>.\n";
  const none = history.kinds.filter((kind) => !sensors.some(({ is }) => is === kind));
  return `Remembered: ${history.kinds.join(", ")}, ${KEPT[history.keep]}.\n${
    none.length === 0 ? "" : `No sensor of ${none.join(", ")} has a place yet: give it one with tavi sensor place.\n`
  }${history.kinds.includes("co2") ? "CO₂ over a day also shows when somebody was in a room.\n" : ""}`;
}

/** What is comfortable, whether a person said so or not. */
const comfortableOf = ({ comfortable }: HomeSensors) => ({
  temperature: comfortable?.temperature ?? HOME_COMFORTABLE.temperature,
  humidity: comfortable?.humidity ?? HOME_COMFORTABLE.humidity,
});
/** With the rooms where it is otherwise; or of one room alone. */
function comfortsOf(home: HomeSensors, room?: string) {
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
function comfortableText(home: HomeSensors, room?: string): string {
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
  const read = await readSensorSetting(options.dataDirectory, "sensor.home", io);
  if (read.code !== EXIT.ok) return read.code;
  const home = read.value ?? NOTHING;
  const { action } = options;
  const print = (shown: HomeSensors, room?: string): void => {
    const [told, text] =
      action === "history"
        ? [shown.history ?? null, historyText]
        : action === "comfortable"
          ? [comfortsOf(shown, room), (all: HomeSensors) => comfortableText(all, room)]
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
    const { room } = options;
    if (room !== undefined && !home.rooms.some(({ name }) => name === room)) {
      io.stderr(`sensor ${action}: there is no room ${JSON.stringify(room)}; tavi sensor home lists them\n`);
      return EXIT.usage;
    }
    print(home, room);
    return EXIT.ok;
  }
  const sources = await readSensorSetting(options.dataDirectory, "sensor.sources", io);
  if (sources.code !== EXIT.ok) return sources.code;
  let next: HomeSensors;
  try {
    next = editedHome(home, options, sources.value ?? {});
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    io.stderr(`sensor ${options.action}: ${error.message}\n`);
    return EXIT.usage;
  }
  const code = await saveSensorSetting(options.dataDirectory, "sensor.home", next, read.revision, io);
  if (code !== EXIT.ok) return code;
  print(next);
  if (options.action === "place" && options.format !== "json") {
    const isBoards = next.sensors.some(
      ({ sensor }) => sensor === homeSensorId(options.sensor ?? "", sources.value ?? {}) && sensor.startsWith(`${BOARD_SENSOR_SOURCE}:`),
    );
    if (!isBoards && Object.keys(sources.value ?? {}).length === 0)
      io.stdout("No home system is read yet: add one with tavi sensor source add.\n");
    io.stdout("A device shows it once you turn its kind on: tavi device shows <id> --kinds <kinds>\n");
  }
  return EXIT.ok;
}
