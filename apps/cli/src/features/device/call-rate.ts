import { TaviError } from "@tavi/contracts";

import { allowance } from "../door/allowance.js";
import { REAL_DEVICE_TIME } from "./device-time.js";

/** What the chats of a home may have one device do together with nobody asked, and how soon there is room for one more. */
export const DEVICE_CALLS_BURST = 20;
export const DEVICE_CALL_EVERY_MS = 6_000;

/**
 * Counts one more call of a device, and refuses it where there were too many: chats that go round in a circle wear
 * nothing out. `key` is the call's own: one run again was counted, and what came of it is what it is told. What a person
 * was `asked` about and let is counted too, and never refused for that.
 */
export type CallRate = (call: { readonly deviceId: string; readonly key: string; readonly asked: boolean }) => void;

/** For each device by itself. */
export function createCallRate(nowMs: () => number = REAL_DEVICE_TIME.monotonicMs): CallRate {
  const devices = new Map<string, { readonly may: () => boolean; readonly counted: Set<string> }>();
  return ({ deviceId, key, asked }) => {
    const device = devices.get(deviceId) ?? { may: allowance(DEVICE_CALLS_BURST, DEVICE_CALL_EVERY_MS, nowMs), counted: new Set<string>() };
    devices.set(deviceId, device);
    const { may, counted } = device;
    if (counted.has(key)) return;
    if (!may() && !asked)
      throw new TaviError(
        "UNAVAILABLE",
        "this device was called too often in the last minutes: tell the person, and do not call it again now",
        {
          details: { refused: true },
        },
      );
    counted.add(key);
    for (const oldest of counted) {
      if (counted.size <= 4 * DEVICE_CALLS_BURST) break;
      counted.delete(oldest);
    }
  };
}
