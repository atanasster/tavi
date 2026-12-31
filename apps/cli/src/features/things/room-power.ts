import {
  HOME_POWER,
  partSensorId,
  plainOf,
  type Home,
  type HomeHistoryKeep,
  type HomeHistoryStep,
  type HomeHistoryStretch,
  type HomeMeasure,
  type HomeSensors,
} from "@tavi/contracts";
import { definedOnly, groupedBy } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import type { HomeLedger, HomeSensorNow } from "@tavi/sensors";

import type { HomeThings } from "./owner.js";
import { isOther, type HomePower } from "./power.js";
import { stretchesTogether } from "./power-sums.js";

/**
 * What each room draws, as one more reading of it: the sum of its meters, for the pages and the charts that show a room's
 * readings. It is worked out as it is asked for, and written down nowhere: what is remembered is of each meter.
 */

const MEASURE: HomeMeasure = { unit: "W", digits: 0 };
/** Another set of meters is another sensor: what is drawn of the one that was is not drawn of it. */
const sensorOf = (room: string, meters: readonly Meter[]): string =>
  `power:${room}:${sha256Hex(JSON.stringify(meters.map(({ sensor }) => sensor).toSorted())).slice(0, 12)}`;

interface Meter {
  readonly id: string;
  readonly part: string;
  readonly sensor: string;
}
interface RoomMeters {
  readonly room: string;
  readonly meters: readonly Meter[];
  /** Only where each of them is remembered: a chart of some would be taken for that of the room. */
  readonly keep?: HomeHistoryKeep;
}

/** The meters of each room, by the sensor that they are together. One that measures the whole home is no part of a room. */
function roomsOf({ rooms, things }: Home): ReadonlyMap<string, RoomMeters> {
  const byRoom = groupedBy(
    things.filter(({ whole, has }) => whole !== true && has.some(({ is }) => is === "power")),
    ({ room }) => room,
  );
  return new Map(
    rooms.flatMap(({ name: room }) => {
      const its = byRoom.get(room);
      if (its === undefined) return [];
      const meters = its.flatMap(({ id, has }) =>
        has.flatMap(({ part, is }) => (is === "power" ? [{ id, part: part ?? "", sensor: partSensorId(id, part) }] : [])),
      );
      const keeps = its.map(({ remember }) => remember);
      const keep: HomeHistoryKeep | undefined = keeps.includes(undefined) ? undefined : keeps.includes("month") ? "month" : "year";
      return [[sensorOf(room, meters), { room, meters, ...definedOnly({ keep }) }] satisfies [string, RoomMeters]];
    }),
  );
}

/** `places` with what each room of `home` draws among its readings. */
export const withRoomPower = <Places extends HomeSensors>(places: Places, home: Home): Places => ({
  ...places,
  sensors: [
    // No device's reading goes by its name.
    ...places.sensors.filter(({ is }) => is !== HOME_POWER),
    ...[...roomsOf(home)].map(([sensor, { room, keep }]) => ({ sensor, is: HOME_POWER, measure: MEASURE, room, ...definedOnly({ keep }) })),
  ],
});

/** What of a ledger a page is drawn from. */
type Ledger = Pick<HomeLedger, "now" | "of" | "onChange" | "unheard">;

export interface RoomPower {
  /** `ledger`, which also knows what each room draws. */
  over(ledger: Ledger): Ledger;
  /** What a room drew, as the history of a reading has it. */
  stretches(workspaceId: string, sensor: string, from: number, step?: HomeHistoryStep): Promise<readonly HomeHistoryStretch[] | undefined>;
}

export interface RoomPowerDependencies {
  readonly home: () => Home | undefined;
  readonly things: Pick<HomeThings, "onChange" | "said" | "state">;
  readonly drew: HomePower["drew"];
  readonly monotonicMs: () => number;
  readonly wallMs?: () => number;
}

export function createRoomPower({ home, things, drew, monotonicMs, wallMs = Date.now }: RoomPowerDependencies): RoomPower {
  let known: { readonly home: Home | undefined; readonly rooms: ReadonlyMap<string, RoomMeters> } | undefined;
  const rooms = (): ReadonlyMap<string, RoomMeters> => {
    const now = home();
    if (known === undefined || known.home !== now) known = { home: now, rooms: now === undefined ? new Map() : roomsOf(now) };
    return known.rooms;
  };
  /** Together, in milliwatts, of those that are there; with none that is, what they said last. */
  const sumOf = (sensor: string): { readonly drawn: number; readonly atMs: number; readonly lost: boolean } | undefined => {
    const all = (rooms().get(sensor)?.meters ?? []).flatMap(({ id, part }) => {
      const said = things.said(id, part, "power");
      return said === undefined ? [] : [{ ...said, isThere: things.state(id) === "there" }];
    });
    if (all.length === 0) return undefined;
    const there = all.filter(({ isThere }) => isThere);
    const its = there.length === 0 ? all : there;
    return {
      drawn: its.reduce((sum, { value }) => sum + value, 0),
      atMs: Math.max(...its.map(({ atMs }) => atMs)),
      lost: there.length === 0,
    };
  };
  const now = (sensor: string): HomeSensorNow | undefined => {
    const sum = sumOf(sensor);
    if (sum === undefined) return undefined;
    const at = wallMs() - Math.max(0, monotonicMs() - sum.atMs);
    return { fact: { is: HOME_POWER, value: plainOf("power", sum.drawn) }, heardAt: at, sinceAt: at, lost: sum.lost };
  };
  /** Told only where a room draws something else to a person: a meter says every flicker. */
  const onChange = (listener: () => void): (() => void) => {
    let told = new Map<string, ReturnType<typeof sumOf>>();
    return things.onChange(() => {
      const sums = new Map([...rooms().keys()].map((sensor) => [sensor, sumOf(sensor)] as const));
      const differs = [...sums].some(([sensor, sum]) => {
        const before = told.get(sensor);
        if (sum === undefined || before === undefined) return sum !== before;
        return sum.lost !== before.lost || isOther(before.drawn, sum.drawn);
      });
      if (!differs) return;
      told = sums;
      listener();
    });
  };
  return {
    over: (ledger) => ({
      now: (sensor, is) => (is === HOME_POWER ? now(sensor) : ledger.now(sensor, is)),
      of: (source) => ledger.of(source),
      unheard: (source) => ledger.unheard(source),
      onChange: (listener) => {
        const stops = [ledger.onChange(listener), onChange(listener)];
        return () => {
          for (const stop of stops) stop();
        };
      },
    }),
    async stretches(workspaceId, sensor, from, step) {
      const drawn = await drew(workspaceId, rooms().get(sensor)?.meters ?? [], from, step);
      // A history has its readings in tenths of their unit, and a meter's in milliwatts.
      const tenths = (milliwatts: number): number => milliwatts / 100;
      return (drawn === undefined ? undefined : stretchesTogether(drawn))?.map(({ at, low, high, mean, covered }) => ({
        ...{ at, covered, low: tenths(low), high: tenths(high), mean: tenths(mean) },
      }));
    },
  };
}
