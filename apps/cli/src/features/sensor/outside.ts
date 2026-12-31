import { EXTERNAL_SAFETY_PER_HOUR, isSafetyKind, type SensorHandlers } from "@tavi/contracts";
import { injectionPatternSignals } from "@tavi/runtime";
import type { SensorHub } from "@tavi/sensors";

import { sensorHubOf } from "../device/sensors.js";
import { hourly } from "./hourly.js";

/**
 * What the home's own things sense, as an outside system's (`trust: "external"`): what may start something goes through the
 * owner's ingress into its world state, all else to the pages. A string in it that reads like an instruction is dropped before
 * it can reach a prompt, and an alarm past `EXTERNAL_SAFETY_PER_HOUR` in an hour is dropped too, so nobody's system can sound
 * one on a loop. `onNoted` is told of each observation kept, so the heartbeat can look again at who is free, and at once for an
 * alarm.
 */
export interface OutsideOptions {
  readonly now: () => Date;
  readonly monotonicMs: () => number;
  /** They say these and no others. */
  readonly kinds: readonly string[];
  /** Something was kept; `isAlarm` of an alarm that begins, not of one that is said again. */
  readonly onNoted: (isAlarm: boolean) => void;
}

export function outsideHandlers(hub: SensorHub, options: OutsideOptions): SensorHandlers {
  const letsAlarm = hourly(EXTERNAL_SAFETY_PER_HOUR);
  /** The alarms that were let through and are not over. */
  const sounding = new Set<string>();
  return {
    emit: (emission) => {
      const strings = Object.values(emission.data ?? {}).filter((value): value is string => typeof value === "string");
      if (strings.some((text) => injectionPatternSignals(text).length > 0)) return;
      const accepted = hub.ingress.accept(
        {
          eventId: emission.eventId,
          source: emission.sensor,
          kind: emission.kind,
          trust: "external",
          ...(emission.data === undefined ? {} : { data: emission.data }),
        },
        options.now().toISOString(),
      );
      if (!accepted.ok) return;
      if (!options.kinds.includes(emission.kind)) {
        hub.ingress.count(emission.sensor, "notWanted");
        return;
      }
      const alarm = `${emission.kind} ${emission.sensor}`;
      const begins = isSafetyKind(emission.kind) && !sounding.has(alarm);
      if (begins) {
        if (!letsAlarm(options.monotonicMs())) {
          hub.ingress.count(emission.sensor, "rateLimited");
          return;
        }
        sounding.add(alarm);
      }
      hub.world.observe(accepted.observation);
      options.onNoted(begins);
    },
    down: (sensors) => {
      hub.world.down(sensors);
      hub.home.down(sensors);
    },
    heard: (sign) => {
      const { fact } = sign;
      if (fact !== undefined && "on" in fact && !fact.on) sounding.delete(`safety.${fact.is} ${sign.sensor}`);
      if (sign.ageMs !== undefined) hub.world.back([sign.sensor]);
      hub.home.heard(sign);
    },
    silent: (sensors) => {
      // An alarm lasts until its own sensor says that it is over: one that is not heard any more may stand in the water.
      const sounds = (sensor: string): boolean => [...sounding].some((alarm) => alarm.endsWith(` ${sensor}`));
      hub.world.down(sensors.filter((sensor) => !sounds(sensor)));
      hub.home.silent(sensors);
    },
    back: (sensors) => {
      hub.world.back(sensors);
      hub.home.back(sensors);
    },
  };
}
export const thingHandlers = async (runtime: object, options: OutsideOptions): Promise<SensorHandlers> =>
  outsideHandlers(await sensorHubOf(runtime), options);
