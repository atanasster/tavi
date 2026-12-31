import {
  HOME_HISTORY_STEP_S,
  isMeterTrait,
  metersKept,
  metersOf,
  partSensorId,
  plainOf,
  TaviError,
  type Home,
  type HomeHistoryRepositoryPort,
  type HomeHistoryStep,
  type HomeHistoryStretch,
  type HomeThing,
  type QuietHabit,
  type ThingsPower,
} from "@tavi/contracts";
import { definedOnly, groupedBy } from "@tavi/contracts/util";
import type { HomeRecorder } from "@tavi/sensors";

import { REAL_DEVICE_TIME, type DeviceTime } from "../device/device-time.js";
import { createHomeHistory } from "../sensor/history.js";
import type { HomeThings } from "./owner.js";
import { meterDays, pastStepOf, powerDays, sumOf, type Metered, type PowerDays } from "./power-sums.js";
import { shownNames } from "./said.js";

/**
 * What the home's meters say: how much is drawn now, and of those that a person wanted it of, what was used. A meter sends its
 * figures as often as it cares to; one is taken where it is another figure to a person, and once a minute.
 */

const TAKEN_EVERY_MS = 60_000;
/** A meter is there, or it is not: one that was not taken for so long was gone, or this computer slept. */
const SILENT_MS = 3 * TAKEN_EVERY_MS;
/** What is no other figure to a person: a watt, or a twentieth of it. */
const SAME_MILLIWATTS = 1_000;
const SAME_SHARE = 0.05;
export const isOther = (before: number, now: number): boolean =>
  Math.abs(now - before) >= Math.max(SAME_MILLIWATTS, SAME_SHARE * Math.max(Math.abs(before), Math.abs(now)));

const NO_HABIT: QuietHabit = { longestMs: 0, secondMs: 0, followedMs: 0 };
/** No meter has habits: whether it is there is said by its way in. */
export const METERS_QUIET = {
  heard: () => undefined,
  expects: () => undefined,
  broke: () => undefined,
  silentAfterMs: () => SILENT_MS,
  of: () => NO_HABIT,
  restore: () => undefined,
};

export interface HomePowerDependencies {
  readonly things: () => Pick<HomeThings, "said" | "state">;
  readonly store: HomeHistoryRepositoryPort;
  /** Loaded once something is remembered. */
  readonly recorder: Parameters<typeof createHomeHistory>[0]["recorder"];
  readonly monotonicMs: () => number;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
  readonly time?: Pick<DeviceTime, "now" | "setInterval" | "clearInterval">;
}
export interface HomePower {
  /** What of the home is remembered from now on. */
  renew(workspaceId: string, home: Home | undefined): Promise<void>;
  /** A meter said another figure. */
  drawn(id: string, part: string): void;
  /** What `home` draws and drew, by the days of `zone`. */
  report(workspaceId: string, home: Home | undefined, zone: string): Promise<ThingsPower>;
  /** What it draws now, in watts: undefined where it does not say, or does not answer. */
  watts(thing: HomeThing): number | undefined;
  /** What each of `meters` drew from `from` on, in milliwatts: undefined where it could not be read. */
  drew(
    workspaceId: string,
    meters: readonly { readonly sensor: string }[],
    from: number,
    step?: HomeHistoryStep,
  ): Promise<readonly (readonly HomeHistoryStretch[])[] | undefined>;
  /** Takes what was written so far to the store: before one goes on as another. */
  save(): Promise<void>;
  stop(): Promise<void>;
}

export function createHomePower({ things, store, recorder, monotonicMs, warn, time = REAL_DEVICE_TIME }: HomePowerDependencies): HomePower {
  let writes: HomeRecorder | undefined;
  const history = createHomeHistory({
    ...{ store, warn, time },
    recorder: async () => {
      const loaded = await recorder();
      writes = loaded.recorder;
      return loaded;
    },
  });
  /** The meters that are remembered, and what was taken of each last. */
  let followed = new Map<string, { readonly id: string; readonly part: string; readonly is: "power" | "energy" }>();
  const taken = new Map<string, number>();
  let timer: ReturnType<DeviceTime["setInterval"]> | undefined;
  let isStopped = false;

  const take = (sensor: string, id: string, part: string, isTime: boolean): void => {
    const said = things().said(id, part, "power");
    if (said === undefined || things().state(id) !== "there") return void taken.delete(sensor);
    const before = taken.get(sensor);
    if (!isTime && before !== undefined && !isOther(before, said.value)) return;
    taken.set(sensor, said.value);
    writes?.heard(sensor, { is: "power", value: said.value }, { at: time.now(), ms: monotonicMs() });
  };
  const takeAll = (): void => {
    for (const { id, part, is } of followed.values()) {
      const sensor = partSensorId(id, part === "" ? undefined : part);
      if (is === "power") take(sensor, id, part, true);
      else if (things().state(id) === "there") {
        const said = things().said(id, part, "energy");
        if (said !== undefined) writes?.counted(sensor, said.value, time.now());
      }
    }
  };

  const wattsOf = ({ id, has }: HomeThing): number | undefined => {
    if (things().state(id) !== "there") return undefined;
    const all = has.flatMap(({ part = "", is }) => {
      const said = is === "power" ? things().said(id, part, is) : undefined;
      return said === undefined ? [] : [plainOf("power", said.value)];
    });
    return all.length === 0 ? undefined : all.reduce((sum, one) => sum + one, 0);
  };
  const meteredOf = async (workspaceId: string, thing: HomeThing, period: PowerDays): Promise<Metered> => {
    const { remember } = thing;
    const [watts, isThere] = [wattsOf(thing), things().state(thing.id) === "there"];
    if (remember === undefined) return { watts, isThere, used: undefined };
    const [first = period.now] = period.starts;
    const today = period.starts.at(-1) ?? period.now;
    const series = metersOf(thing);
    const read = async (sensor: string, from: number, until: number, step: ReturnType<typeof pastStepOf>, isOpen?: true) => {
      const of = async (is: "power" | "energy") => {
        if (!series.some((one) => one.sensor === sensor && one.is === is)) return undefined;
        const at = Math.floor(from / (step * 1_000)) * step * 1_000;
        const known = await history.stretches(workspaceId, { sensor, is }, at, step);
        if (known === undefined) throw new TaviError("UNAVAILABLE", "what the home used could not be read");
        return known;
      };
      return { from, until, step, ...definedOnly({ isOpen }), drawn: (await of("power")) ?? [], counted: await of("energy") };
    };
    const parts = [...new Set(series.map(({ sensor }) => sensor))].map(async (sensor) => [
      await read(sensor, first, today, pastStepOf(remember)),
      await read(sensor, today, period.now, HOME_HISTORY_STEP_S, true),
    ]);
    return { watts, isThere, used: meterDays(period, await Promise.all(parts)) };
  };

  return {
    async renew(workspaceId, home) {
      const kept = metersKept(home);
      followed = new Map(
        (home?.things ?? []).flatMap(({ id, remember, has }) =>
          remember === undefined
            ? []
            : has.flatMap(({ part = "", is }) => (isMeterTrait(is) ? [[`${id} ${part} ${is}`, { id, part, is }] as const] : [])),
        ),
      );
      if (timer !== undefined && followed.size === 0) {
        time.clearInterval(timer);
        timer = undefined;
      }
      await history.named(workspaceId, kept, true);
      if (followed.size === 0 || isStopped) return;
      takeAll();
      if (timer !== undefined) return;
      timer = time.setInterval(takeAll, TAKEN_EVERY_MS);
      timer.unref?.();
    },
    drawn(id, part) {
      if (followed.has(`${id} ${part} power`)) take(partSensorId(id, part === "" ? undefined : part), id, part, false);
    },
    async report(workspaceId, home, zone) {
      const meters = (home?.things ?? []).filter((thing) => metersOf(thing).length > 0);
      const places = (home?.rooms ?? []).map(({ name, also }) => ({ name, ...definedOnly({ also }) }));
      if (home === undefined || meters.length === 0) return { places, rooms: [], things: [] };
      const period = powerDays(time.now(), zone);
      const names = shownNames(home);
      const all: { readonly thing: HomeThing; readonly metered: Metered }[] = [];
      for (const thing of meters) all.push({ thing, metered: await meteredOf(workspaceId, thing, period) });
      const whole = all.find(({ thing }) => thing.whole === true);
      const parts = all.filter((one) => one !== whole);
      const sum = (some: typeof all) =>
        sumOf(
          period,
          some.map(({ metered }) => metered),
        );
      const byRoom = groupedBy(parts, ({ thing }) => thing.room);
      return {
        places,
        home: whole === undefined ? sum(parts) : { ...sum([whole]), isWhole: true },
        rooms: [...home.rooms.map(({ name }) => name), undefined].flatMap((room) => {
          const its = byRoom.get(room);
          return its === undefined ? [] : [{ ...definedOnly({ room }), ...sum(its) }];
        }),
        things: all.map((one) => ({
          ...{ id: one.thing.id, name: names.get(one.thing.id) ?? one.thing.id },
          ...definedOnly({ room: one.thing.room, whole: one === whole ? (true as const) : undefined }),
          ...sum([one]),
        })),
      };
    },
    watts: wattsOf,
    async drew(workspaceId, meters, from, step) {
      const all = await Promise.all(
        meters.map(async ({ sensor }) => await history.stretches(workspaceId, { sensor, is: "power" }, from, step)),
      );
      const known = all.filter((one) => one !== undefined);
      return known.length < all.length ? undefined : known;
    },
    save: async () => await history.save(),
    async stop() {
      isStopped = true;
      if (timer !== undefined) time.clearInterval(timer);
      timer = undefined;
      await history.stop();
    },
  };
}
