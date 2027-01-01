import {
  deviceEntryId,
  healthFigureAt,
  HOME_POWER,
  homeShowOf,
  isThingTrait,
  refOf,
  refOfThing,
  showing,
  withDays,
  type Capability,
  type CatalogueEntry,
  type HomeShow,
  type HomeThing,
  type Shown,
  type TOOL_SHOWS_KEY,
} from "@tavi/contracts";

import type { askedOfDevice, ReachedDevice } from "./reach.js";

/**
 * What a page shows beside an answer about what the home senses and about its devices: the capabilities that the answer
 * told of, by the catalogue of whoever asked. What that catalogue does not have is left out, so that a page is sent no id
 * of what is not theirs to see. What is theirs to see and an admin's to read is kept: a read of it says so, and so does
 * the page.
 */

type Marked = { readonly [TOOL_SHOWS_KEY]?: readonly Shown[] };
/** The catalogue as whoever's turn it is has it, and the home's things whole: which of them are in it is the catalogue's to say. */
export interface HomeShown {
  readonly entries: readonly CatalogueEntry[];
  readonly things: readonly HomeThing[];
}

/**
 * What the home senses of `kinds`, in one room or in all, as the answer told it: of a reading, the one sensor whose
 * figure a room tells, which is the first that the home placed there (`homeOf`); each door and alarm sensor; each meter
 * of what is drawn. Who is in a room is told to no page. `isDay`: the answer told how it was at another time.
 */
export function shownSensors(
  { entries, things }: HomeShown,
  {
    room,
    rooms,
    kinds,
    isDay,
  }: {
    /** The one room that was meant; none, the whole home. */
    readonly room?: string | undefined;
    /** The home's rooms in the order they are told in. */
    readonly rooms: readonly string[];
    readonly kinds: readonly HomeShow[];
    readonly isDay: boolean;
  },
): Marked {
  const refsOf = (thing: HomeThing, is: string, part: string | undefined): readonly Shown[] => {
    const ref = refOfThing(entries, thing, is, part);
    return ref === undefined ? [] : [{ ref }];
  };
  const placeOf = (thing: HomeThing): number => {
    const at = thing.room === undefined ? -1 : rooms.indexOf(thing.room);
    return at < 0 ? rooms.length : at;
  };
  /** The readings a room has told already, by room and kind. */
  const told = new Set<string>();
  /** Whether this is the sensor a room's figure of its kind is read from: a room tells one, and a sensor in no room none. */
  const isRoomsOwn = (thing: HomeThing, is: string): boolean => {
    if (thing.room === undefined || !rooms.includes(thing.room)) return false;
    const key = `${thing.room}\0${is}`;
    const isFirst = !told.has(key);
    told.add(key);
    return isFirst;
  };
  const shown = things
    .filter((thing) => room === undefined || thing.room === room)
    .toSorted((one, other) => placeOf(one) - placeOf(other))
    .flatMap((thing) =>
      thing.has.flatMap(({ is, part }): readonly Shown[] => {
        // What a room draws is what its meters say together; its switches are no reading of it.
        if (isThingTrait(is)) return is === "power" && kinds.includes(HOME_POWER) ? refsOf(thing, is, part) : [];
        if (is === "presence" || !kinds.includes(homeShowOf(is))) return [];
        // A door or an alarm is told by itself. A reading is chosen before it is looked up, so that where whoever
        // asked does not have that sensor, no other stands in for the figure they were told.
        const isReading = homeShowOf(is) === is;
        return !isReading || isRoomsOwn(thing, is) ? refsOf(thing, is, part) : [];
      }),
    );
  return showing(isDay ? withDays(entries, shown) : shown);
}

/** What a board has under a name of its own, as the catalogue of whoever asked has it: nothing of one that it has not. */
const boardHas =
  (entries: readonly CatalogueEntry[], deviceId: string) =>
  (board: string | null, sort: Capability["sort"], is: (one: Capability) => boolean): readonly Shown[] => {
    const entry = entries.find(({ id }) => id === deviceEntryId(deviceId, board));
    return entry === undefined
      ? []
      : entry.capabilities.filter((one) => one.sort === sort && is(one)).map((one) => ({ ref: refOf(entry, one) }));
  };

/** What a read of a device told: its readings, doors, alarm sensors and settings by their own names, and how full its battery is. */
export function shownOfRead(
  entries: readonly CatalogueEntry[],
  { device }: Pick<ReachedDevice, "device">,
  { readings, battery, doors, alarms, settings }: ReturnType<typeof askedOfDevice>,
): Marked {
  const has = boardHas(entries, device.id);
  return showing([
    ...readings.flatMap(({ board, ids }) => has(board, "read", ({ name }) => ids.includes(name))),
    // It has no name that a chat says: the board's description has it where the standard keeps it.
    ...battery.flatMap((board) =>
      has(board, "read", ({ element }) => element !== undefined && healthFigureAt(element.cluster, element.id) === "batteryPct"),
    ),
    ...[...doors, ...alarms].flatMap(({ board, id }) => has(board, "read", ({ name }) => name === id)),
    ...settings.flatMap(({ board, setting }) => has(board, "set", ({ name }) => name === setting.id)),
  ]);
}

/** The settings of a device that a call changed, or was refused: each as it is now. */
export const shownOfSet = (
  entries: readonly CatalogueEntry[],
  deviceId: string,
  changes: readonly { readonly id: string; readonly board: string | null }[],
): Marked => {
  const has = boardHas(entries, deviceId);
  return showing(changes.flatMap(({ id, board }) => has(board, "set", ({ name }) => name === id)));
};
