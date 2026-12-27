import {
  HOME_SENSORS_MESSAGE,
  HomeNameSchema,
  HomeSensorIdSchema,
  HomeSensorsSchema,
  homeFactOf,
  homeShowOf,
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
 * `tavi sensor place|unplace|room|home|history`: the home's rooms, which sensor is what in them, and which readings are
 * remembered (`sensor.home`). A person
 * says each: what a home system calls a sensor is text of somebody else's, and "ZG-204ZL occupancy" is nobody's bedroom.
 */

const NOTHING: HomeSensors = { rooms: [], sensors: [] };

/** Why a command did nothing, for the person: a usage error's exit. */
class Refused extends Error {}

/** A sensor as it is kept, with the source it is read through: an endpoint is a Matter server's, any other the home system's that is read. */
function homeSensorId(said: string, sources: SensorSources): string {
  const id = said.includes(":")
    ? said
    : said.includes("/")
      ? `matter:${said}`
      : `${sources["home-assistant"] === undefined && sources.mqtt !== undefined ? "mqtt" : "ha"}:${said}`;
  if (!HomeSensorIdSchema.safeParse(id).success)
    throw new Refused(
      `${JSON.stringify(said)} is not a sensor: give an entity id, such as binary_sensor.front_door, or a Matter endpoint, such as 4/1`,
    );
  return id;
}

const nameOf = (flag: string, said: string | undefined): string | undefined => {
  if (said !== undefined && !HomeNameSchema.safeParse(said).success)
    throw new Refused(`${flag} takes a name of 1 to 32 characters, on one line and at most 64 bytes, received ${JSON.stringify(said)}`);
  return said;
};

/** Without the rooms that nothing is in any more. */
const withoutEmpty = ({ rooms, sensors, ...rest }: HomeSensors): HomeSensors => ({
  ...rest,
  rooms: rooms.filter(({ name }) => sensors.some(({ room }) => room === name)),
  sensors,
});

type HomeEdit = Pick<
  SensorCliOptions,
  "action" | "sensor" | "is" | "name" | "battery" | "room" | "picture" | "rename" | "at" | "kinds" | "keep"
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
  const sensor = homeSensorId(edit.sensor ?? "", sources);
  const theirs = (one: NamedSensor): boolean => one.sensor === sensor && (edit.is === undefined || one.is === edit.is);
  if (edit.action === "unplace") {
    if (!home.sensors.some(theirs)) throw new Refused(`${sensor} has no place; tavi sensor home lists those that have`);
    return withoutEmpty({ ...home, sensors: home.sensors.filter((one) => !theirs(one)) });
  }
  const { is } = edit;
  if (is === undefined) throw new Refused("say what it is with --is");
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
  const placed: NamedSensor = {
    sensor,
    is,
    ...definedOnly({ room, name, battery: edit.battery === undefined ? undefined : homeSensorId(edit.battery, sources) }),
  };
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

export async function homeCommand(options: ResolvedDataDirectory<SensorCliOptions>, io: CliIo): Promise<number> {
  const read = await readSensorSetting(options.dataDirectory, "sensor.home", io);
  if (read.code !== EXIT.ok) return read.code;
  const home = read.value ?? NOTHING;
  const isHistory = options.action === "history";
  const print = (shown: HomeSensors): void => {
    const told = isHistory ? (shown.history ?? null) : shown;
    io.stdout(options.format === "json" ? `${JSON.stringify(told, null, 2)}\n` : isHistory ? historyText(shown) : homeText(shown));
  };
  if (options.action === "home" || (isHistory && options.kinds === undefined && options.keep === undefined)) {
    print(home);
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
    if (Object.keys(sources.value ?? {}).length === 0) io.stdout("No home system is read yet: add one with tavi sensor source add.\n");
    io.stdout("A device shows it once you turn its kind on: tavi device shows <id> --kinds <kinds>\n");
  }
  return EXIT.ok;
}
