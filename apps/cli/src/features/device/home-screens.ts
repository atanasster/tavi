import type { DeviceHome, HomeSensors } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { HomeLedger, homeOf } from "@tavi/sensors";

import { REAL_DEVICE_TIME } from "./device-time.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * What the screens of the devices served by name show of the home's sensors (`device.home`): of each, the kinds that a
 * person turned on for it, as they are now. A leak is on the glass at once; a kind that is turned off is gone from it as
 * soon as that is saved. Nothing of it is written anywhere, and nothing of it is logged.
 */

/** Sensors speak several at a time: what they say together is sent as one. */
const TOGETHER_MS = 200;
/** How often it is looked at with nothing said, for a sensor falls silent without a word. */
const EVERY_MS = 60_000;

const NOTHING: DeviceHome = { rooms: [], doors: [], alarms: [] };

export interface HomeScreensDependencies {
  readonly devices: Pick<DeviceRegistry, "get" | "onChange">;
  /** The home's sensors as they are now; loaded when the first device shows any. */
  readonly sensors: () => Promise<{ readonly ledger: Pick<HomeLedger, "now" | "onChange">; readonly homeOf: typeof homeOf }>;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
  /** Runs `act` once after `ms`, and answers how to call it off; absent, a real timer. */
  readonly after?: (ms: number, act: () => void) => () => void;
}

export interface HomeScreens {
  /** The device watches: it is sent what it shows now, and again as that changes. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, send: (home: DeviceHome) => void): () => void;
  /** The home's rooms and sensors as a person named them, in the workspace whose home systems are read: no other is shown them. */
  named(workspaceId: string, home: HomeSensors | undefined): void;
}

interface Watching {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly send: (home: DeviceHome) => void;
  /** What was sent last; nothing yet as it opens, so that a screen that kept an old home is told in any case. */
  sent: string | undefined;
  /** The watch's own answer went out, which comes before what else it brings. */
  open: boolean;
}

const realAfter = (ms: number, act: () => void): (() => void) => {
  const timer = REAL_DEVICE_TIME.setTimeout(act, ms);
  timer.unref?.();
  return () => REAL_DEVICE_TIME.clearTimeout(timer);
};

export function createHomeScreens({ devices, sensors, warn, after = realAfter }: HomeScreensDependencies): HomeScreens {
  const watching = new Map<string, Watching>();
  let named: { readonly workspaceId: string; readonly home: HomeSensors } | undefined;
  let loaded: Awaited<ReturnType<HomeScreensDependencies["sensors"]>> | undefined;
  let callOffSoon: (() => void) | undefined;
  let callOffNext = (): void => {};

  const showsAny = ({ deviceId, workspaceId }: Watching): boolean =>
    named?.workspaceId === workspaceId && (devices.get(deviceId)?.shows.length ?? 0) > 0;
  const tell = (): void => {
    callOffSoon?.();
    callOffSoon = undefined;
    callOffNext();
    let any = false;
    for (const watch of watching.values()) {
      if (!watch.open) continue;
      const shows = showsAny(watch);
      any ||= shows;
      // Not known until the sensors are read: `begin` comes back here once they are.
      if (shows && loaded === undefined) continue;
      const home =
        shows && loaded !== undefined && named !== undefined
          ? loaded.homeOf(named.home, loaded.ledger, devices.get(watch.deviceId)?.shows ?? [])
          : NOTHING;
      const told = JSON.stringify(home);
      if (told === watch.sent) continue;
      watch.sent = told;
      watch.send(home);
    }
    callOffNext = any ? after(EVERY_MS, tell) : () => {};
  };
  const soon = (): void => {
    callOffSoon ??= after(TOGETHER_MS, tell);
  };
  let loading = false;
  const load = async (): Promise<void> => {
    if (loading) return;
    loading = true;
    try {
      loaded = await sensors();
      loaded.ledger.onChange(soon);
      tell();
    } catch (error) {
      warn("the home's sensors could not be read for a screen", { reason: errorMessage(error) });
    } finally {
      loading = false;
    }
  };
  /** Tells every device what it shows now, and reads the sensors first where one of them shows any. */
  const begin = (): void => {
    if (loaded === undefined && [...watching.values()].some(showsAny)) void load();
    tell();
  };
  devices.onChange(({ device }) => {
    if (watching.has(device.id)) begin();
  });

  return {
    watch(deviceId, workspaceId, send) {
      const mine: Watching = { deviceId, workspaceId, send, sent: undefined, open: false };
      watching.set(deviceId, mine);
      const first = setImmediate(() => {
        mine.open = true;
        begin();
      });
      return () => {
        clearImmediate(first);
        if (watching.get(deviceId) !== mine) return;
        watching.delete(deviceId);
        if (watching.size === 0) callOffNext();
      };
    },
    named(workspaceId, home) {
      named = home === undefined ? undefined : { workspaceId, home };
      begin();
    },
  };
}
