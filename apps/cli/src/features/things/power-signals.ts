import { createHash } from "node:crypto";

import {
  HEARTBEAT_LIMITS,
  metersOf,
  TaviError,
  utf8Bytes,
  type HeartbeatSignal,
  type HeartbeatSignalBatch,
  type HeartbeatSignalSource,
  type Home,
  type HomeSensors,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { HomeSensorNow, PowerSignal, WatchedMeter } from "@tavi/sensors";

import { THINGS_SET_TOOL_ID } from "./ids.js";
import { namesOf } from "./meant.js";
import type { HomeThings } from "./owner.js";
import type { HomePower } from "./power.js";
import { powerDays, stretchesTogether } from "./power-sums.js";

/**
 * What is not as usual in what the home draws, for the heartbeat of an admin: fixed rules find it (`powerNoticed`), and a model
 * only puts it into words. It is told a thing's own name in the household, never one that its maker gave it.
 */

export const POWER_SIGNALS_SOURCE = "power";

/** What whoever asks may be told of. */
export interface PowerWatch {
  readonly home: Home;
  readonly things: Pick<HomeThings, "state">;
  readonly drew: HomePower["drew"];
  /** Whether a sensor says that somebody is in; undefined where nobody could know. */
  readonly isSomebodyIn: boolean | undefined;
}

/** Whether one of `sensors` says that somebody is in; undefined where none is heard of that could. */
export function somebodyIn(
  sensors: HomeSensors["sensors"],
  now: (sensor: string) => Pick<HomeSensorNow, "fact" | "lost"> | undefined,
): boolean | undefined {
  const heard = sensors.flatMap(({ sensor, is }) => {
    const its = is === "presence" ? now(sensor) : undefined;
    return its === undefined || its.lost || its.fact.is !== "presence" ? [] : [its.fact.there];
  });
  return heard.length === 0 ? undefined : heard.includes(true);
}

/** The signal as the heartbeat takes it, with the call that turns the thing off where a person could have it off. */
function told({ data, key, hash, title }: PowerSignal, now: string): HeartbeatSignal {
  const { canBeTurnedOff, ...its } = data;
  const { thing, room } = its;
  const off = { toolId: THINGS_SET_TOOL_ID, input: { ...definedOnly({ room }), thing, trait: "onOff", value: false } };
  return {
    ...{ key, hash, title, at: now, source: "Power" },
    data: { ...its, ...(canBeTurnedOff === true ? { proposedAction: { ...off, summary: `Turn off: ${String(thing)}` } } : {}) },
  };
}

/** As many of `signals` as a source may say at once. */
function fitting(signals: readonly HeartbeatSignal[]): readonly HeartbeatSignal[] {
  let bytes = "[]".length;
  const end = signals.findIndex((one, at) => {
    bytes += utf8Bytes(JSON.stringify(one)) + 1;
    return at >= HEARTBEAT_LIMITS.signalsPerSource || bytes > HEARTBEAT_LIMITS.sourceBytes;
  });
  return end === -1 ? signals : signals.slice(0, end);
}

/** `look`: undefined for one who is not told what the home draws. */
export function powerSignalsSource(
  look: (whose: { readonly workspaceId: string; readonly principalId: string }) => Promise<PowerWatch | undefined>,
): HeartbeatSignalSource {
  return {
    id: POWER_SIGNALS_SOURCE,
    offer: "Something in your home left on, a freezer that stopped, or far more electricity used than usual",
    async collect({ workspaceId, principalId, now, timezone, signal }): Promise<readonly HeartbeatSignal[] | HeartbeatSignalBatch> {
      const watch = await look({ workspaceId, principalId });
      const remembered = (watch?.home.things ?? []).flatMap((thing) => {
        const meters = thing.remember === undefined ? [] : metersOf(thing).filter(({ is }) => is === "power");
        return meters.length === 0 ? [] : [{ thing, meters }];
      });
      if (watch === undefined || remembered.length === 0) return [];
      const period = powerDays(Date.parse(now), timezone);
      const names = namesOf(watch.home);
      const meters: WatchedMeter[] = [];
      // One after another: four weeks of each are read, and the owner has others to answer meanwhile.
      for (const { thing, meters: its } of remembered) {
        signal.throwIfAborted();
        const drew = await watch.drew(workspaceId, its, period.starts[0] ?? period.now);
        if (drew === undefined) throw new TaviError("UNAVAILABLE", "what the home drew could not be read");
        meters.push({
          // An id may be made of the name that its maker gave it, which no model is told: a signal's key has a digest of it.
          thing: { ...thing, id: createHash("sha256").update(thing.id).digest("hex").slice(0, 16) },
          ...{ name: names.get(thing.id) ?? thing.kind, isThere: watch.things.state(thing.id) === "there" },
          drew: stretchesTogether(drew),
        });
      }
      signal.throwIfAborted();
      const { powerNoticed } = await import("@tavi/sensors");
      const { signals, unjudged } = powerNoticed({ period, zone: timezone, meters, isSomebodyIn: watch.isSomebodyIn });
      const all = signals.map((one) => told(one, now));
      const fit = fitting(all);
      return { signals: fit, incomplete: fit.length < all.length ? true : unjudged };
    },
  };
}
