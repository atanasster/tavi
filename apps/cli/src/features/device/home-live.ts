import type { DeviceSeen, HomeReadingKind } from "@tavi/contracts";
import { serialLock, type SerialLock } from "@tavi/node-kit";

import type { DeviceCallEnd } from "./calls.js";
import { REAL_DEVICE_TIME, type DeviceTime } from "./device-time.js";
import type { Refresher } from "./home-part.js";
import type { Reads, ReadSource } from "./reads.js";

/**
 * The home's readings as they are this minute. A sensor of a device's measures every so many minutes, as its person set it,
 * and that is what is remembered. Somebody who looks at one, or asks how it is now, is told something newer: tavi has the
 * device measure, with the tool that the reading itself names for that (`refreshedBy`). One that names none, or that is
 * another home system's, is as new as it was sent.
 *
 * What is looked at is known here for as long as it is, and is in no file, log or report.
 */

/** How often a reading is measured while somebody looks at it. */
const LIVE_EVERY_MS = 30_000;
/** One that somebody asks for is measured again where it is older. */
const OLD_MS = 60_000;
/** Whoever turns to a page and away again has nothing measured that was measured so short a time ago. */
const JUST_MS = 10_000;
/** So long somebody who asks waits for it at the most: then they are told what there is. */
const WAIT_MS = 8_000;
/** How long a reading may take to be here once its device says that it measured, and how often it is looked for. */
const COMES_MS = 2_000;
const LOOK_MS = 100;
/** A board does one thing at a time: one that is busy, with something that is not asked for here, is asked again so often. */
const BUSY_TRIES = 5;
const BUSY_AGAIN_MS = 400;

/** A sensor of the home, as what it is there, and when it was heard last. */
export interface LiveSensor {
  readonly sensor: string;
  readonly is: HomeReadingKind;
  readonly heardAt: number | undefined;
}

export interface HomeLiveDependencies {
  readonly reads: Pick<Reads, "watch">;
  /** The sensors behind what is looked at, of those that the device shows now. */
  readonly lookedAt: (deviceId: string, workspaceId: string, looks: NonNullable<DeviceSeen["home"]>) => readonly LiveSensor[];
  /** When it was heard last. */
  readonly heardAt: (sensor: Pick<LiveSensor, "sensor" | "is">) => number | undefined;
  /** What measures it now, where its device has such a tool. */
  readonly refresherOf: (sensor: string) => Promise<Refresher | undefined>;
  readonly call: (refresher: Refresher) => Promise<DeviceCallEnd>;
  /** It could not be found out what measures that sensor. */
  readonly missed: (sensor: string, error: unknown) => void;
  /** Milliseconds since 1970. */
  readonly now: () => number;
  readonly time?: Pick<DeviceTime, "setTimeout" | "clearTimeout">;
}

export interface HomeLive {
  /** A glass of the device is there, known by its connection. Answers how to say that it is gone. */
  watch(deviceId: string, workspaceId: string, by: object): () => void;
  /** What is looked at there now. */
  seen(seen: DeviceSeen, by: object): void;
  /** Has those measured again that are older than a minute. Answers once they are here, or whoever asks has waited long enough. */
  fresh(sensors: readonly LiveSensor[]): Promise<void>;
  /** Has a device measure, once it is done with whatever else is measured there. */
  call(refresher: Refresher): Promise<DeviceCallEnd>;
}

interface Glass {
  readonly deviceId: string;
  readonly workspaceId: string;
  source: ReadSource<unknown> | undefined;
  readonly read: ReturnType<Reads["watch"]>;
}

const boardOf = ({ deviceId, board }: Refresher): string => JSON.stringify([deviceId, board]);
const keyOf = ({ deviceId, board, tool }: Refresher): string => JSON.stringify([deviceId, board, tool]);

export function createHomeLive({
  reads,
  lookedAt,
  heardAt,
  refresherOf,
  call,
  missed,
  now,
  time = REAL_DEVICE_TIME,
}: HomeLiveDependencies): HomeLive {
  const glasses = new Map<object, Glass>();
  let looks = 0;
  const pause = async (ms: number): Promise<void> => await new Promise((resolve) => void time.setTimeout(() => resolve(), ms));

  const turns = new Map<string, SerialLock>();
  const inTurn = async (by: Refresher): Promise<DeviceCallEnd> => {
    const board = boardOf(by);
    const turn = turns.get(board) ?? serialLock();
    turns.set(board, turn);
    return await turn(async () => {
      let end = await call(by);
      for (let tried = 1; tried < BUSY_TRIES && end.how === "refused" && end.refused === "busy"; tried += 1) {
        await pause(BUSY_AGAIN_MS);
        end = await call(by);
      }
      return end;
    });
  };
  /** A page and a question that want the same are served by one measurement. */
  const measuring = new Map<string, Promise<boolean>>();
  const begun = new Map<string, number>();
  const measure = async (by: Refresher): Promise<boolean> => {
    const key = keyOf(by);
    const under = measuring.get(key);
    if (under !== undefined) return await under;
    const at = now();
    for (const [other, was] of begun) if (at - was > JUST_MS) begun.delete(other);
    begun.set(key, at);
    const end = inTurn(by).then(
      (ended) => ended.how === "ended" && ended.outcome === "done",
      () => false,
    );
    measuring.set(key, end);
    try {
      return await end;
    } finally {
      measuring.delete(key);
    }
  };
  /** Each tool once, though it measures several of them, with those that it is the tool of. */
  const refreshersOf = async (sensors: readonly LiveSensor[]) => {
    const found = await Promise.all(
      sensors.map(async (one) => {
        try {
          return { one, by: await refresherOf(one.sensor) };
        } catch (error) {
          // The others are measured, and that one is told as it was.
          missed(one.sensor, error);
          return { one, by: undefined };
        }
      }),
    );
    const tools = new Map<string, { readonly by: Refresher; readonly sensors: readonly LiveSensor[] }>();
    for (const { one, by } of found) {
      if (by === undefined) continue;
      const key = keyOf(by);
      tools.set(key, { by, sensors: [...(tools.get(key)?.sensors ?? []), one] });
    }
    return [...tools.values()];
  };
  /** Until all of them were heard since. */
  const come = async (sensors: readonly LiveSensor[]): Promise<void> => {
    for (let waited = 0; waited < COMES_MS; waited += LOOK_MS) {
      if (sensors.every((one) => (heardAt(one) ?? 0) > (one.heardAt ?? 0))) return;
      await pause(LOOK_MS);
    }
  };
  const isJust = (at: number | undefined): boolean => at !== undefined && now() - at < JUST_MS;

  return {
    watch(deviceId, workspaceId, by) {
      glasses.get(by)?.read.gone();
      const mine: Glass = {
        deviceId,
        workspaceId,
        source: undefined,
        read: reads.watch({
          wants: () => ({
            sources: mine.source === undefined ? [] : [mine.source],
            light: mine.source === undefined ? "dark" : "lit",
            untilMs: Number.POSITIVE_INFINITY,
          }),
          // What was measured comes to the screen as every reading does.
          told: () => {},
        }),
      };
      glasses.set(by, mine);
      return () => {
        mine.read.gone();
        if (glasses.get(by) === mine) glasses.delete(by);
      };
    },
    seen({ home = [], light }, by) {
      const mine = glasses.get(by);
      if (mine === undefined) return;
      looks += 1;
      const key = String(looks);
      // One that has dimmed is looked at by nobody.
      mine.source =
        light !== "lit" || home.length === 0
          ? undefined
          : {
              key,
              kind: key,
              everyMs: { lit: LIVE_EVERY_MS, dimmed: LIVE_EVERY_MS },
              // Found out each time anew: a person may have changed what the device shows, and its firmware may be one that nobody approved.
              read: async () => {
                const tools = await refreshersOf(lookedAt(mine.deviceId, mine.workspaceId, home));
                const due = tools.filter(
                  ({ by: tool, sensors }) => !isJust(begun.get(keyOf(tool))) && !sensors.every((one) => isJust(one.heardAt)),
                );
                await Promise.all(due.map(async ({ by: tool }) => await measure(tool)));
                return true;
              },
            };
      mine.read.changed();
    },
    async fresh(sensors) {
      const at = now();
      const old = sensors.filter(({ heardAt: heard }) => heard === undefined || at - heard > OLD_MS);
      if (old.length === 0) return;
      let callOff = (): void => {};
      const waited = new Promise<void>((resolve) => {
        const timer = time.setTimeout(() => resolve(), WAIT_MS);
        callOff = () => time.clearTimeout(timer);
      });
      const measured = refreshersOf(old).then(
        async (tools) =>
          await Promise.all(
            tools.map(async ({ by, sensors: its }) => {
              if (await measure(by)) await come(its);
            }),
          ),
      );
      try {
        await Promise.race([measured, waited]);
      } finally {
        callOff();
      }
    },
    call: inTurn,
  };
}
