import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEVICE_LIVE_MAX,
  TaviError,
  deviceOfChat,
  type DeviceLiveNumber,
  type InvocationContext,
  type PersistencePort,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeJsonAtomic } from "@tavi/node-kit";
import { z } from "zod";

import { changeText, priceSource, priceText, type Priced, type PriceReader } from "../prices/finnhub.js";
import { priceState } from "../prices/shown.js";
import { namedDeviceStateFolder } from "./named.js";
import type { Reads } from "./reads.js";

/**
 * The numbers a named device keeps on its screen (`device.live`): prices followed by asking for them there. The model
 * is asked once, to begin; from then on they are read here, every few seconds, for as long as the device watches.
 *
 * Each ends when told to stop, or with the day. One whose market is closed is looked at seldom, whatever the others do. One that
 * cannot be read says so after a few tries (`priceState`), with the last price it had. They are kept over a restart, and
 * while the device is away nothing is read: nobody is looking.
 */

/** They end with the day, but one asked for late in the evening is still seen for an hour. */
const LEAST_MS = 60 * 60_000;

const LIVE_FILE = "live.json";
const FollowedSchema = z.strictObject({ symbol: z.string().min(1).max(40), title: z.string().min(1).max(16), until: z.iso.datetime() });
const KeptSchema = z.strictObject({
  workspaceId: z.string().min(1),
  principalId: z.string().min(1),
  followed: z.array(FollowedSchema).max(DEVICE_LIVE_MAX),
});
type Kept = z.infer<typeof KeptSchema>;

export interface LiveNumbersDependencies {
  readonly dataDirectory: string;
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get">;
  readonly prices: PriceReader;
  readonly now: () => string;
  readonly zoneOf: (workspaceId: string) => Promise<string>;
  /** Whether the person still acts in the workspace: nothing is read for one who does not. */
  readonly ownerAllowed: (workspaceId: string, principalId: string) => boolean;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
  /** Reads what is in view, for this and for whatever else of a device shows a price. */
  readonly reads: Reads;
}

export interface LiveNumbers {
  /** The device watches: it is sent what it shows now, and each change from here on. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, send: (numbers: readonly DeviceLiveNumber[]) => void): () => void;
  /** Shows a price on the device whose chat asks, for the rest of the day. The oldest gives way to a fifth. */
  follow(context: InvocationContext, priced: Priced): Promise<{ readonly until: string; readonly instead?: string }>;
  /** Takes one off that device's screen, or all of them: how many went. */
  stop(context: InvocationContext, symbol?: string): Promise<number>;
  /** The device was taken out, or another added under its id: what it showed is nobody's. */
  forget(deviceId: string): void;
}

export function createLiveNumbers(deps: LiveNumbersDependencies): LiveNumbers {
  const kept = new Map<string, Kept | undefined>();
  const watching = new Map<string, ReturnType<Reads["watch"]>>();
  const nowMs = (): number => Date.parse(deps.now());

  const fileOf = (deviceId: string): string => join(namedDeviceStateFolder(deps.dataDirectory, deviceId), LIVE_FILE);
  const keptOn = (deviceId: string): Kept | undefined => {
    if (kept.has(deviceId)) return kept.get(deviceId);
    let read: Kept | undefined;
    try {
      read = KeptSchema.parse(JSON.parse(readFileSync(fileOf(deviceId), "utf8")));
    } catch {
      // None yet, or one cut short: the person asks again.
    }
    kept.set(deviceId, read);
    return read;
  };
  const keep = (deviceId: string, next: Kept): void => {
    kept.set(deviceId, next);
    try {
      makePrivateDirectory(namedDeviceStateFolder(deps.dataDirectory, deviceId));
      writeJsonAtomic(fileOf(deviceId), next, { mode: 0o600 });
    } catch (error) {
      deps.warn("what a device shows could not be kept", { device: deviceId, reason: errorMessage(error) });
    }
  };

  const numberOf = (title: string, symbol: string): DeviceLiveNumber | undefined => {
    const known = deps.reads.last(priceSource(deps.prices, { symbol, title }));
    const quote = known?.value;
    if (known === undefined || quote === undefined) return undefined;
    return {
      title,
      value: priceText(quote.price),
      ...(quote.changePercent === undefined ? {} : { change: changeText(quote.changePercent), up: quote.changePercent >= 0 }),
      state: priceState(known, quote),
      at: quote.at,
    };
  };

  /** What it shows now, and until when the first of that is over; nothing of one who no longer acts there. */
  const followedOn = (deviceId: string, workspaceId: string): Kept["followed"] => {
    const theirs = keptOn(deviceId);
    if (theirs?.workspaceId !== workspaceId || !deps.ownerAllowed(workspaceId, theirs.principalId)) return [];
    return theirs.followed.filter((one) => Date.parse(one.until) > nowMs());
  };

  const deviceOf = async (context: InvocationContext): Promise<string> => {
    const chat = await deps.tasks.get(context.chatTaskId ?? context.runId);
    const deviceId = chat === undefined ? undefined : deviceOfChat(chat);
    if (deviceId === undefined) throw new TaviError("INVALID_INPUT", "only a device's own chat has a screen to keep a price on");
    return deviceId;
  };
  /** The time left of today where the person is. */
  const restOfDay = async (workspaceId: string, now: Date): Promise<number> => {
    const timeZone = await deps.zoneOf(workspaceId);
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const [hours = 0, minutes = 0] = clock.format(now).split(":").map(Number);
    return (24 * 60 - hours * 60 - minutes) * 60_000;
  };

  return {
    watch(deviceId, workspaceId, send) {
      let sent: string | undefined;
      let open = false;
      const watch = deps.reads.watch({
        wants: () => {
          const followed = followedOn(deviceId, workspaceId);
          return {
            sources: followed.map((one) => priceSource(deps.prices, one)),
            // A board that is told `live` does not say when it is dark.
            light: "lit",
            untilMs: Math.min(...followed.map((one) => Date.parse(one.until))),
          };
        },
        told: () => {
          if (!open) return;
          const followed = followedOn(deviceId, workspaceId);
          const numbers = followed.flatMap(({ symbol, title }) => numberOf(title, symbol) ?? []);
          const told = JSON.stringify(numbers);
          // As it opens it is told once all were asked for, not that there is nothing yet; and then only what changed.
          const asked = followed.every((one) => deps.reads.last(priceSource(deps.prices, one)) !== undefined);
          if (told === sent || (sent === undefined && !asked)) return;
          sent = told;
          send(numbers);
        },
      });
      watching.get(deviceId)?.gone();
      watching.set(deviceId, watch);
      // Its watch is answered first: what it is told before that belongs to no watch it knows of.
      const first = setImmediate(() => {
        open = true;
        watch.changed();
      });
      return () => {
        clearImmediate(first);
        watch.gone();
        if (watching.get(deviceId) === watch) watching.delete(deviceId);
      };
    },
    async follow(context, priced) {
      const deviceId = await deviceOf(context);
      const now = nowMs();
      const lasts = Math.max(LEAST_MS, await restOfDay(context.workspaceId, new Date(now)));
      const until = new Date(now + lasts).toISOString();
      const before = keptOn(deviceId);
      const others = (before?.workspaceId === context.workspaceId ? before.followed : []).filter(
        (one) => one.symbol !== priced.symbol && Date.parse(one.until) > now,
      );
      const gone = others.length === DEVICE_LIVE_MAX ? others.shift() : undefined;
      const followed = [...others, { symbol: priced.symbol, title: priced.title, until }];
      keep(deviceId, { workspaceId: context.workspaceId, principalId: context.principalId, followed });
      // Asked for again, it is read again.
      deps.reads.again(priceSource(deps.prices, priced).key);
      watching.get(deviceId)?.changed();
      return { until, ...(gone === undefined ? {} : { instead: gone.title }) };
    },
    async stop(context, symbol) {
      const deviceId = await deviceOf(context);
      const before = keptOn(deviceId);
      if (before === undefined || before.workspaceId !== context.workspaceId) return 0;
      const followed = symbol === undefined ? [] : before.followed.filter((one) => one.symbol !== symbol);
      keep(deviceId, { ...before, followed });
      watching.get(deviceId)?.changed();
      return before.followed.length - followed.length;
    },
    forget: (deviceId) => void kept.delete(deviceId),
  };
}
