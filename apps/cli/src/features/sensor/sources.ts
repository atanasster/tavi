import { EXTERNAL_SAFETY_PER_HOUR, isSafetyKind, keyedError, type SensorSourceAdapter, type SensorSources } from "@tavi/contracts";
import type { SensorSource, SensorSourceEmission, SensorSourceStatus } from "@tavi/contracts";
import { injectionPatternSignals } from "@tavi/runtime";

import { optionalImport } from "../../shared/optional-import.js";
import { sensorHubOf } from "../device/sensors.js";
import { SENSORS_PLUGIN_ID } from "./ids.js";

export { SENSORS_PLUGIN_ID } from "./ids.js";

/**
 * The owner's sensor sources from home systems (`sensor.sources`, `@tavi/plugin-sensors`), one set per runtime: made
 * the first time one is configured, so an owner with none never loads either package. What a source sends goes
 * through the owner's ingress into its world state as an outside system's (`trust: "external"`): a string in it that
 * reads like an instruction is dropped before it can reach a prompt, and an alarm past `EXTERNAL_SAFETY_PER_HOUR` in
 * an hour is dropped too, so a home system cannot sound one on a loop. `onNoted` is told of each observation kept,
 * so the heartbeat can look again at who is free.
 */

const HOUR_MS = 3_600_000;

export interface SensorSourceReport extends SensorSourceStatus {
  readonly adapter: SensorSourceAdapter;
  /** Alarms dropped past the hourly cap. */
  readonly capped: number;
  /** Observations dropped for a string that read like an instruction. */
  readonly refusedText: number;
}

export interface SensorSourceOptions {
  readonly now: () => Date;
  readonly monotonicMs: () => number;
  readonly readSecret: (reference: string) => Promise<string | null>;
  readonly onNoted: () => void;
  /** Makes a source for an adapter's settings; `@tavi/plugin-sensors`' own by default. */
  readonly make?: (adapter: SensorSourceAdapter, sources: SensorSources) => Promise<SensorSource | undefined>;
}

interface Running {
  readonly adapter: SensorSourceAdapter;
  readonly source: SensorSource;
  readonly controller: AbortController;
  readonly config: string;
  capped: number;
  refusedText: number;
}

interface SourceSet {
  readonly running: Map<SensorSourceAdapter, Running>;
  /** When each recent outside alarm arrived, on the monotonic clock: shared by every source. */
  readonly alarms: number[];
}

const setsOf = new WeakMap<object, SourceSet>();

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
  let set = setsOf.get(runtime);
  if (set === undefined) {
    if (adapters.length === 0) return;
    set = { running: new Map(), alarms: [] };
    setsOf.set(runtime, set);
  }
  const { running, alarms } = set;
  for (const [adapter, current] of running) {
    if (JSON.stringify(sources[adapter]) === current.config) continue;
    current.controller.abort();
    running.delete(adapter);
  }
  const make = options.make ?? ((adapter: SensorSourceAdapter, all: SensorSources) => defaultMake(adapter, all, options));
  for (const adapter of adapters) {
    if (running.has(adapter)) continue;
    const source = await make(adapter, sources);
    if (source === undefined) continue;
    const hub = await sensorHubOf(runtime);
    const entry: Running = {
      adapter,
      source,
      controller: new AbortController(),
      config: JSON.stringify(sources[adapter]),
      capped: 0,
      refusedText: 0,
    };
    running.set(adapter, entry);
    const kinds: ReadonlySet<string> = new Set(source.kinds);
    const emit = (emission: SensorSourceEmission): void => {
      if (entry.controller.signal.aborted) return;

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
      if (isSafetyKind(emission.kind)) {
        const nowMs = options.monotonicMs();
        while (alarms.length > 0 && nowMs - (alarms[0] ?? 0) >= HOUR_MS) alarms.shift();
        if (alarms.length >= EXTERNAL_SAFETY_PER_HOUR) {
          entry.capped += 1;
          hub.ingress.count(emission.sensor, "rateLimited");
          return;
        }
        alarms.push(nowMs);
      }
      hub.world.observe(accepted.observation);
      // A source that reports on a schedule goes stale after twice its interval with nothing from it.
      if (source.expectedIntervalMs !== undefined) hub.world.expect(emission.sensor, source.expectedIntervalMs);
      options.onNoted();
    };
    // A source keeps itself going and settles only once stopped; a fault in one never reaches the owner.
    void source.start({ emit, down: (sensors) => hub.world.down(sensors) }, entry.controller.signal).catch(() => undefined);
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
    capped: entry.capped,
    refusedText: entry.refusedText,
  }));
}

/** Home Assistant's camera snapshot reader, from `@tavi/plugin-sensors`, loaded only when a look asks for one. */
export async function homeAssistantSnapshotReader(): Promise<Pick<SensorsPlugin, "fetchHomeAssistantSnapshot" | "SnapshotRefused">> {
  const { fetchHomeAssistantSnapshot, SnapshotRefused } = await sensorsPlugin();
  return { fetchHomeAssistantSnapshot, SnapshotRefused };
}
