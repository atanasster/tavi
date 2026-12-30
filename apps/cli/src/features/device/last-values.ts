import {
  comesAndGoes,
  manifestBodies,
  type DeviceLastRepositoryPort,
  type DeviceLastValue,
  type DeviceManifest,
  type DeviceRecord,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { LastReport } from "@tavi/sensors";

import { approvedOf, changedReadingsOf } from "./declared.js";
import { REAL_DEVICE_TIME, type DeviceTime, type DeviceTimer } from "./device-time.js";
import { lastOfBoards, sourceOf, type AskedDevice } from "./last-heard.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * The last value of each reading of the devices that come and go, kept through a restart: such a device is away for most of
 * the day, and what it measured before it left is what a person asks after. Of any other device nothing is written, for what
 * it said is asked of it again.
 */
export interface LastValues {
  /** Notes that a device measured something, which is written within a minute. */
  readonly said: (id: string) => void;
  /** Writes what a device said and is not written yet: one of its boards goes. */
  readonly went: (id: string) => void;
  /** `last` with what is kept of the device, where it said nothing newer since the owner started. */
  readonly withKept: (
    asked: Pick<AskedDevice, "device" | "last" | "approved"> & { readonly device: DeviceRecord },
  ) => Promise<readonly LastReport[]>;
  /** Writes what is not written yet, and follows the devices no more. */
  readonly stop: () => Promise<void>;
}

export interface LastValuesDependencies {
  readonly registry: Pick<DeviceRegistry, "get" | "manifests" | "onChange">;
  readonly kept: DeviceLastRepositoryPort;
  /** The last that the sources of a device said since the owner started (`WorldState.last`). */
  readonly heard: (id: string) => readonly LastReport[];
  /** The owner's clock: that a day passed while it was off counts. */
  readonly now: () => string;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
  readonly time?: Pick<DeviceTime, "setTimeout" | "clearTimeout">;
}

/** A device may measure every second, and what is lost with the power is a minute of that. */
const WRITE_AFTER_MS = 60_000;
/** The same value, taken again from how long ago it was, is a moment off. */
const SAME_WITHIN_MS = 2_000;
/** A clock that is set again is put back by a moment. By more than this, when it was so is not known. */
const AHEAD_MS = 60_000;

const isOf =
  ({ board, kind, name }: DeviceLastValue) =>
  (other: DeviceLastValue): boolean =>
    other.board === board && other.kind === kind && other.name === name;

/** Whether what is in force of a board has that value kept: it still comes and goes, and still measures that, in that unit. */
function isKept(approved: ReadonlyMap<string | null, DeviceManifest>, last: DeviceLastValue): boolean {
  const { board, kind, name } = last;
  const manifest = approved.get(board);
  if (manifest === undefined || !comesAndGoes(manifest)) return false;
  return manifestBodies(manifest).some(({ readings = [] }) =>
    readings.some(({ id, quantity, unit }) =>
      kind === "device.reading" ? id === name && quantity === last.quantity && unit === last.unit : quantity === name,
    ),
  );
}

export function lastValues({ registry, kept, heard, now, warn, time = REAL_DEVICE_TIME }: LastValuesDependencies): LastValues {
  /** The devices with something that is not written yet. */
  const due = new Set<string>();
  /** Whether a device has a board that comes and goes, until it is described anew: most have none, and are read once. */
  const comes = new Map<string, boolean>();
  let timer: DeviceTimer | undefined;
  let isStopped = false;
  /** One after another: each write is of what the one before it left. */
  let before: Promise<void> = Promise.resolve();

  /**
   * Those of `stored` that are still what `device` measures: its new firmware may make something else of a reading. One that
   * is still to come was written while the clock was ahead, and nobody knows when it was so.
   */
  const standing = async (
    device: DeviceRecord,
    approved: ReadonlyMap<string | null, DeviceManifest>,
    stored: readonly DeviceLastValue[],
  ): Promise<readonly DeviceLastValue[]> => {
    const changed = await changedReadingsOf(registry, device);
    const latestMs = Date.parse(now()) + AHEAD_MS;
    return stored.filter(
      (value) =>
        isKept(approved, value) &&
        Date.parse(value.at) <= latestMs &&
        !(value.kind === "device.reading" && changed.get(value.board)?.has(value.name) === true),
    );
  };

  const write = async (id: string): Promise<void> => {
    const device = registry.get(id);
    if (device === undefined || !device.keepsSaid) return;
    const approved = await approvedOf(registry, device);
    const isComing = [...approved.values()].some(comesAndGoes);
    comes.set(id, isComing);
    const stored = await kept.list(id);
    if (!isComing) {
      // One that did until its new description was approved leaves nothing behind.
      if (stored.length > 0) await kept.put(id, []);
      return;
    }
    const nowMs = Date.parse(now());
    const live = lastOfBoards({ device, last: heard(id), approved })
      .flatMap(({ board, readings }) =>
        readings.map(
          ({ id: reading, quantity, unit = null, value, ageMs }): DeviceLastValue => ({
            ...{ board, value, at: new Date(nowMs - ageMs).toISOString() },
            ...(reading === undefined
              ? { kind: "env.reading", name: quantity, quantity: null, unit: null }
              : { kind: "device.reading", name: reading, quantity, unit }),
          }),
        ),
      )
      .toSorted((one, other) => Date.parse(other.at) - Date.parse(one.at));
    // Of a device that is one thing, two sensors may measure the same: the newer of them.
    const newest = await standing(
      device,
      approved,
      live.filter((value, at) => live.findIndex(isOf(value)) === at),
    );
    const older = await standing(device, approved, stored);
    const next = [...newest, ...older.filter((value) => !newest.some(isOf(value)))];
    const isWritten = (value: DeviceLastValue): boolean =>
      stored.some(
        (one) =>
          isOf(value)(one) &&
          one.value === value.value &&
          one.quantity === value.quantity &&
          one.unit === value.unit &&
          Math.abs(Date.parse(one.at) - Date.parse(value.at)) < SAME_WITHIN_MS,
      );
    if (next.length === stored.length && next.every(isWritten)) return;
    await kept.put(id, next);
  };

  /** Has what is due written within a minute, also what could not be written before: one that is away says nothing more. */
  const arm = (): void => {
    if (timer !== undefined || isStopped) return;
    timer = time.setTimeout(() => void writeAll(), WRITE_AFTER_MS);
    timer.unref?.();
  };
  const writeDue = (ids: readonly string[]): Promise<void> => {
    for (const id of ids)
      if (due.delete(id))
        before = before
          .then(async () => await write(id))
          .catch((error: unknown) => {
            due.add(id);
            arm();
            warn(`what a device last measured could not be kept${isStopped ? "" : "; it is tried again"}`, {
              device: id,
              error: errorMessage(error),
            });
          });
    return before;
  };
  const writeAll = (): Promise<void> => {
    time.clearTimeout(timer);
    timer = undefined;
    return writeDue([...due]);
  };
  const said = (id: string): void => {
    if (comes.get(id) === false) return;
    due.add(id);
    arm();
  };

  const stopFollowing = registry.onChange(({ kind, device: { id } }) => {
    comes.delete(id);
    if (kind === "removed") due.delete(id);
    else {
      due.add(id);
      void writeDue([id]);
    }
  });

  return {
    said,
    went: (id) => void writeDue([id]),
    withKept: async ({ device, last, approved }) => {
      if (!device.keepsSaid || ![...approved.values()].some(comesAndGoes)) return last;
      let stored: readonly DeviceLastValue[];
      try {
        stored = await standing(device, approved, await kept.list(device.id));
      } catch (error) {
        warn("what a device last measured could not be read", { device: device.id, error: errorMessage(error) });
        return last;
      }
      const said = lastOfBoards({ device, last, approved });
      const nowMs = Date.parse(now());
      const older = stored.flatMap((value): LastReport[] => {
        const { board, kind, name } = value;
        const readings = said.find((one) => one.board === board)?.readings ?? [];
        if (readings.some(({ id, quantity }) => (kind === "device.reading" ? id === name : id === undefined && quantity === name)))
          return [];
        return [
          {
            source: sourceOf(device.handle, board ?? undefined),
            kind,
            data: { [kind === "device.reading" ? "reading" : "quantity"]: name, value: value.value },
            ageMs: Math.max(0, nowMs - Date.parse(value.at)),
            holds: false,
          },
        ];
      });
      return [...last, ...older];
    },
    stop: async () => {
      stopFollowing();
      isStopped = true;
      await writeAll();
    },
  };
}
