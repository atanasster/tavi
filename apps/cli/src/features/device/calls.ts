import {
  DEVICE_SAY_TTL_MS,
  DEVICE_SPOKEN_MAX,
  type CallOutcome,
  type CallReason,
  type CallRefusal,
  type DeviceClientEvent,
  type DevicePayload,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { scriptLanguage, speakable } from "@tavi/plugin-device/speech";

import { REAL_DEVICE_TIME, type DeviceTime, type DeviceTimer } from "./device-time.js";

/**
 * What the chats have a named device do: say something, or show it (`device.say`, `device.show`). The owner sends it to
 * the device that watches, and waits for the one answer that says how it ended. Nothing is kept for a device that is
 * away, and nothing is sent twice, though the step that called for it is run again: words that come an hour late are
 * worse than none.
 */

type AskedKind = "device.say" | "device.show" | "device.cancel";
type Asked = Extract<DeviceClientEvent, { readonly kind: AskedKind }>;
/** One of those events, without the envelope its connection gives it. */
export type DeviceAsk = Asked extends infer One
  ? One extends Asked
    ? Omit<One, "protocolVersion" | "epoch" | "sequence" | "runId" | "attemptId" | "at">
    : never
  : never;

/** What became of it: `away` and `long`, nothing was sent; `unknown`, it was, and whether it was done nobody can say. */
export type DeviceCallEnd =
  | { readonly how: "away" }
  | { readonly how: "long" }
  | { readonly how: "unknown" }
  | { readonly how: "refused"; readonly refused: CallRefusal }
  | { readonly how: "ended"; readonly outcome: CallOutcome; readonly reason?: CallReason };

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
  /** Shows it on the device's screens. */
  show(call: DeviceCall): Promise<DeviceCallEnd>;
  /** What the device answered; false when nothing of that id is open for it. */
  answered(deviceId: string, answer: Extract<DevicePayload, { readonly action: "accept" | "result" }>): boolean;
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
/** How many calls' ends are kept, for one that is run again. */
const KEPT_MAX = 256;

interface Open {
  readonly deviceId: string;
  readonly settle: (end: DeviceCallEnd) => void;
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

  const ask = async (deviceId: string, make: (id: string) => DeviceAsk, waitMs: number, signal?: AbortSignal): Promise<DeviceCallEnd> => {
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
      open.set(id, { deviceId, settle });
      timer = time.setTimeout(cancel, waitMs);
      timer.unref?.();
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
        // Its own language where its letters tell it: an English voice cannot read a Bulgarian sentence.
        const lang = scriptLanguage(words) ?? (await localeOf(workspaceId, deviceId));
        const text = speakable(words, lang);
        if (text.length > DEVICE_SPOKEN_MAX) return { how: "long" };
        return await ask(deviceId, (id) => ({ kind: "device.say", id, text, lang, ttlMs: DEVICE_SAY_TTL_MS }), DEVICE_SAY_WAIT_MS, signal);
      }),
    show: async ({ deviceId, text, key, signal }) =>
      await once(key, async () => await ask(deviceId, (id) => ({ kind: "device.show", id, text }), SHOW_WAIT_MS, signal)),
    answered: (deviceId, answer) => {
      const one = open.get(answer.id);
      if (one?.deviceId !== deviceId) return false;
      if (answer.action === "result")
        one.settle({ how: "ended", outcome: answer.outcome, ...(answer.reason === undefined ? {} : { reason: answer.reason }) });
      else if (answer.refused !== undefined) one.settle({ how: "refused", refused: answer.refused });
      return true;
    },
  };
}
