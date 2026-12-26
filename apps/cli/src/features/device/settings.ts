import { isDeepStrictEqual } from "node:util";

import {
  isSetFromAfar,
  keyedError,
  stricterLevel,
  type ClientEvent,
  type DeviceRecord,
  type DeviceSettingRecord,
  type DeviceSettingRepositoryPort,
  type SettingApplied,
  type SettingLevel,
  type SettingValue,
  type ShownDeviceSetting,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { serialLock, type SerialLock } from "@tavi/node-kit";

import { settingsInForce } from "./declared.js";
import {
  mayBeInForce,
  nearestOf,
  shapeShown,
  takesOfSetting,
  takesValue,
  VOLUME_SETTING,
  type DeclaredSetting,
} from "./declared-settings.js";
import { REAL_DEVICE_TIME, type DeviceTime, type DeviceTimer } from "./device-time.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * The settings of the devices served by name: what is wanted of each, kept here, and what the device says is in force.
 *
 * A call goes to a device that is there, and is over; a setting converges. What is wanted has a count that goes up with
 * each choice made at the server. A device takes a value where nobody changed that setting at the device, or where the
 * count is above the last it took. So one that was away has what was chosen meanwhile, and one that was changed at the
 * device keeps that, which the server then wants too, unless a person pinned what they chose here.
 */

type Asked = Extract<ClientEvent, { readonly kind: "device.set" }>;
/** One value that a device is asked to take, or with none that nothing is wanted any more, without the envelope its connection gives it. */
export type SettingAsk = Pick<Asked, "kind" | "id" | "n"> & Partial<Pick<Asked, "value" | "part">>;

/** How long whoever changed a setting waits for the device to say what it made of it. */
export const SETTING_WAIT_MS = 3_000;
/** How long after the last change at the device a pinned value is wanted again: a knob that is being turned is let be. */
const PIN_AGAIN_MS = 2_000;
/** The same of somebody who told a device how loud to be, and stands there for the answer. */
export const LOUDNESS_WAIT_MS = 500;
/** A device whose count is above this has miscounted: nothing chosen later could be counted on from there. */
const COUNT_MAX = 2 ** 32 - 2 ** 16;

/** What became of one value that was asked for. */
export type SettingEnd =
  /** The device is not there, and has it once it is. */
  | { readonly how: "later" }
  /** It was sent, and nothing was said of it yet. */
  | { readonly how: "unanswered" }
  | (Pick<SettingApplied, "value" | "status" | "reason"> & { readonly how: "said" });

/** A value for a setting that is there: `board` is null for a device that is one thing. */
export interface SettingChange {
  readonly board: string | null;
  readonly id: string;
  readonly value: SettingValue;
}

/** A setting as it stands now. */
export interface StandingSetting extends DeclaredSetting {
  readonly level: SettingLevel;
  readonly record: DeviceSettingRecord | undefined;
}

export interface DeviceSettings {
  /** A device that takes these watches: it is sent all that is wanted of it, and each value as it is chosen. Answers how to stop. */
  readonly watch: (deviceId: string, send: (ask: SettingAsk) => boolean) => () => void;
  readonly standing: (device: DeviceRecord) => Promise<readonly StandingSetting[]>;
  /** The same as a person is shown them, with whether it is connected, to take another value now. */
  readonly shown: (device: DeviceRecord) => Promise<{ readonly settings: readonly ShownDeviceSetting[]; readonly connected: boolean }>;
  /** Wants these of it, which are settings of its that take those values, and waits a little for what it says. */
  readonly want: (device: DeviceRecord, changes: readonly SettingChange[]) => Promise<readonly SettingEnd[]>;
  /** What a person changes of one, or why they may not. */
  readonly change: (
    device: DeviceRecord,
    asked: {
      readonly board?: string | undefined;
      readonly setting: string;
      readonly value?: SettingValue | undefined;
      readonly pinned?: boolean | undefined;
      readonly level?: SettingLevel | undefined;
    },
  ) => Promise<void>;
  /**
   * Has its speakers be louder or quieter by a tenth of what each can, or as loud as `level` of ten, and answers how loud
   * it says it is, of ten too, where it said so soon. Undefined where it has no such setting to take, or is not there:
   * nothing was changed.
   */
  readonly loudness: (device: DeviceRecord, change: LoudnessChange) => Promise<Loudness | undefined>;
  /** What the device says is in force. False for no setting that was approved of that board, or a value it cannot have. */
  readonly said: (deviceId: string, board: string | null, applied: SettingApplied) => Promise<boolean>;
}

/** How much louder, in tenths of what a speaker can, or how loud. */
export type LoudnessChange = { readonly step: number } | { readonly level: number };
export interface Loudness {
  readonly level?: number;
}

export interface DeviceSettingsDependencies {
  readonly registry: Pick<DeviceRegistry, "get" | "manifests" | "named" | "onChange">;
  readonly kept: Pick<DeviceSettingRepositoryPort, "list" | "put">;
  readonly now: () => string;
  readonly log: (message: string, fields: Record<string, unknown>) => void;
  readonly time?: DeviceTime;
}

interface Waiting {
  /** The count of the value that is waited for. */
  n: number;
  /** It was sent a second time, under a count above the device's own. */
  again: boolean;
  readonly settle: (end: SettingEnd) => void;
}
interface Watcher {
  readonly send: (ask: SettingAsk) => boolean;
  /** What it was sent, by the setting. */
  readonly sent: Map<string, SettingAsk>;
  /** The manifests that were approved as it was last sent all: with others it is sent all anew. */
  approved: string;
  /** What it said of settings that nobody has approved yet, by the setting: taken once they are. */
  readonly early: Map<string, { readonly board: string | null; readonly applied: SettingApplied }>;
}
/** The most of those that are kept: as many as all of a device's boards may declare. */
const EARLY_MAX = 64;

/** Whether the device has said nothing yet of what was last chosen here. */
const isUntaken = (record: DeviceSettingRecord | undefined): boolean => record?.wanted !== undefined && (record.said?.n ?? -1) < record.n;
/** Whether what is wanted of it is a value it takes: firmware may since have made another thing of it. */
const isStillTaken = ({ setting, record }: StandingSetting): boolean => record?.wanted !== undefined && takesValue(setting, record.wanted);
/** Whether a device may be told what is wanted of it now. What was never chosen here is not: it is the device's own. */
const isToBeSent = (one: StandingSetting): one is StandingSetting & { readonly record: DeviceSettingRecord } =>
  one.record !== undefined && one.record.n > 0 && !one.held && isSetFromAfar(one.level) && isStillTaken(one);
/** Refuses what is no person's to choose here, or no value of it. */
function mustTake({ id }: Pick<DeviceRecord, "id">, one: StandingSetting, value: SettingValue | undefined): void {
  const named = { id, setting: one.setting.id };
  if (!isSetFromAfar(one.level)) throw keyedError("NOT_AUTHORIZED", "error.settings.atTheDevice", named);
  if (one.held) throw keyedError("CONFLICT", "error.settings.held", named);
  if (value !== undefined && !takesValue(one.setting, value))
    throw keyedError("INVALID_INPUT", "error.settings.value", { ...named, takes: takesOfSetting(one.setting) });
}
const keyOf = (board: string | null, id: string): string => `${board ?? ""}\n${id}`;
const isAt =
  (board: string | null, id: string) =>
  (one: { readonly board: string | null; readonly id: string }): boolean =>
    one.board === board && one.id === id;

export function deviceSettings({ registry, kept, now, log, time = REAL_DEVICE_TIME }: DeviceSettingsDependencies): DeviceSettings {
  const watching = new Map<string, Watcher>();
  /** What is changed of a device's settings is changed one at a time. */
  const locks = new Map<string, SerialLock>();
  const alone = async <T>(deviceId: string, work: () => Promise<T>): Promise<T> => {
    const lock = locks.get(deviceId) ?? serialLock();
    locks.set(deviceId, lock);
    return await lock(work);
  };
  /** By the device and the setting, whoever waits for what it says. */
  const waiting = new Map<string, Set<Waiting>>();
  const pins = new Map<string, DeviceTimer>();
  const placeOf = (deviceId: string, board: string | null, id: string): string => `${deviceId}\n${keyOf(board, id)}`;

  const standing: DeviceSettings["standing"] = async (device) => {
    const declared = await settingsInForce(registry, device);
    if (declared.length === 0) return [];
    const records = await kept.list(device.id);
    // A board with firmware whose manifest has not come yet may take a value for anything.
    const unread = registry.named(device.id);
    return declared.map((one) => {
      const record = records.find(isAt(one.board, one.setting.id));
      const held = one.held || unread.some(({ part = null }) => part === one.board);
      return { ...one, held, record, level: stricterLevel(one.leastLevel, record?.level ?? "preference") };
    });
  };
  const put = async (record: DeviceSettingRecord): Promise<DeviceSettingRecord> => await kept.put(record, now());
  const recordOf = (device: DeviceRecord, { board, setting: { id }, record }: StandingSetting): DeviceSettingRecord =>
    record ?? { device: device.id, board, id, n: 0, pinned: false };

  /** Sends it what is wanted of that setting, unless it was. */
  const send = ({ device, board, id, wanted, n }: DeviceSettingRecord): boolean => {
    const watcher = watching.get(device);
    if (watcher === undefined || wanted === undefined) return false;
    const ask: SettingAsk = { kind: "device.set", id, value: wanted, n, ...(board === null ? {} : { part: board }) };
    if (isDeepStrictEqual(watcher.sent.get(keyOf(board, id)), ask)) return true;
    if (!watcher.send(ask)) return false;
    watcher.sent.set(keyOf(board, id), ask);
    return true;
  };
  /**
   * Sends it all that it may be asked for and was not, once what it said of settings approved since is taken, and takes
   * back what it may not be asked for any more: whoever keeps that for a board that is away would hand it over.
   */
  const sendAll = async (deviceId: string): Promise<void> => {
    const device = registry.get(deviceId);
    const watcher = watching.get(deviceId);
    if (device === undefined || watcher === undefined) return;
    const boards: readonly (string | null)[] = device.parts.length === 0 ? [null] : device.parts.map(({ part }) => part);
    // What a board said that was taken out is not of another one under its name.
    for (const [key, { board, applied }] of [...watcher.early])
      if (!boards.includes(board) || (await take(deviceId, board, applied))) watcher.early.delete(key);
    const wanted = (await standing(device)).filter(isToBeSent);
    const now = new Set(wanted.map(({ board, setting: { id } }) => keyOf(board, id)));
    for (const [key, { value: _value, ...ask }] of [...watcher.sent]) if (!now.has(key) && watcher.send(ask)) watcher.sent.delete(key);
    const approved = JSON.stringify(device.manifests.map((one) => [one.part, one.approved?.digest]));
    if (approved !== watcher.approved) watcher.sent.clear();
    watcher.approved = approved;
    for (const { record } of wanted) send(record);
  };
  const sendsAll = (deviceId: string): void => {
    alone(deviceId, async () => await sendAll(deviceId)).catch((error: unknown) =>
      log("a device could not be told what is wanted of its settings", { device: deviceId, error: errorMessage(error) }),
    );
  };

  /** A person wants what they chose here though it was changed at the device: it is asked for again once that is over. */
  const pinAgain = (deviceId: string, board: string | null, id: string): void => {
    const place = placeOf(deviceId, board, id);
    time.clearTimeout(pins.get(place));
    const timer = time.setTimeout(() => {
      pins.delete(place);
      alone(deviceId, async () => {
        const device = registry.get(deviceId);
        const one =
          device === undefined ? undefined : (await standing(device)).find(({ board: its, setting }) => its === board && setting.id === id);
        const record = one?.record;
        if (one === undefined || record?.pinned !== true || record.wanted === undefined || record.said?.value === record.wanted) return;
        if (isToBeSent({ ...one, record: { ...record, n: record.n + 1 } })) send(await put({ ...record, n: record.n + 1 }));
      }).catch((error: unknown) =>
        log("a pinned setting could not be asked for again", { device: deviceId, setting: id, error: errorMessage(error) }),
      );
    }, PIN_AGAIN_MS);
    timer.unref?.();
    pins.set(place, timer);
  };

  /** Takes what a device says is in force of a setting that a person approved. */
  const take = async (deviceId: string, board: string | null, applied: SettingApplied): Promise<boolean> => {
    const device = registry.get(deviceId);
    const { id, ...saying } = applied;
    const one =
      device === undefined ? undefined : (await standing(device)).find((other) => other.board === board && other.setting.id === id);
    // Of one that its new firmware makes another thing of, a value means nothing yet.
    if (device === undefined || one === undefined || one.held || !mayBeInForce(one.setting, saying.value)) return false;
    const { value, status, n: took = 0 } = saying;
    if (took > COUNT_MAX) return false;
    const place = placeOf(deviceId, board, id);
    const waits = [...(waiting.get(place) ?? [])];
    const before = recordOf(device, one);
    let next: DeviceSettingRecord = { ...before, n: Math.max(before.n, took) };
    let sends = false;
    if (isSetFromAfar(one.level) && status === "local") {
      // One that names the very count that is waited for took the value, and was changed there after.
      const refusing = waits.filter((waiter) => took > waiter.n && !waiter.again);
      if (refusing.length > 0) {
        // Its count is above what is kept here, as after a server is set up again: what was just chosen is asked for above it.
        next = { ...next, n: took + 1 };
        for (const waiter of refusing) Object.assign(waiter, { n: next.n, again: true });
        sends = true;
      } else if (took >= before.n) {
        // Else something was chosen here since, which it has not taken yet, and will.
        if (before.pinned && before.wanted !== undefined) {
          if (before.wanted !== value) pinAgain(deviceId, board, id);
        } else {
          next = { ...next, wanted: value };
          // It has that already, and is not sent it: it may have been changed there again meanwhile.
          const sent = watching.get(deviceId)?.sent;
          const last = sent?.get(keyOf(board, id));
          if (last !== undefined) sent?.set(keyOf(board, id), { ...last, value, n: next.n });
        }
      }
    }
    const { at: _at, ...told } = before.said ?? { at: "" };
    if (!isDeepStrictEqual(told, saying)) next = { ...next, said: { ...saying, at: now() } };
    if (!isDeepStrictEqual(next, before)) next = await put(next);
    if (sends) send(next);
    for (const waiter of waits)
      if (took >= waiter.n) waiter.settle({ how: "said", value, status, ...definedOnly({ reason: saying.reason }) });
    return true;
  };

  registry.onChange(({ kind, device: { id } }) => {
    // One that is taken out takes its settings with it, and what it waited for.
    if (kind === "removed") locks.delete(id);
    else if (watching.has(id)) sendsAll(id);
  });

  /** Wants what `choose` makes of the settings as they stand when no other change of them is under way. */
  const wantOf = async (
    device: DeviceRecord,
    choose: (all: readonly StandingSetting[]) => readonly SettingChange[],
  ): Promise<readonly SettingEnd[]> => {
    const ends = await alone(device.id, async () => {
      const all = await standing(device);
      const changes = choose(all);
      const taken: Promise<SettingEnd>[] = [];
      // All of them or none, as they stand now: a level or the firmware may have changed since they were looked at.
      const each = changes.map(({ board, id, value }) => {
        const one = all.find((other) => other.board === board && other.setting.id === id);
        if (one === undefined) throw keyedError("NOT_FOUND", "error.settings.unknown", { id: device.id, setting: id });
        mustTake(device, one, value);
        return { board, id, value, one };
      });
      for (const { board, id, value, one } of each) {
        const before = recordOf(device, one);
        const { said } = before;
        const isSo =
          said !== undefined && said.value === value && (said.n ?? 0) >= before.n && said.status !== "pending" && said.status !== "refused";
        if (isSo && watching.has(device.id)) {
          if (before.wanted !== value) await put({ ...before, wanted: value });
          taken.push(Promise.resolve({ how: "said", value, status: said.status }));
          continue;
        }
        const record = await put({ ...before, wanted: value, n: before.n + 1 });
        const place = placeOf(device.id, board, id);
        taken.push(
          new Promise((resolve) => {
            const mine: Waiting = {
              n: record.n,
              again: false,
              settle: (end) => {
                time.clearTimeout(timer);
                waiting.get(place)?.delete(mine);
                if (waiting.get(place)?.size === 0) waiting.delete(place);
                resolve(end);
              },
            };
            const timer = time.setTimeout(() => mine.settle({ how: "unanswered" }), SETTING_WAIT_MS);
            waiting.set(place, (waiting.get(place) ?? new Set()).add(mine));
            if (!send(record)) mine.settle({ how: "later" });
          }),
        );
      }
      // Not awaited in here: what the device says is taken one at a time too.
      return { taken };
    });
    return await Promise.all(ends.taken);
  };
  const want: DeviceSettings["want"] = async (device, changes) => await wantOf(device, () => changes);

  /** As loud as `change` says, of each speaker that has a volume to set. */
  const louder =
    (change: LoudnessChange) =>
    (all: readonly StandingSetting[]): readonly (SettingChange & { readonly tenthOf: (value: number) => number })[] =>
      all.flatMap(({ setting, board, held, level, record }) => {
        const isOne = setting.id === VOLUME_SETTING && !held && isSetFromAfar(level);
        if (!isOne || (setting.type !== "integer" && setting.type !== "number")) return [];
        const { min, max } = setting;
        const tenth = (max - min) / 10;
        // Of one said to be louder twice in a row, by a step from what the first asked for.
        const known = (isUntaken(record) ? record?.wanted : record?.said?.value) ?? record?.wanted ?? setting.default;
        // Where nobody knows how loud it is, by a step from the middle.
        const now = typeof known === "number" ? known : min + tenth * 5;
        const wanted = "level" in change ? min + tenth * change.level : now + tenth * change.step;
        const tenthOf = (value: number): number => (tenth === 0 ? 0 : Math.round((value - min) / tenth));
        return [{ board, id: setting.id, value: nearestOf(setting, wanted), tenthOf }];
      });

  return {
    standing,
    want,
    watch: (deviceId, sends) => {
      const watcher: Watcher = { send: sends, sent: new Map(), approved: "", early: new Map() };
      watching.set(deviceId, watcher);
      sendsAll(deviceId);
      return () => {
        if (watching.get(deviceId) === watcher) watching.delete(deviceId);
      };
    },
    shown: async (device) => ({
      connected: watching.has(device.id),
      settings: (await standing(device)).map((one) => {
        const { board, setting, leastLevel, level, held, record } = one;
        return {
          board,
          ...shapeShown(setting),
          level,
          leastLevel,
          ...definedOnly({ wanted: record?.wanted, said: record?.said }),
          pinned: record?.pinned ?? false,
          waits:
            isSetFromAfar(level) && isStillTaken(one) && record !== undefined && record.said?.value !== record.wanted && isUntaken(record),
          held,
        };
      }),
    }),
    change: async (device, { board, setting: id, value, pinned, level }) => {
      const its = (await standing(device)).filter(({ setting }) => setting.id === id);
      const [one, another] = board === undefined ? its : its.filter((other) => other.board === board);
      const named = { id: device.id, setting: id };
      if (one === undefined) throw keyedError("NOT_FOUND", "error.settings.unknown", named);
      if (another !== undefined)
        throw keyedError("INVALID_INPUT", "error.settings.whichBoard", {
          ...named,
          boards: its.map((other) => other.board ?? "").join(", "),
        });
      if (level !== undefined) {
        if (stricterLevel(level, one.leastLevel) !== level)
          throw keyedError("INVALID_INPUT", "error.settings.level", { ...named, level: one.leastLevel });
      }
      if (value !== undefined || pinned === true)
        mustTake(device, { ...one, level: stricterLevel(one.leastLevel, level ?? one.level) }, value);
      if (level !== undefined || pinned !== undefined)
        await alone(device.id, async () => {
          const now = (await standing(device)).find((other) => other.board === one.board && other.setting.id === id);
          if (now === undefined) return;
          const { level: before, ...record } = recordOf(device, now);
          const next = level ?? before;
          await put({
            ...record,
            pinned: pinned ?? record.pinned,
            // Pinned with nothing chosen yet, it is what is in force that is to hold.
            ...definedOnly({ wanted: record.wanted ?? (pinned === true ? record.said?.value : undefined) }),
            ...(next === undefined || next === now.leastLevel ? {} : { level: next }),
          });
          // One held to more than a chat or a page may change is no more wanted anywhere.
          if (value === undefined) await sendAll(device.id);
        });
      if (value !== undefined) await want(device, [{ board: one.board, id, value }]);
      else if (pinned === true) pinAgain(device.id, one.board, id);
    },
    loudness: async (device, change) => {
      if (!watching.has(device.id)) return undefined;
      if (louder(change)(await standing(device)).length === 0) return undefined;
      let speakers: ReturnType<ReturnType<typeof louder>> = [];
      const heard = wantOf(device, (all) => (speakers = louder(change)(all))).then(
        (ends): Loudness =>
          ends.flatMap((end, at) => {
            const level = end.how === "said" && typeof end.value === "number" ? speakers[at]?.tenthOf(end.value) : undefined;
            return level === undefined ? [] : [{ level }];
          })[0] ?? {},
        (error: unknown): Loudness => {
          log("a device could not be told how loud to be", { device: device.id, error: errorMessage(error) });
          return {};
        },
      );
      return await new Promise((resolve) => {
        const timer = time.setTimeout(() => resolve({}), LOUDNESS_WAIT_MS);
        void heard.then((said) => {
          time.clearTimeout(timer);
          resolve(said);
        });
      });
    },
    said: async (deviceId, board, applied) =>
      await alone(deviceId, async () => {
        if (await take(deviceId, board, applied)) return true;
        const early = watching.get(deviceId)?.early;
        // As new firmware connects it says what is in force of settings that a person is only then shown.
        if (early !== undefined && (early.size < EARLY_MAX || early.has(keyOf(board, applied.id))))
          early.set(keyOf(board, applied.id), { board, applied });
        return false;
      }),
  };
}
