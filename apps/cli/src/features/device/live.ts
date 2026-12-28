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

import { changeText, priceText, type Priced, type PriceQuote, type PriceReader } from "../prices/finnhub.js";
import { REAL_DEVICE_TIME } from "./device-time.js";
import { namedDeviceStateFolder } from "./named.js";

/**
 * The numbers a named device keeps on its screen (`device.live`): prices followed by asking for them there. The model
 * is asked once, to begin; from then on they are read here, every few seconds, for as long as the device watches.
 *
 * Each ends when told to stop, or with the day. One whose market is closed is looked at seldom, whatever the others do. One that
 * cannot be read says so after `PAUSED_AFTER` tries, with the last price it had. They are kept over a restart, and
 * while the device is away nothing is read: nobody is looking.
 */

/**
 * How often a number that moves is read, and one whose market is closed. Four numbers four times a minute, and whether the
 * market is open, are 17 of the 60 calls a minute Finnhub's free plan allows.
 */
const EVERY_MS = 15_000;
const CLOSED_EVERY_MS = 10 * 60_000;
/**
 * One that is due this soon after a reading is read with it, so that the device is told of both at once. Its last one is
 * then older than the reader keeps a price (`QUOTE_KEPT_MS`), so that it is given a new one.
 */
const TOGETHER_MS = 5_000;
/** A timer may fire a moment before its time. */
const EARLY_MS = 50;
/** After this many readings missed one after another, it is said to be paused. */
const PAUSED_AFTER = 4;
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
  /** Runs `act` once after `ms`, and answers how to call it off; absent, a real timer. */
  readonly after?: (ms: number, act: () => void) => () => void;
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

interface Watching {
  readonly workspaceId: string;
  readonly send: (numbers: readonly DeviceLiveNumber[]) => void;
  /** What was sent last, so that a reading that changed nothing is not sent; nothing yet as it opens. */
  sent: string | undefined;
  /** When each symbol is to be read next; one that is not here, now. */
  readonly due: Map<string, number>;
  callOff: () => void;
  /** Aborted as the watch ends, or as a newer reading begins. */
  reading: AbortController;
}

const soon = (ms: number, act: () => void): (() => void) => {
  const timer = REAL_DEVICE_TIME.setTimeout(act, ms);
  timer.unref?.();
  return () => REAL_DEVICE_TIME.clearTimeout(timer);
};

export function createLiveNumbers(deps: LiveNumbersDependencies): LiveNumbers {
  const after = deps.after ?? soon;
  const kept = new Map<string, Kept | undefined>();
  const watching = new Map<string, Watching>();
  /** The last price of each symbol, and how many readings were missed since. */
  const last = new Map<string, { readonly quote?: PriceQuote; readonly missed: number }>();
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
    const known = last.get(symbol);
    const quote = known?.quote;
    if (known === undefined || quote === undefined) return undefined;
    const state = quote.market === "closed" ? "closed" : quote.late === true ? "late" : "live";
    return {
      title,
      value: priceText(quote.price),
      ...(quote.changePercent === undefined ? {} : { change: changeText(quote.changePercent), up: quote.changePercent >= 0 }),
      state: known.missed >= PAUSED_AFTER ? "paused" : state,
      at: quote.at,
    };
  };

  const refresh = async (deviceId: string): Promise<void> => {
    const watch = watching.get(deviceId);
    if (watch === undefined) return;
    watch.callOff();
    watch.reading.abort();
    const reading = new AbortController();
    watch.reading = reading;
    const before = keptOn(deviceId);
    const theirs = before?.workspaceId === watch.workspaceId && deps.ownerAllowed(before.workspaceId, before.principalId);
    const followed = before !== undefined && theirs ? before.followed.filter((one) => Date.parse(one.until) > nowMs()) : [];
    if (before !== undefined && theirs && followed.length !== before.followed.length) keep(deviceId, { ...before, followed });
    const now = nowMs();
    const isDue = ({ symbol }: { readonly symbol: string }): boolean => (watch.due.get(symbol) ?? 0) <= now + EARLY_MS;
    const together = ({ symbol }: { readonly symbol: string }): boolean => (watch.due.get(symbol) ?? 0) <= now + TOGETHER_MS;
    await Promise.all(
      (followed.some(isDue) ? followed.filter(together) : []).map(async ({ symbol, title }) => {
        try {
          last.set(symbol, { quote: await deps.prices.quote({ symbol, title }, reading.signal), missed: 0 });
        } catch {
          if (reading.signal.aborted) return;
          // Why is no concern of a screen: that it is old is, and it says that.
          const known = last.get(symbol);
          last.set(symbol, { ...(known?.quote === undefined ? {} : { quote: known.quote }), missed: (known?.missed ?? 0) + 1 });
        }
        // Only a reading that said so makes it slow: one that was missed is tried again soon.
        const known = last.get(symbol);
        const closed = known?.missed === 0 && known.quote?.market === "closed";
        if (!reading.signal.aborted) watch.due.set(symbol, nowMs() + (closed ? CLOSED_EVERY_MS : EVERY_MS));
      }),
    );
    if (reading.signal.aborted) return;
    const numbers = followed.flatMap(({ symbol, title }) => numberOf(title, symbol) ?? []);
    const told = JSON.stringify(numbers);
    if (told !== watch.sent) {
      watch.sent = told;
      watch.send(numbers);
    }
    if (followed.length === 0) return;
    const next = Math.min(...followed.map((one) => Math.min(watch.due.get(one.symbol) ?? 0, Date.parse(one.until))));
    watch.callOff = after(Math.max(1_000, next - nowMs()), () => begin(deviceId));
  };
  const begin = (deviceId: string): void => {
    refresh(deviceId).catch((error: unknown) =>
      deps.warn("the numbers a device shows could not be read", { device: deviceId, reason: errorMessage(error) }),
    );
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
      const earlier = watching.get(deviceId);
      earlier?.callOff();
      earlier?.reading.abort();
      const mine: Watching = { workspaceId, send, sent: undefined, due: new Map(), callOff: () => {}, reading: new AbortController() };
      watching.set(deviceId, mine);
      begin(deviceId);
      return () => {
        mine.callOff();
        mine.reading.abort();
        if (watching.get(deviceId) === mine) watching.delete(deviceId);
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
      watching.get(deviceId)?.due.delete(priced.symbol);
      begin(deviceId);
      return { until, ...(gone === undefined ? {} : { instead: gone.title }) };
    },
    async stop(context, symbol) {
      const deviceId = await deviceOf(context);
      const before = keptOn(deviceId);
      if (before === undefined || before.workspaceId !== context.workspaceId) return 0;
      const followed = symbol === undefined ? [] : before.followed.filter((one) => one.symbol !== symbol);
      keep(deviceId, { ...before, followed });
      begin(deviceId);
      return before.followed.length - followed.length;
    },
    forget: (deviceId) => void kept.delete(deviceId),
  };
}
