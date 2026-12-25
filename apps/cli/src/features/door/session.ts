import { DEVICE_ANSWER_SCHEMAS, type ClientEvent, type DevicePayload, type DeviceSettingsResult } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";
import type { IpcClient } from "@tavi/runtime";
import type { z } from "zod";

/** How soon an owner that went away, or does not take the session, is tried again: then ever less often, up to the last. */
const RETRY_MS = 1_000;
const RETRY_MOST_MS = 15_000;

/** What the device says of itself as it connects (`device settings`). */
export type DeviceOffers = NonNullable<Extract<DevicePayload, { readonly action: "settings" }>["capabilities"]>;
type Answers = typeof DEVICE_ANSWER_SCHEMAS;

export interface DeviceSessionOptions {
  /** Connects to the device's endpoint, with its cookie as it is now. */
  readonly connect: () => Promise<IpcClient>;
  readonly offers: () => DeviceOffers;
  /** An event of a turn this session began, or of its watch. */
  readonly onEvent: (event: ClientEvent) => void;
  /** What the owner answered as the device said what it can do. */
  readonly onSettings: (settings: DeviceSettingsResult) => void;
  readonly log: (line: string) => void;
  readonly retryMs?: number | undefined;
}

/** One device's session with the owner, as its sidecar: it says what the device can do, watches, and comes back by itself. */
export interface DeviceSession {
  /** What the owner answers; nothing while it is away, or when it refuses. */
  readonly ask: <Action extends keyof Answers>(
    payload: Extract<DevicePayload, { readonly action: Action }>,
  ) => Promise<z.infer<Answers[Action]> | undefined>;
  /** What the device can do is another now. */
  readonly offersChanged: () => void;
  /** Something is here to be served: an owner that was away is tried at once, and no longer ever less often. */
  readonly retryNow: () => void;
  readonly close: () => void;
}

export function openDeviceSession({ connect, offers, onEvent, onSettings, log, retryMs = RETRY_MS }: DeviceSessionOptions): DeviceSession {
  let client: IpcClient | undefined;
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  let failures = 0;
  /** What was last said to be wrong: said once, however often it is tried. */
  let said = "";
  const sayOnce = (line: string): void => {
    if (line !== said) log(line);
    said = line;
  };

  const askOf = async <Action extends keyof Answers>(
    from: IpcClient,
    payload: Extract<DevicePayload, { readonly action: Action }>,
  ): Promise<z.infer<Answers[Action]>> => {
    const answer = await from.request("device", payload, prefixedId("door"));
    if (!answer.ok) throw new Error(answer.error?.message ?? "the owner refused");
    return DEVICE_ANSWER_SCHEMAS[payload.action as Action].parse(answer.result) as z.infer<Answers[Action]>;
  };
  const introduce = async (to: IpcClient): Promise<void> => {
    onSettings(await askOf(to, { action: "settings", capabilities: offers() }));
  };

  const again = (): void => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = undefined;
        void open();
      },
      Math.min(retryMs * 2 ** failures, RETRY_MOST_MS),
    );
    timer.unref();
    failures += 1;
  };
  const open = async (): Promise<void> => {
    let made: IpcClient | undefined;
    try {
      made = await connect();
      if (closed) return made.close();
      const mine = made;
      mine.onEvent((frame) => {
        if (client === mine) onEvent(frame.event);
      });
      client = mine;
      await introduce(mine);
      await askOf(mine, { action: "watch", camera: false });
      if (closed) return;
      failures = 0;
      said = "";
      // Last: it is told at once when the connection ended while the owner was being asked.
      mine.onClose(() => {
        if (client !== mine) return;
        client = undefined;
        again();
      });
    } catch (error) {
      if (client === made) client = undefined;
      made?.close();
      if (closed) return;
      sayOnce(errorMessage(error));
      again();
    }
  };
  void open();

  return {
    ask: async (payload) => {
      const from = client;
      if (from === undefined) return undefined;
      try {
        return await askOf(from, payload);
      } catch (error) {
        if (!closed && client === from) log(`${payload.action}: ${errorMessage(error)}`);
        return undefined;
      }
    },
    offersChanged: () => {
      const to = client;
      if (to === undefined) return;
      introduce(to).catch((error: unknown) => {
        if (closed || client !== to) return;
        sayOnce(errorMessage(error));
        // What the owner did not take is said again as the session begins again.
        to.close();
      });
    },
    retryNow: () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      failures = 0;
      void open();
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      const last = client;
      client = undefined;
      last?.close();
    },
  };
}
