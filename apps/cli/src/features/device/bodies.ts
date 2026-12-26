import { type MotionGoal, TaviError } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { STOPPED_LATE, type DeviceCallEnd } from "./calls.js";
import { REAL_DEVICE_TIME, type DeviceTime, type DeviceTimer } from "./device-time.js";
import { createMotionLink, type MotionLink, type MotionTelemetry } from "./motion.js";
import { MOTION_GOAL_TIMEOUT_MS } from "./motion-tools.js";

/**
 * The motors of the devices served by name: a line to each controller that a board carries, opened when something is to
 * move and let go once nothing has for a while. A controller stops by itself when its line falls silent, so none that is
 * not used has to be kept.
 */

/** A controller of a device's: the socket that the door serves it on. */
interface DeviceController {
  readonly deviceId: string;
  readonly path: string;
}

export interface DeviceBodies {
  /** Points the head there, to its end. */
  readonly lookAt: (
    at: DeviceController & {
      /** It stands still so soon once it is told to, by what it says of itself. */
      readonly stopMs?: number | undefined;
    },
    goal: Pick<Extract<MotionGoal, { readonly goal: "look_at" }>, "panDeg" | "tiltDeg">,
    signal?: AbortSignal,
  ) => Promise<DeviceCallEnd>;
  /** Stops every motor of the device that has a line now, the owner's own to one of `paths` too: one that has none has stopped by itself. */
  readonly stop: (deviceId: string, paths: readonly string[]) => void;
  readonly close: () => void;
}

/** How long a line is kept after the last movement. */
const IDLE_MS = 30_000;

interface Held {
  readonly deviceId: string;
  readonly link: MotionLink;
  /** It is the owner's own line, which is not ours to let go. */
  readonly shared: boolean;
  using: number;
  /** When it was last told to stop, by our clock. */
  toldMs?: number;
  idle?: DeviceTimer | undefined;
}

export function deviceBodies({
  sharedLink,
  onPickup,
  log,
  time = REAL_DEVICE_TIME,
  idleMs = IDLE_MS,
}: {
  /** The owner's own line, where that is to this controller: a controller is one end's at a time. */
  readonly sharedLink: (path: string) => MotionLink | undefined;
  /** The device was lifted. */
  readonly onPickup: (deviceId: string) => void;
  readonly log: (message: string, fields: Record<string, unknown>) => void;
  readonly time?: DeviceTime;
  readonly idleMs?: number;
}): DeviceBodies {
  const held = new Map<string, Held>();
  let closed = false;

  const letGo = (path: string, one: Held): void => {
    time.clearTimeout(one.idle);
    if (held.get(path) === one) held.delete(path);
    if (!one.shared) one.link.close();
  };
  const heldOf = ({ deviceId, path }: DeviceController): Held => {
    const own = sharedLink(path);
    const there = held.get(path);
    if (there !== undefined && (own === undefined ? !there.shared : there.link === own)) return there;
    if (there !== undefined) letGo(path, there);
    const link =
      own ??
      createMotionLink(path, {
        time,
        // It is told to do what it is told, and to hold still when it is lifted.
        reflexesOf: async () => ({ faceVoice: false, stopOnPickup: true, expressive: false }),
        onTelemetry: ({ event }: MotionTelemetry) => {
          if (event === "pickup") onPickup(deviceId);
        },
        onDiagnostic: (message, fields) => log(message, { device: deviceId, ...fields }),
      });
    const made: Held = { deviceId, link, shared: own !== undefined, using: 0 };
    held.set(path, made);
    return made;
  };

  return {
    lookAt: async (at, { panDeg, tiltDeg }, signal) => {
      if (closed) return { how: "away" };
      const one = heldOf(at);
      time.clearTimeout(one.idle);
      one.using += 1;
      delete one.toldMs;
      const told = (): void => void (one.toldMs ??= time.monotonicMs());
      signal?.addEventListener("abort", told, { once: true });
      let [sent, answered] = [false, true];
      /** Whoever told it to stop: how long that took, where it says how long it takes. */
      const measured = (said: boolean): void => {
        const { stopMs } = at;
        if (!sent || stopMs === undefined || one.toldMs === undefined) return;
        const tookMs = Math.round(time.monotonicMs() - one.toldMs);
        if (!said || tookMs > stopMs)
          log(STOPPED_LATE, { device: at.deviceId, tool: "look_at", withinMs: stopMs, ...(said ? { tookMs } : {}) });
      };
      try {
        // Opened first: a line that does not open is a device that is not there, and nothing was sent.
        try {
          await one.link.open();
        } catch (error) {
          if (!one.shared) letGo(at.path, one);
          log("a device's motion controller could not be reached", { device: at.deviceId, reason: errorMessage(error) });
          return { how: "away" };
        }
        // Whoever moves it on the owner's own line was there first.
        if (one.shared && one.link.movedWithin(0)) return { how: "refused", refused: "busy" };
        const outcome = await one.link.goal(
          { goal: "look_at", panDeg, tiltDeg },
          {
            timeoutMs: MOTION_GOAL_TIMEOUT_MS,
            ...(signal === undefined ? {} : { signal }),
            told: (what) => {
              if (what === "sent") sent = true;
              else answered = false;
            },
          },
        );
        measured(answered);
        return outcome === "done"
          ? { how: "ended", outcome, verified: "measured" }
          : { how: "ended", outcome, ...(outcome === "blocked" ? { reason: "obstacle" as const } : {}) };
      } catch (error) {
        if (!(error instanceof TaviError)) throw error;
        const notMoved = error.details?.["notMoved"];
        if (notMoved === "refused" || notMoved === "busy") return { how: "refused", refused: notMoved };
        measured(false);
        // It was sent, and how it ended was not said; the controller was told to stop, or stopped by itself.
        log("a device's movement did not end as it should", { device: at.deviceId, reason: error.message });
        return { how: "unknown" };
      } finally {
        signal?.removeEventListener("abort", told);
        one.using -= 1;
        if (one.using === 0 && !one.shared && held.get(at.path) === one) {
          one.idle = time.setTimeout(() => {
            if (one.using === 0) letGo(at.path, one);
          }, idleMs);
          one.idle.unref?.();
        }
      }
    },
    stop: (deviceId, paths) => {
      const its = [...held.values()].filter((one) => one.deviceId === deviceId);
      for (const one of its) one.toldMs ??= time.monotonicMs();
      const lines = its.map(({ link }) => link);
      for (const link of new Set([...lines, ...paths.flatMap((path) => sharedLink(path) ?? [])])) link.stop();
    },
    close: () => {
      closed = true;
      for (const [path, one] of [...held]) letGo(path, one);
    },
  };
}
