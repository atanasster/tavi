import { HOME_ALARM_KINDS, homeQuantityOf, type HomeSensorFact, type SensorEmission, type SensorHandlers } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";

import type { ThingSensors } from "./owner.js";

/**
 * What the home's things sense, as any sensor's of the home: how each is goes to the pages, and what changed of one that a
 * person has in the home may start something, as a door that opens does. With the home's sensors turned off none of it is taken,
 * and what was said last is told once they are on.
 */

export const THING_SENSOR_KINDS = [
  ...["presence.entered", "presence.left", "contact.opened", "contact.closed", "env.reading", "button.pressed", "audio.event"],
  ...HOME_ALARM_KINDS.map((kind) => `safety.${kind}`),
] as const;

/** What a fact starts, where it is one that does: an alarm that is over starts nothing, nor does a battery. */
function startedBy(fact: HomeSensorFact): Pick<SensorEmission, "kind" | "data"> | undefined {
  if ("there" in fact) return { kind: fact.there ? "presence.entered" : "presence.left" };
  if ("open" in fact) return { kind: fact.open ? "contact.opened" : "contact.closed" };
  if ("on" in fact) return fact.on ? { kind: `safety.${fact.is}` } : undefined;
  return fact.is === "battery" ? undefined : { kind: "env.reading", data: { quantity: homeQuantityOf(fact.is), value: fact.value } };
}

export interface ThingSensing {
  /** Where it goes; asked for only once a thing says something. */
  readonly handlers: () => Promise<SensorHandlers>;
  readonly monotonicMs: () => number;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
}
export interface SensedThings extends ThingSensors {
  /** Whether the home's sensors are read, and the things that a person has in the home. */
  renew(isOn: boolean, placed: ReadonlySet<string>): void;
}

interface Last {
  readonly fact: HomeSensorFact;
  /** When it was so, where that is known. */
  readonly atMs: number | undefined;
  /** Since when it has been so, where that is said. */
  readonly beganMs: number | undefined;
  /** It has started what it starts. */
  isStarted: boolean;
}

interface Sensor {
  readonly facts: Map<HomeSensorFact["is"], Last>;
  /** Why it is not heard now. */
  quiet?: "silent" | "down";
}

const thingOf = (sensor: string): string => sensor.slice(0, sensor.lastIndexOf("/"));

export function createSensedThings({ handlers, monotonicMs, warn }: ThingSensing): SensedThings {
  /** What each sensor said last, by what it is of. */
  const last = new Map<string, Sensor>();
  let isRead = false;
  let placed: ReadonlySet<string> = new Set();
  const isPlaced = (sensor: string): boolean => placed.has(thingOf(sensor));
  let events = 0;
  /** One after another, in the order in which they were said. */
  let telling: Promise<unknown> = Promise.resolve();
  const tells = (go: (to: SensorHandlers) => void): void => {
    // One that could not be told keeps no other from it.
    telling = telling
      .then(async () => {
        if (isRead) go(await handlers());
      })
      .catch((error: unknown) => warn("what a thing senses could not be told", { error: errorMessage(error) }));
  };
  const emits = (sensor: string, what: Pick<SensorEmission, "kind" | "data">): void => {
    events += 1;
    const eventId = `thing-${String(events)}`;
    tells((to) => to.emit({ eventId, sensor, ...what }));
  };
  const tellsOne = (sensor: string, one: Last): void => {
    const { fact, atMs, beganMs } = one;
    const agoOf = (at: number | undefined): number | undefined => (at === undefined ? undefined : Math.max(0, monotonicMs() - at));
    tells((to) => to.heard({ sensor, fact, ...definedOnly({ ageMs: agoOf(atMs), sinceMs: agoOf(beganMs) }) }));
    if (one.isStarted || !isPlaced(sensor)) return;
    one.isStarted = true;
    const what = startedBy(fact);
    if (what !== undefined) emits(sensor, what);
  };
  /** Once it is heard again it says anew how it is, but for an alarm: that lasts until its sensor says that it is over. */
  const forget = (sensors: readonly string[]): void => {
    for (const sensor of sensors) for (const one of last.get(sensor)?.facts.values() ?? []) if (!("on" in one.fact)) one.isStarted = false;
  };
  const areQuiet = (sensors: readonly string[], quiet: "silent" | "down"): void => {
    forget(sensors);
    for (const sensor of sensors) {
      const its = last.get(sensor);
      if (its !== undefined) its.quiet = quiet;
    }
    tells((to) => to[quiet](sensors));
  };
  return {
    heard: (sensor, fact, ageMs, sinceMs) => {
      const its: Sensor = last.get(sensor) ?? { facts: new Map() };
      last.set(sensor, its);
      delete its.quiet;
      const before = its.facts.get(fact.is);
      const isSame = JSON.stringify(before?.fact) === JSON.stringify(fact);
      const now: Last = {
        fact,
        atMs: ageMs === undefined ? undefined : monotonicMs() - ageMs,
        beganMs: sinceMs === undefined ? undefined : monotonicMs() - sinceMs,
        isStarted: isSame && before?.isStarted === true,
      };
      its.facts.set(fact.is, now);
      if (isRead) tellsOne(sensor, now);
    },
    pressed: (sensor, isDoorbell) => {
      if (!isRead || !isPlaced(sensor)) return;
      emits(sensor, isDoorbell ? { kind: "audio.event", data: { label: "doorbell" } } : { kind: "button.pressed" });
    },
    silent: (sensors) => areQuiet(sensors, "silent"),
    down: (sensors) => areQuiet(sensors, "down"),
    back: (sensors) => {
      for (const sensor of sensors) delete last.get(sensor)?.quiet;
      tells((to) => to.back(sensors));
    },
    gone: (sensors) => {
      for (const sensor of sensors) last.delete(sensor);
      tells((to) => to.silent(sensors));
    },
    renew: (isOn, things) => {
      const isNewlyOn = isOn && !isRead;
      const were = placed;
      isRead = isOn;
      placed = things;
      if (!isOn) return;
      if (isNewlyOn) forget([...last.keys()]);
      for (const [sensor, { facts, quiet }] of last) {
        if (!isNewlyOn && (!isPlaced(sensor) || were.has(thingOf(sensor)))) continue;
        for (const one of facts.values()) tellsOne(sensor, one);
        // What it said last is no sign that it is there now.
        if (quiet !== undefined) tells((to) => to[quiet]([sensor]));
      }
    },
  };
}
