import {
  EXTERNAL_SAFETY_PER_HOUR,
  homeSensorsOf,
  isSafetyKind,
  keyedError,
  type HomeSensors,
  type SensorSourceAdapter,
  type SensorSources,
} from "@tavi/contracts";
import type { SensorSource, SensorSourceEmission, SensorSourceStatus } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { injectionPatternSignals } from "@tavi/runtime";

import { optionalImport } from "../../shared/optional-import.js";
import { sensorHubOf } from "../device/sensors.js";
import { hourly } from "./hourly.js";
import { SENSORS_PLUGIN_ID } from "./ids.js";

export { SENSORS_PLUGIN_ID } from "./ids.js";

/**
 * The owner's sensor sources from home systems (`sensor.sources`, `@tavi/plugin-sensors`), one set per runtime: made
 * the first time one is configured, so an owner with none never loads either package. What a source sends goes
 * through the owner's ingress into its world state as an outside system's (`trust: "external"`): a string in it that
 * reads like an instruction is dropped before it can reach a prompt, and an alarm past `EXTERNAL_SAFETY_PER_HOUR` in
 * an hour is dropped too, so a home system cannot sound one on a loop. `onNoted` is told of each observation kept,
 * so the heartbeat can look again at who is free, and at once for an alarm.
 *
 * A sensor that a person only named, to see it on a device's screen (`sensor.home`), is read too. How it is goes to the
 * hub's `home` and nowhere else: it starts nothing, and no prompt is told of it.
 */

export interface SensorSourceReport extends SensorSourceStatus {
  readonly adapter: SensorSourceAdapter;
  /** When something last came that was taken, as an ISO time. Never of a sensor that is only shown: it would say when a door opened. */
  readonly lastEventAt?: string;
  /** Alarms dropped past the hourly cap. */
  readonly capped: number;
  /** Observations dropped for a string that read like an instruction. */
  readonly refusedText: number;
}

export interface SensorSourceOptions {
  readonly now: () => Date;
  readonly monotonicMs: () => number;
  readonly readSecret: (reference: string) => Promise<string | null>;
  /** Something was kept; `isAlarm` of an alarm that begins, not of one that a source says again as it is started again. */
  readonly onNoted: (isAlarm: boolean) => void;
  /** The sensors a person named, by room (`sensor.home`). */
  readonly home?: HomeSensors | undefined;
  /** Makes a source for an adapter's settings; `@tavi/plugin-sensors`' own by default. */
  readonly make?: (adapter: SensorSourceAdapter, sources: SensorSources) => Promise<SensorSource | undefined>;
}

interface Running {
  readonly adapter: SensorSourceAdapter;
  readonly source: SensorSource;
  readonly controller: AbortController;
  readonly config: string;
  /** The alarms it said since it was started. */
  readonly saidAlarms: Set<string>;
  lastEventAt?: string;
  capped: number;
  refusedText: number;
}

interface SourceSet {
  readonly running: Map<SensorSourceAdapter, Running>;
  /** Whether one more outside alarm is let through: shared by every source. */
  readonly letsAlarm: (nowMs: number) => boolean;
  /** The alarms that were let through and are not over. */
  readonly sounding: Set<string>;
}

const setsOf = new WeakMap<object, SourceSet>();

/** What each adapter's sensors begin with (the source's own `id`). */
const SOURCE_OF = { "home-assistant": "ha", mqtt: "mqtt", matter: "matter" } as const satisfies Record<SensorSourceAdapter, string>;
/** `sources`, each with the sensors that the home names of it as well. */
function withHome(sources: SensorSources, home: HomeSensors | undefined): SensorSources {
  if (home === undefined) return sources;
  return Object.fromEntries(
    (Object.keys(sources) as SensorSourceAdapter[]).flatMap((adapter) => {
      const config = sources[adapter];
      if (config === undefined) return [];
      return [[adapter, { ...config, entities: [...new Set([...config.entities, ...homeSensorsOf(home, SOURCE_OF[adapter])])] }]];
    }),
  );
}

type SensorsPlugin = typeof import("@tavi/plugin-sensors");

/**
 * `@tavi/plugin-sensors`, or the not-installed refusal naming how to add it: the package is the `home-sensors`
 * pack's, which a smaller install leaves out.
 */
async function sensorsPlugin(): Promise<SensorsPlugin> {
  const plugin = await optionalImport<SensorsPlugin>("@tavi/plugin-sensors", "@tavi/plugin-sensors", () => import("@tavi/plugin-sensors"));
  if (plugin === undefined) throw keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: SENSORS_PLUGIN_ID });
  return plugin;
}

async function defaultMake(
  adapter: SensorSourceAdapter,
  sources: SensorSources,
  options: SensorSourceOptions,
): Promise<SensorSource | undefined> {
  const { createHomeAssistantSource, createMatterSource, createMqttSource } = await sensorsPlugin();
  if (adapter === "matter") {
    const config = sources.matter;
    return config === undefined ? undefined : createMatterSource({ url: config.url, endpoints: config.entities, now: options.now });
  }
  if (adapter === "mqtt") {
    const config = sources.mqtt;
    if (config === undefined) return undefined;
    const { passwordRef } = config;
    return createMqttSource({
      url: config.url,
      entities: config.entities,
      ...(config.username === undefined ? {} : { username: config.username }),
      ...(passwordRef === undefined ? {} : { password: async () => (await options.readSecret(passwordRef)) ?? undefined }),
      ...(config.discoveryPrefix === undefined ? {} : { discoveryPrefix: config.discoveryPrefix }),
      now: options.now,
    });
  }
  const config = sources["home-assistant"];
  if (config === undefined) return undefined;
  return createHomeAssistantSource({
    url: config.url,
    entities: config.entities,
    token: async () => (await options.readSecret(config.tokenRef)) ?? undefined,
    now: options.now,
  });
}

/** Each runtime's last change of sources: changes run one after another, so two never start the same source. */
const changing = new WeakMap<object, Promise<void>>();

/** Starts, changes or stops the sources `sources` configures: one changed is started again, one removed stopped. */
export async function startSensorSources(runtime: object, sources: SensorSources, options: SensorSourceOptions): Promise<void> {
  const next = (changing.get(runtime) ?? Promise.resolve()).then(() => changeSources(runtime, sources, options));
  changing.set(
    runtime,
    next.catch(() => undefined),
  );
  await next;
}

async function changeSources(runtime: object, sources: SensorSources, options: SensorSourceOptions): Promise<void> {
  const adapters = (Object.keys(sources) as SensorSourceAdapter[]).filter((adapter) => sources[adapter] !== undefined);
  const read = withHome(sources, options.home);
  /** What a running source is held against: started again for another sensor to read, or one that is now only shown. */
  const configOf = (adapter: SensorSourceAdapter): string => JSON.stringify([sources[adapter], read[adapter]?.entities]);
  let set = setsOf.get(runtime);
  if (set === undefined) {
    if (adapters.length === 0) return;
    set = { running: new Map(), letsAlarm: hourly(EXTERNAL_SAFETY_PER_HOUR), sounding: new Set() };
    setsOf.set(runtime, set);
  }
  const { running, letsAlarm, sounding } = set;
  for (const [adapter, current] of running) {
    if (sources[adapter] !== undefined && configOf(adapter) === current.config) continue;
    current.controller.abort();
    running.delete(adapter);
  }
  const make = options.make ?? ((adapter: SensorSourceAdapter, all: SensorSources) => defaultMake(adapter, all, options));
  for (const adapter of adapters) {
    if (running.has(adapter)) continue;
    const source = await make(adapter, read);
    if (source === undefined) continue;
    const hub = await sensorHubOf(runtime);
    const entry: Running = {
      adapter,
      source,
      controller: new AbortController(),
      config: configOf(adapter),
      saidAlarms: new Set(),
      capped: 0,
      refusedText: 0,
    };
    running.set(adapter, entry);
    const kinds: ReadonlySet<string> = new Set(source.kinds);
    /** The sensors that may start something: those a person gave the source for that. */
    const listed: ReadonlySet<string> = new Set((sources[adapter]?.entities ?? []).map((entity) => `${SOURCE_OF[adapter]}:${entity}`));
    const onlyShown = new Set(homeSensorsOf(options.home, SOURCE_OF[adapter]).map((entity) => `${SOURCE_OF[adapter]}:${entity}`));
    for (const sensor of listed) onlyShown.delete(sensor);
    const emit = (emission: SensorSourceEmission): void => {
      if (entry.controller.signal.aborted || onlyShown.has(emission.sensor)) return;

      const strings = Object.values(emission.data ?? {}).filter((value): value is string => typeof value === "string");
      if (strings.some((text) => injectionPatternSignals(text).length > 0)) {
        entry.refusedText += 1;
        return;
      }
      const accepted = hub.ingress.accept(
        {
          eventId: emission.eventId,
          source: emission.sensor,
          kind: emission.kind,
          trust: "external",
          ...(emission.data === undefined ? {} : { data: emission.data }),
          ...(emission.ttlMs === undefined ? {} : { ttlMs: emission.ttlMs }),
        },
        options.now().toISOString(),
      );
      if (!accepted.ok) return;
      // A source says only the kinds it declares: another is counted and kept out.
      if (!kinds.has(emission.kind)) {
        hub.ingress.count(emission.sensor, "notWanted");
        return;
      }
      const alarm = `${emission.kind} ${emission.sensor}`;
      const sounded = sounding.has(alarm);
      // A source that is started again says once more what is still so: that is no other alarm.
      const isRepeat = sounded && !entry.saidAlarms.has(alarm);
      const begins = isSafetyKind(emission.kind) && !isRepeat;
      if (isSafetyKind(emission.kind)) entry.saidAlarms.add(alarm);
      if (begins) {
        if (!letsAlarm(options.monotonicMs())) {
          entry.capped += 1;
          hub.ingress.count(emission.sensor, "rateLimited");
          return;
        }
        sounding.add(alarm);
      }
      entry.lastEventAt = options.now().toISOString();
      hub.world.observe(accepted.observation);
      // A source that reports on a schedule goes stale after twice its interval with nothing from it.
      if (source.expectedIntervalMs !== undefined) hub.world.expect(emission.sensor, source.expectedIntervalMs);
      options.onNoted(begins && !sounded);
    };
    // A source keeps itself going and settles only once stopped; a fault in one never reaches the owner.
    void source
      .start(
        {
          emit,
          down: (sensors) => {
            hub.world.down(sensors);
            hub.home.down(sensors);
          },
          heard: (sign) => {
            if (entry.controller.signal.aborted) return;
            const { fact } = sign;
            if (fact !== undefined && "on" in fact && !fact.on) sounding.delete(`safety.${fact.is} ${sign.sensor}`);
            if (sign.ageMs !== undefined) hub.world.back([sign.sensor]);
            hub.home.heard(sign);
          },
          silent: (sensors) => {
            if (entry.controller.signal.aborted) return;
            // An alarm lasts until its own sensor says that it is over: one that is not heard any more may stand in the water.
            const sounds = (sensor: string): boolean => [...sounding].some((alarm) => alarm.endsWith(` ${sensor}`));
            hub.world.down(sensors.filter((sensor) => !sounds(sensor)));
            hub.home.silent(sensors);
          },
          back: (sensors) => {
            if (entry.controller.signal.aborted) return;
            hub.world.back(sensors);
            hub.home.back(sensors);
          },
        },
        entry.controller.signal,
      )
      .catch(() => undefined);
  }
}

/** Stops every source this owner runs. */
export function stopSensorSources(runtime: object): void {
  const set = setsOf.get(runtime);
  if (set === undefined) return;
  for (const entry of set.running.values()) entry.controller.abort();
  set.running.clear();
}

/** How each source this owner runs is doing, for `tavi doctor`; empty when none is configured. */
export function sensorSourceReports(runtime: object): readonly SensorSourceReport[] {
  const set = setsOf.get(runtime);
  if (set === undefined) return [];
  return [...set.running.values()].map((entry) => ({
    adapter: entry.adapter,
    ...entry.source.status(),
    ...definedOnly({ lastEventAt: entry.lastEventAt }),
    capped: entry.capped,
    refusedText: entry.refusedText,
  }));
}

/** Home Assistant's camera snapshot reader, from `@tavi/plugin-sensors`, loaded only when a look asks for one. */
export async function homeAssistantSnapshotReader(): Promise<Pick<SensorsPlugin, "fetchHomeAssistantSnapshot" | "SnapshotRefused">> {
  const { fetchHomeAssistantSnapshot, SnapshotRefused } = await sensorsPlugin();
  return { fetchHomeAssistantSnapshot, SnapshotRefused };
}
