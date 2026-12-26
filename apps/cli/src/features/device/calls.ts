import { DEVICE_SAY_TTL_MS, DEVICE_SPOKEN_MAX, type CallRefusal, type DeviceClientEvent, type DevicePayload } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";
import { MoodTagReader, scriptLanguage, speakable } from "@tavi/plugin-device/speech";

import { REAL_DEVICE_TIME, type DeviceTime, type DeviceTimer } from "./device-time.js";

/**
 * What the chats have a named device do: say something, show it (`device.say`, `device.show`), or run a tool that its
 * manifest declares (`device.call`). The owner sends it to
 * the device that watches, and waits for the one answer that says how it ended. Nothing is kept for a device that is
 * away, and nothing is sent twice, though the step that called for it is run again: words that come an hour late are
 * worse than none.
 */

type AskedKind = "device.say" | "device.show" | "device.call" | "device.cancel";
type Asked = Extract<DeviceClientEvent, { readonly kind: AskedKind }>;
/** One of those events, without the envelope its connection gives it. */
export type DeviceAsk = Asked extends infer One
  ? One extends Asked
    ? Omit<One, "protocolVersion" | "epoch" | "sequence" | "runId" | "attemptId" | "at">
    : never
  : never;

/** A whole reply without the tag that names its mood (`voice.moodTag`), which is for a face and not for words. */
export function withoutMoodTag(reply: string): string {
  const reader = new MoodTagReader();
  return `${reader.push(reply)}${reader.end()}`;
}

/** What a device answers to one of them. */
export type DeviceCallAnswer = Extract<DevicePayload, { readonly action: "accept" | "progress" | "result" }>;
type Result = Extract<DevicePayload, { readonly action: "result" }>;

/** What became of it: `away` and `long`, nothing was sent; `unknown`, it was, and whether it was done nobody can say. */
export type DeviceCallEnd =
  | { readonly how: "away" }
  | { readonly how: "long" }
  | { readonly how: "unknown" }
  | { readonly how: "refused"; readonly refused: CallRefusal }
  | (Omit<Result, "action" | "id" | "ref"> & { readonly how: "ended" });

export interface DeviceCalls {
  /**
   * The device watches, on a connection that takes these; `send` answers whether it went out. Answers how to stop. One
   * that takes the place of another goes on with what that was asked.
   */
  watch(deviceId: string, send: (ask: DeviceAsk) => boolean): () => void;
  /**
   * Says it aloud there once nobody talks, and answers when it was heard to its end, or why not. `key` is the call's own:
   * the same one again is answered as it was, and not said again.
   */
  say(call: DeviceCall & { readonly workspaceId: string }): Promise<DeviceCallEnd>;
  /**
   * Shows it on the device's screens: on those that the device shows words on itself, and on those the owner draws on, which
   * `draw` does, answering whether there was one. Shown on any, it was shown. `tainted`: the chat had read something from outside.
   */
  show(call: DeviceCall & { readonly draw?: () => boolean; readonly tainted?: boolean }): Promise<DeviceCallEnd>;
  /** Runs a tool of the device's own, on the board that has it. One that is not taken at once, or not over in `maxMs`, is taken back. */
  call(
    call: Omit<DeviceCall, "text"> & {
      readonly board: string | null;
      readonly tool: string;
      readonly input: Extract<Asked, { readonly kind: "device.call" }>["input"];
      readonly maxMs: number;
      /**
       * It moves the device, which says that it stops so soon once a call is taken back. Taken back, it is over as the
       * device says that it is, or once that has had its time: whoever took it back is told how it ended.
       */
      readonly moves?: { readonly stopMs?: number | undefined } | undefined;
    },
  ): Promise<DeviceCallEnd>;
  /**
   * Ends whatever the device was asked to say, show or do and has not ended, what is still being made ready with it, but
   * for its own `stop`: nobody can say how much of it was done.
   */
  stop(deviceId: string): void;
  /** What the device answered; false when nothing of that id is open for it. */
  answered(deviceId: string, answer: DeviceCallAnswer): boolean;
}

interface DeviceCall {
  readonly deviceId: string;
  readonly text: string;
  readonly key: string;
  readonly signal?: AbortSignal;
}

/** What the log says of a device that moved on. */
export const STOPPED_LATE = "a device stopped later than it says it does, or did not say that it did, once a movement was taken back";

/** The longest the words of one call take to be said, by a slow voice. */
const SAYING_MS = 150_000;
export const DEVICE_SAY_WAIT_MS = DEVICE_SAY_TTL_MS + SAYING_MS;
const SHOW_WAIT_MS = 10_000;
/** How long a call of a tool of the device's own stays worth beginning. */
export const DEVICE_CALL_START_MS = 5_000;
/** What an answer may take to come, once it is due: that it was taken, or its end. */
const END_SLACK_MS = 2_000;
/** How soon what moves is taken to stop, where the device does not say. */
const STOPS_MS = 1_000;
/** How many calls' ends are kept, for one that is run again. */
const KEPT_MAX = 256;

/** Runs what has a key once: the same key again is answered as it was, unless `undone` says that nothing was done. */
export function onlyOnce<End>(undone: (end: End) => boolean): (key: string, run: () => Promise<End>) => Promise<End> {
  const sent = new Map<string, Promise<End>>();
  return async (key, run) => {
    const before = sent.get(key);
    if (before !== undefined) return await before;
    const running = run();
    sent.set(key, running);
    if (sent.size > KEPT_MAX) sent.delete(sent.keys().next().value ?? "");
    try {
      const end = await running;
      if (undone(end)) sent.delete(key);
      return end;
    } catch (error) {
      sent.delete(key);
      throw error;
    }
  };
}

interface Open {
  readonly deviceId: string;
  readonly settle: (end: DeviceCallEnd) => void;
  /** Undefined for what no stop takes back: a stop. Once is enough. */
  readonly cancel: (() => void) | undefined;
  /** The device has begun it. */
  readonly begun: () => void;
}

export function createDeviceCalls({
  newId,
  localeOf,
  stoppedLate,
  time = REAL_DEVICE_TIME,
}: {
  /** A new id for a call, unique while the owner runs. */
  readonly newId: () => string;
  /** The language the device speaks by itself. */
  readonly localeOf: (workspaceId: string, deviceId: string) => Promise<Locale>;
  /** A movement that was taken back ended later than the device says it stops: so long after, or not that it said. */
  readonly stoppedLate?: (late: {
    readonly deviceId: string;
    readonly tool: string;
    readonly tookMs?: number;
    readonly withinMs: number;
  }) => void;
  readonly time?: DeviceTime;
}): DeviceCalls {
  const watching = new Map<string, (ask: DeviceAsk) => boolean>();
  const open = new Map<string, Open>();

  /** How many calls were sent: a device passes over one whose count is not above the last it took. */
  let count = 0;
  /** How often each device was stopped: what was asked of it before is not sent after. */
  const stops = new Map<string, number>();
  const stopsOf = (deviceId: string): number => stops.get(deviceId) ?? 0;
  const ask = async (
    deviceId: string,
    make: (id: string) => DeviceAsk,
    waitMs: number,
    signal?: AbortSignal,
    /** How long it is waited for to be taken, where that is said. */
    takenMs?: number,
    /** It is a stop itself: another takes it back no more. */
    isStop = false,
    moves?: { readonly tool: string; readonly stopMs?: number | undefined },
  ): Promise<DeviceCallEnd> => {
    signal?.throwIfAborted();
    const send = watching.get(deviceId);
    if (send === undefined) return { how: "away" };
    const id = newId();
    let timer: DeviceTimer | undefined;
    const waits = (then: () => void, ms: number): void => {
      time.clearTimeout(timer);
      timer = time.setTimeout(then, ms);
      timer.unref?.();
    };
    let taken = takenMs === undefined;
    let backAtMs: number | undefined;
    let forget: (() => void) | undefined;
    const ended = new Promise<DeviceCallEnd>((settle) => {
      const over = (end: DeviceCallEnd): void => {
        if (open.delete(id)) settle(end);
      };
      /** How long the device took to say that it stopped, where it had begun and says how long that takes. */
      const measured = (tookMs?: number): void => {
        const withinMs = moves?.stopMs;
        if (moves === undefined || withinMs === undefined || !taken || (tookMs !== undefined && tookMs <= withinMs)) return;
        stoppedLate?.({ deviceId, tool: moves.tool, withinMs, ...definedOnly({ tookMs }) });
      };
      const cancel = (): void => {
        // It is over, or was taken back already.
        if (!open.has(id) || backAtMs !== undefined) return;
        backAtMs = time.monotonicMs();
        // Whichever connection there is now: a device that knows nothing of it passes it over.
        watching.get(deviceId)?.({ kind: "device.cancel", id });
        if (moves === undefined) return over({ how: "unknown" });
        // It may move still: nothing else moves it, and nobody is told that it stopped, until it says so.
        waits(
          () => {
            measured();
            over({ how: "unknown" });
          },
          (moves.stopMs ?? STOPS_MS) + END_SLACK_MS,
        );
      };
      open.set(id, {
        deviceId,
        cancel: isStop ? undefined : cancel,
        begun: () => {
          if (!taken && backAtMs === undefined) waits(cancel, waitMs);
          taken = true;
        },
        settle: (end) => {
          if (backAtMs !== undefined && end.how === "ended" && end.outcome !== "expired")
            measured(Math.round(time.monotonicMs() - backAtMs));
          over(end);
        },
      });
      waits(cancel, takenMs ?? waitMs);
      signal?.addEventListener("abort", cancel, { once: true });
      forget = () => signal?.removeEventListener("abort", cancel);
      if (!send(make(id))) over({ how: "away" });
    });
    try {
      const end = await ended;
      if (moves === undefined) signal?.throwIfAborted();
      return end;
    } finally {
      time.clearTimeout(timer);
      forget?.();
    }
  };

  /** Whether nothing was done, so that it may be asked for again. */
  const undone = (end: DeviceCallEnd): boolean => (end.how === "ended" ? end.outcome === "expired" : end.how !== "unknown");
  const once = onlyOnce(undone);

  return {
    watch: (deviceId, send) => {
      watching.set(deviceId, send);
      return () => {
        if (watching.get(deviceId) !== send) return;
        watching.delete(deviceId);
        // What it was asked may have been done: the answer has no way back.
        for (const one of [...open.values()]) if (one.deviceId === deviceId) one.settle({ how: "unknown" });
      };
    },
    say: async ({ deviceId, workspaceId, text: words, key, signal }) =>
      await once(key, async () => {
        const before = stopsOf(deviceId);
        // Its own language where its letters tell it: an English voice cannot read a Bulgarian sentence.
        const lang = scriptLanguage(words) ?? (await localeOf(workspaceId, deviceId));
        if (stopsOf(deviceId) !== before) return { how: "unknown" };
        const text = speakable(words, lang);
        if (text.length > DEVICE_SPOKEN_MAX) return { how: "long" };
        return await ask(deviceId, (id) => ({ kind: "device.say", id, text, lang, ttlMs: DEVICE_SAY_TTL_MS }), DEVICE_SAY_WAIT_MS, signal);
      }),
    show: async ({ deviceId, text, key, signal, draw }) =>
      await once(key, async () => {
        signal?.throwIfAborted();
        const drawn = draw?.() === true;
        const end = await ask(deviceId, (id) => ({ kind: "device.show", id, text }), SHOW_WAIT_MS, signal);
        return drawn ? { how: "ended", outcome: "done" } : end;
      }),
    call: async ({ deviceId, board, tool, input, maxMs, moves, key, signal }) =>
      await once(key, async () => {
        count += 1;
        const asked = { n: count, tool, input, ttlMs: DEVICE_CALL_START_MS, ...definedOnly({ part: board ?? undefined }) };
        return await ask(
          deviceId,
          (id) => ({ kind: "device.call", id, ...asked }),
          maxMs + END_SLACK_MS,
          signal,
          DEVICE_CALL_START_MS + END_SLACK_MS,
          tool === "stop",
          moves === undefined ? undefined : { tool, ...moves },
        );
      }),
    stop: (deviceId) => {
      stops.set(deviceId, stopsOf(deviceId) + 1);
      for (const one of [...open.values()]) if (one.deviceId === deviceId) one.cancel?.();
    },
    answered: (deviceId, answer) => {
      const one = open.get(answer.id);
      if (one?.deviceId !== deviceId) return false;
      if (answer.action === "result") {
        const { action: _action, id: _id, ref: _ref, ...end } = answer;
        one.settle({ how: "ended", ...end });
      } else if (answer.action === "accept" && answer.refused !== undefined) one.settle({ how: "refused", refused: answer.refused });
      else one.begun();
      return true;
    },
  };
}
