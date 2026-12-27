import {
  HOME_HISTORY_STEP_S,
  homeHistoryKept,
  type HomeHistoryBatch,
  type HomeHistoryOf,
  type HomeHistoryRepositoryPort,
  type HomeHistoryStep,
  type HomeHistoryStretch,
  type HomeSensors,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { HomeRecorder, joinedStretches } from "@tavi/sensors";

import { REAL_DEVICE_TIME, type DeviceTime } from "../device/device-time.js";

/**
 * What an owner remembers of the home's readings (`tavi sensor history`): the recorder makes the ten minutes of what is
 * heard, and here they are taken to the store as they fill, and as the owner stops. Nothing of it is logged.
 */

/** How often the recorder is told that this computer is awake: often enough for a sleep of two minutes to show. */
const AWAKE_MS = 30_000;
/** So many are kept back for a store that does not take them; past it the oldest go. */
const WAITING_MAX = 1_024;

export interface HomeHistoryDependencies {
  readonly store: HomeHistoryRepositoryPort;
  /** Loaded once something is remembered. */
  readonly recorder: () => Promise<{ readonly recorder: HomeRecorder; readonly joinedStretches: typeof joinedStretches }>;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
  readonly time?: Pick<DeviceTime, "now" | "setInterval" | "clearInterval">;
}

export interface HomeHistory {
  /** The home as a person named it. What they do not have remembered any more is deleted; while its sensors are not read, nothing is. */
  named(workspaceId: string, home: HomeSensors | undefined, on: boolean): Promise<void>;
  /** Takes what was written so far to the store. */
  save(): Promise<void>;
  /**
   * The ten minutes of one reading from `from` on, in milliseconds since 1970, to those of now, with what the store has not taken
   * yet: undefined where they could not be read. Its hours, of a home that has them kept, are those of the store alone.
   */
  stretches(
    workspaceId: string,
    of: HomeHistoryOf,
    from: number,
    step?: HomeHistoryStep,
  ): Promise<readonly HomeHistoryStretch[] | undefined>;
  stop(): Promise<void>;
}

export function createHomeHistory({ store, recorder, warn, time = REAL_DEVICE_TIME }: HomeHistoryDependencies): HomeHistory {
  let workspace: string | undefined;
  let writes: HomeRecorder | undefined;
  let joined: typeof joinedStretches | undefined;
  let waiting: readonly HomeHistoryBatch[] = [];
  let timers: readonly ReturnType<DeviceTime["setInterval"]>[] = [];
  /** What `named` was told and the store has not taken up yet. */
  let asked: Parameters<HomeHistory["named"]> | undefined;
  /** One after another: what is taken from the recorder reaches the store in its order. */
  let before: Promise<void> = Promise.resolve();
  const next = async (work: () => Promise<void>, failed: string): Promise<void> => {
    before = before.then(work).catch((error: unknown) => warn(failed, { reason: errorMessage(error) }));
    await before;
  };

  const take = async (last: boolean): Promise<void> => {
    if (writes === undefined || workspace === undefined) return;
    waiting = [...waiting, ...writes.take(last)].slice(-WAITING_MAX);
    if (waiting.length === 0) return;
    await store.add(workspace, waiting, Math.floor(time.now() / 1_000));
    waiting = [];
  };
  const NOT_SAVED = "the home's readings could not be saved; they are tried again";
  const NOT_READ = "what is remembered of the home could not be read, and nothing is remembered until it can; it is tried again";

  const rest = (): void => {
    for (const timer of timers) time.clearInterval(timer);
    timers = [];
  };
  const every = (ms: number, run: () => void): ReturnType<DeviceTime["setInterval"]> => {
    const timer = time.setInterval(run, ms);
    timer.unref?.();
    return timer;
  };
  const followNamed = async (): Promise<void> => {
    if (asked === undefined) return;
    const now = asked;
    const [workspaceId, home, on] = now;
    const kept = homeHistoryKept(home);
    if (!on || kept.length === 0) rest();
    else if (timers.length === 0) timers = [every(HOME_HISTORY_STEP_S * 1_000, () => void save()), every(AWAKE_MS, () => writes?.tick())];
    if (workspace !== workspaceId) waiting = [];
    workspace = workspaceId;
    const known = await store.keep(workspaceId, kept);
    const follows = on && known.length > 0;
    if (follows && writes === undefined) {
      const loaded = await recorder();
      joined = loaded.joinedStretches;
      writes = loaded.recorder;
    }
    writes?.follow(follows ? known : []);
    if (follows) writes?.tick();
    if (asked === now) asked = undefined;
  };
  const save = async (): Promise<void> => {
    await next(followNamed, NOT_READ);
    await next(() => take(false), NOT_SAVED);
  };

  return {
    async named(...said) {
      await next(() => take(false), NOT_SAVED);
      asked = said;
      await next(followNamed, NOT_READ);
    },
    save,
    async stretches(workspaceId, of, from, step = HOME_HISTORY_STEP_S) {
      let read: readonly HomeHistoryStretch[] | undefined;
      await next(async () => {
        const first = Math.floor(from / 1_000);
        const stored = await store.stretches(workspaceId, of, step, first, Math.floor(time.now() / 1_000) + 1);
        if (step !== HOME_HISTORY_STEP_S || workspaceId !== workspace || joined === undefined) {
          read = stored;
          return;
        }
        const join = joined;
        const mine = waiting.filter(({ sensor, is }) => sensor === of.sensor && is === of.is).map(({ stretches }) => stretches);
        read = [...mine, writes?.open(of) ?? []].reduce(join, stored).filter(({ at }) => at >= first);
      }, "what is remembered of the home could not be read for a screen");
      return read;
    },
    async stop() {
      rest();
      await next(() => take(true), "the home's last readings could not be saved");
    },
  };
}
