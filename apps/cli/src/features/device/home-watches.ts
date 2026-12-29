import {
  deviceOfSensor,
  HOME_ALARMS_MAX,
  HOME_DOORS_MAX,
  HOME_ROOMS_MAX,
  homeFactOf,
  HomeNameSchema,
  homeShowOf,
  isReadingKind,
  keyedError,
  type DeviceRecord,
  type DeviceWatch,
  type HardwarePayload,
  type HardwareWatches,
  type HomeSensors,
  type HomeStateKind,
  type NamedSensor,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { statesOf } from "../sensor/boards.js";
import { roomIn, withoutEmpty } from "../sensor/home-rooms.js";
import type { StateNow } from "../sensor/states.js";
import { approvedOf } from "./declared.js";
import type { HomePartDependencies } from "./home-part.js";

/**
 * A device's doors, alarms and presence sensors, as a person has them from a page or a phone: how each is now, which room it
 * is in and what it is called. Which of them there are is all as its manifest says.
 */

export interface HomeWatchesDependencies extends Pick<HomePartDependencies, "home" | "changeHome" | "now"> {
  readonly registry: Parameters<typeof approvedOf>[0];
  /** How each of them is now, presence too: that is not passed on (below). */
  readonly states: (id: string) => Promise<readonly StateNow[]>;
}

type PlaceAsked = Extract<HardwarePayload, { readonly action: "place" }>;
export type WatchesAsked = Extract<HardwarePayload, { readonly action: "watches" }> | PlaceAsked;
type Watched = ReturnType<typeof statesOf>[number];

const NOTHING: HomeSensors = { rooms: [], sensors: [] };
const isOpening = (is: string): is is "door" | "window" => is === "door" || is === "window";
const placeOf = (home: HomeSensors, { sensor, is }: Pick<Watched, "sensor" | "is">): NamedSensor | undefined =>
  home.sensors.find((one) => one.sensor === sensor && homeFactOf(one.is) === homeFactOf(is));

/** Which sensor of the device is meant; a board's name may be left out where no other has one that is called so. */
function meantBy(device: DeviceRecord, watched: readonly Watched[], { board, sensor }: PlaceAsked): Watched {
  const [one, another] = watched.filter(({ id, board: its }) => id === sensor && (board === undefined || its === board));
  if (one === undefined) throw keyedError("NOT_FOUND", "error.home.noSensor", { id: device.id, sensor });
  if (another !== undefined) throw keyedError("INVALID_INPUT", "error.home.whichSensor", { id: device.id, sensor });
  return one;
}

/** What it is called from now on: as before, where nothing is said of that. */
function nameOf(said: string | null | undefined, before: string | undefined): string | undefined {
  if (said === undefined) return before;
  const name = said?.trim() ?? "";
  if (name === "") return undefined;
  if (!HomeNameSchema.safeParse(name).success) throw keyedError("INVALID_INPUT", "error.home.badName");
  return name;
}

/** `home` with that sensor where and what was asked; what was not asked of it stays. Without a room and a name it is in none. */
function placed(home: HomeSensors, deviceId: string, watched: readonly Watched[], one: Watched, asked: PlaceAsked): HomeSensors {
  const isPresence = one.is === "presence";
  if (isPresence && typeof asked.name === "string") throw keyedError("INVALID_INPUT", "error.home.roomOnly", { sensor: one.id });
  if (asked.is !== undefined && !isOpening(one.is)) throw keyedError("INVALID_INPUT", "error.home.notADoor", { sensor: one.id });
  const before = placeOf(home, one);
  const { name: room, rooms } =
    typeof asked.room === "string" ? roomIn(home, asked.room) : { name: asked.room === null ? undefined : before?.room, rooms: home.rooms };
  const name = isPresence ? undefined : nameOf(asked.name, before?.name);
  // What other firmware had under that name is not this one's; nor is a door or an alarm there any more that this one has none of.
  const isGone = ({ sensor, is: its }: NamedSensor): boolean =>
    !isReadingKind(its) && deviceOfSensor(sensor) === deviceId && watched.every((other) => other.sensor !== sensor);
  const there = home.sensors.filter((other) => !isGone(other));
  const others = there.filter(({ sensor }) => sensor !== one.sensor);
  if (room === undefined && name === undefined) {
    if (asked.is !== undefined) throw keyedError("CONFLICT", "error.home.nameFirst", { sensor: one.id });
    return withoutEmpty({ ...home, sensors: others });
  }
  if (isPresence && others.some((other) => other.is === "presence" && other.room === room))
    throw keyedError("CONFLICT", "error.home.roomHasPresence", { room: room ?? "" });
  const is: HomeStateKind = asked.is ?? (before !== undefined && isOpening(before.is) ? before.is : one.is);
  const most = isOpening(is) ? HOME_DOORS_MAX : HOME_ALARMS_MAX;
  if (!isPresence && others.filter((other) => homeShowOf(other.is) === homeShowOf(is)).length >= most)
    throw keyedError("CONFLICT", "error.home.fullOfThese", { most: String(most) });
  const now: NamedSensor = { sensor: one.sensor, is, ...definedOnly({ room, name, battery: before?.battery }) };
  const at = there.findIndex(({ sensor }) => sensor === one.sensor);
  const next = withoutEmpty({ ...home, rooms, sensors: at < 0 ? [...others, now] : others.toSpliced(at, 0, now) });
  if (next.rooms.length > HOME_ROOMS_MAX) throw keyedError("CONFLICT", "error.home.full", { most: String(HOME_ROOMS_MAX) });
  return next;
}

export function homeWatches({ registry, home, changeHome, states, now }: HomeWatchesDependencies) {
  return async (device: DeviceRecord, asked: WatchesAsked): Promise<Omit<HardwareWatches, "device">> => {
    const watched = statesOf(device.id, { approved: await approvedOf(registry, device) });
    if (asked.action === "place") {
      const one = meantBy(device, watched, asked);
      await changeHome((before) => placed(before, device.id, watched, one, asked));
    }
    const [{ home: its = NOTHING, reads }, said] = await Promise.all([home(), states(device.id)]);
    const nowMs = Date.parse(now());
    const at = (agoMs: number): string => new Date(nowMs - agoMs).toISOString();
    return {
      watches: watched.map(({ board, id, sensor, is }): DeviceWatch => {
        const place = placeOf(its, { sensor, is });
        const last = said.find((one) => one.sensor === sensor)?.said;
        return {
          board,
          id,
          is: place !== undefined && isOpening(place.is) ? place.is : is,
          ...definedOnly({ room: place?.room, name: place?.name }),
          // Who is there is told by a permit of its own, and not here.
          ...(is === "presence" || last === undefined
            ? {}
            : { said: { on: last.on, since: at(last.sinceMs), heard: at(last.heardMs), lost: last.lost } }),
        };
      }),
      rooms: its.rooms.map(({ name }) => name),
      reads,
    };
  };
}
export type HomeWatches = ReturnType<typeof homeWatches>;
