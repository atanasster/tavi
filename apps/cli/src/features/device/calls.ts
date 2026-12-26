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

/** The longest the words of one call take to be said, by a slow voice. */
const SAYING_MS = 150_000;
export const DEVICE_SAY_WAIT_MS = DEVICE_SAY_TTL_MS + SAYING_MS;
const SHOW_WAIT_MS = 10_000;
/** How long a call of a tool of the device's own stays worth beginning. */
export const DEVICE_CALL_START_MS = 5_000;
/** What an answer may take to come, once it is due: that it was taken, or its end. */
const END_SLACK_MS = 2_000;
/** How many calls' ends are kept, for one that is run again. */
const KEPT_MAX = 256;

interface Open {
  readonly deviceId: string;
  readonly settle: (end: DeviceCallEnd) => void;
  /** Undefined for what no stop takes back: a stop. */
  readonly cancel: (() => void) | undefined;
  /** The device has begun it. */
  readonly begun: () => void;
}

export function createDeviceCalls({
  newId,
  localeOf,
  time = REAL_DEVICE_TIME,
}: {
  /** A new id for a call, unique while the owner runs. */
  readonly newId: () => string;
  /** The language the device speaks by itself. */
  readonly localeOf: (workspaceId: string, deviceId: string) => Promise<Locale>;
  readonly time?: DeviceTime;
}): DeviceCalls {
  const watching = new Map<string, (ask: DeviceAsk) => boolean>();
  const open = new Map<string, Open>();
  /** By their keys, the calls that were sent, and what became of them. */
  const sent = new Map<string, Promise<DeviceCallEnd>>();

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
  ): Promise<DeviceCallEnd> => {
    signal?.throwIfAborted();
    const send = watching.get(deviceId);
    if (send === undefined) return { how: "away" };
    const id = newId();
    let timer: DeviceTimer | undefined;
    const cancel = (): void => {
      // Whichever connection there is now: a device that knows nothing of it passes it over.
      watching.get(deviceId)?.({ kind: "device.cancel", id });
      open.get(id)?.settle({ how: "unknown" });
    };
    const ended = new Promise<DeviceCallEnd>((settle) => {
      const wait = (ms: number): void => {
        time.clearTimeout(timer);
        timer = time.setTimeout(cancel, ms);
        timer.unref?.();
      };
      let taken = takenMs === undefined;
      const begun = (): void => {
        if (!taken) wait(waitMs);
        taken = true;
      };
      open.set(id, { deviceId, settle, cancel: isStop ? undefined : cancel, begun });
      wait(takenMs ?? waitMs);
      signal?.addEventListener("abort", cancel, { once: true });
      if (!send(make(id))) settle({ how: "away" });
    });
    try {
      const end = await ended;
      signal?.throwIfAborted();
      return end;
    } finally {
      open.delete(id);
      time.clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  };

  /** Whether nothing was done, so that it may be asked for again. */
  const undone = (end: DeviceCallEnd): boolean => (end.how === "ended" ? end.outcome === "expired" : end.how !== "unknown");
  const once = async (key: string, run: () => Promise<DeviceCallEnd>): Promise<DeviceCallEnd> => {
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
    call: async ({ deviceId, board, tool, input, maxMs, key, signal }) =>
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
