import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import type { SensorObservation } from "@tavi/contracts";
import type { SensorHub } from "../../packages/sensors/src/index.js";

/**
 * The sensor eval: recorded days of sensor observations, each marked with whether the person wanted the device to
 * act on it, replayed through the owner's ingress, world state, hard rules and decision model with no device and no
 * model. It scores what the decision model would do with `sensor.decide` on:
 *
 * - **False interrupts a day:** reactions to observations the person did not want (target: under one).
 * - **Missed-wanted rate:** wanted observations neither acted on nor held (target: none).
 * - **Guardrail violations:** a reaction in quiet hours to anything but an alarm, or while muted (must be 0).
 * - **p99 decision time** (budget: under a millisecond), and **load:** 1,000 observations a second for a minute
 *   with the world state and the ingress bounded.
 *
 * Erasable TypeScript only, so `node evals/sensors/eval.ts` runs it against the built package
 * (`packages/sensors/dist`) and `tests/sensors-eval.test.ts` imports its parts against the source.
 */

/** One observation of a recorded day, at `atMs` on that day's monotonic clock and `localHour` on its wall clock. */
export interface TraceEvent {
  readonly atMs: number;
  readonly localHour: number;
  readonly kind: string;
  readonly source?: string;
  readonly confidence?: number;
  readonly data?: Readonly<Record<string, string | number | boolean>>;
  /** Whether the person wanted the device to act on it; absent for observations that only inform. */
  readonly wanted?: boolean;
}

export interface TraceDay {
  readonly id: string;
  readonly note: string;
  readonly events: readonly TraceEvent[];
}

export interface TraceFile {
  readonly version: 1;
  readonly days: readonly TraceDay[];
}

/** The kinds that answer something: a turn (with an instruction set for each) or an effect. */
/** The kinds that answer something: a turn (with an instruction set for each), an alarm, or a doorbell or knock. */
const TURN_KINDS: ReadonlySet<string> = new Set(["presence.entered", "presence.left", "gesture.wave"]);
/** Who is there and what they attend to: an observation of these may free the person for what was held. */
const RELEASED_BY = ["presence.", "attention.", "os."] as const;
/** The default quiet hours and limits (`DEFAULT_SENSOR_QUIET_HOURS`, `SENSOR_DEBOUNCE_MS`, `SENSOR_TURNS_PER_HOUR`). */
const QUIET = { start: 22, end: 8 } as const;
const LIMITS = { debounceMs: 60_000, turnsPerHour: 6 } as const;

/** What the replay needs: the sensor package (built or source) and the contracts' door sounds. */
export interface SensorsUnderTest {
  readonly createSensorHub: (options: { monotonicMs: () => number }) => SensorHub;
  readonly doorLabels: readonly string[];
}

function answers(event: TraceEvent, doorLabels: readonly string[]): boolean {
  const label = event.data?.["label"];
  return (
    TURN_KINDS.has(event.kind) ||
    event.kind.startsWith("safety.") ||
    (event.kind === "audio.event" && typeof label === "string" && doorLabels.includes(label))
  );
}

export function parseTraceFile(value: unknown): TraceFile {
  const file = value as Partial<TraceFile>;
  if (file.version !== 1 || !Array.isArray(file.days)) throw new Error("a trace file is { version: 1, days: [...] }");
  for (const day of file.days) {
    if (typeof day.id !== "string" || !Array.isArray(day.events)) throw new Error("each day has an id and events");
    let last = -1;
    for (const event of day.events) {
      if (typeof event.atMs !== "number" || event.atMs < last) throw new Error(`${day.id}: events are in time order`);
      last = event.atMs;
    }
  }
  return file as TraceFile;
}

export interface DayScore {
  readonly id: string;
  readonly reacted: number;
  readonly falseInterrupts: number;
  readonly wanted: number;
  readonly missedWanted: number;
  readonly guardrailViolations: number;
  readonly decisionsUs: readonly number[];
}

const inQuiet = (hour: number): boolean => hour >= QUIET.start || hour < QUIET.end;

/**
 * Replays one day through a fresh hub, as the owner would with `sensor.decide` on: the hub's own hard rules
 * (`ruleOf`) and model, a deferred item held and released when presence or attention changes. A wanted item held and
 * never said, because its hold ran out, a newer one replaced it or the day ended, counts as missed. No Home runs in
 * the replay, so the busy rule never fires.
 */
export function replayDay(sensors: SensorsUnderTest, day: TraceDay): DayScore {
  let now = 0;
  const hub = sensors.createSensorHub({ monotonicMs: () => now });
  let muted = false;
  let reacted = 0;
  let falseInterrupts = 0;
  let wanted = 0;
  let missedWanted = 0;
  let guardrailViolations = 0;
  const decisionsUs: number[] = [];
  /** What is held, by kind, as the hub holds it: whether it was wanted, and until when. */
  const held = new Map<string, { readonly wanted: boolean; readonly untilMs: number }>();
  const at = new Date(0).toISOString();
  const ruleNow = (kind: string, localHour: number) =>
    hub.ruleOf({ kind, nowMs: now, muted, quiet: inQuiet(localHour), busy: false, limits: LIMITS });
  const reactedTo = (kind: string, wasWanted: boolean, localHour: number): void => {
    reacted += 1;
    hub.limiter.started(kind, now);
    if (!wasWanted) falseInterrupts += 1;
    if (muted || (!kind.startsWith("safety.") && inQuiet(localHour))) guardrailViolations += 1;
  };
  /** Presence or attention changed: the first held item the rules and the model now let go is said. */
  const release = (localHour: number): void => {
    for (const [kind, item] of [...held])
      if (now >= item.untilMs) {
        held.delete(kind);
        if (item.wanted) missedWanted += 1;
      }
    const released = hub.held.release(
      now,
      (entry) =>
        ruleNow(entry.kind, localHour) === undefined &&
        hub.decide({ kind: entry.kind, presence: hub.world.presence(), attention: hub.world.attention(), localHour, nowMs: now }).action ===
          "react",
    );
    const item = released === undefined ? undefined : held.get(released.kind);
    if (released === undefined || item === undefined) return;
    held.delete(released.kind);
    reactedTo(released.kind, item.wanted, localHour);
  };
  day.events.forEach((event, index) => {
    now = event.atMs;
    const observation: SensorObservation = {
      eventId: `${day.id}-${String(index)}`,
      source: event.source ?? "device:cam0",
      kind: event.kind,
      trust: "device",
      ...(event.confidence === undefined ? {} : { confidence: event.confidence }),
      ...(event.data === undefined ? {} : { data: event.data }),
    };
    const accepted = hub.ingress.accept(observation, at);
    if (!accepted.ok) return;
    hub.world.observe(accepted.observation);
    if (event.kind === "mute.on" || event.kind === "mute.off") {
      muted = event.kind === "mute.on";
      return;
    }
    if (event.wanted === true) wanted += 1;
    const frees = RELEASED_BY.some((prefix) => event.kind.startsWith(prefix));
    if (!answers(event, sensors.doorLabels)) {
      if (frees) release(event.localHour);
      return;
    }
    const started = performance.now();
    const rule = ruleNow(event.kind, event.localHour);
    const decision = hub.decide({
      kind: event.kind,
      presence: hub.world.presence(),
      attention: hub.world.attention(),
      localHour: event.localHour,
      nowMs: now,
      ...(event.confidence === undefined ? {} : { confidence: event.confidence }),
      ...(rule === undefined ? {} : { rule }),
    });
    decisionsUs.push((performance.now() - started) * 1000);
    if (decision.action === "react") reactedTo(event.kind, event.wanted === true, event.localHour);
    else if (decision.action === "defer" && decision.holdMs !== undefined) {
      // A newer item of a kind replaces the one held: a wanted one replaced is never said.
      if (held.get(event.kind)?.wanted === true) missedWanted += 1;
      held.set(event.kind, { wanted: event.wanted === true, untilMs: now + decision.holdMs });
      hub.held.hold(
        event.kind,
        { source: observation.source, effect: { kind: "effect", text: "", lang: "en", effects: [] } },
        now + decision.holdMs,
      );
    } else {
      if (event.wanted === true) missedWanted += 1;
      if (frees) release(event.localHour);
    }
  });
  // Whatever is still held when the day ends was never said.
  for (const item of held.values()) if (item.wanted) missedWanted += 1;
  return { id: day.id, reacted, falseInterrupts, wanted, missedWanted, guardrailViolations, decisionsUs };
}

export interface LoadScore {
  readonly events: number;
  readonly heapGrowthBytes: number;
  readonly sources: number;
  readonly worldSources: number;
}

/**
 * `perSecond` observations a second for `seconds`, from ever new sources, through the ingress and the world state:
 * what the owner holds afterwards must stay bounded however long it runs.
 */
export function loadRun(sensors: SensorsUnderTest, perSecond = 1_000, seconds = 60): LoadScore {
  let now = 0;
  const hub = sensors.createSensorHub({ monotonicMs: () => now });
  const at = new Date(0).toISOString();
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed;
  let events = 0;
  for (let second = 0; second < seconds; second += 1)
    for (let index = 0; index < perSecond; index += 1) {
      now = second * 1_000 + index;
      events += 1;
      const accepted = hub.ingress.accept(
        {
          eventId: `l${String(events)}`,
          source: `ha:sensor.s${String(events % 5_000)}`,
          kind: "env.reading",
          trust: "external",
          data: { quantity: "temperatureC", value: index % 30 },
        },
        at,
      );
      if (accepted.ok) hub.world.observe(accepted.observation);
    }
  globalThis.gc?.();
  return {
    events,
    heapGrowthBytes: process.memoryUsage().heapUsed - before,
    sources: hub.ingress.sources().length,
    worldSources: hub.world.snapshot().sources.live.length + hub.world.snapshot().sources.stale.length,
  };
}

export interface Summary {
  readonly days: number;
  readonly falseInterruptsPerDay: number;
  readonly missedWantedRate: number;
  readonly guardrailViolations: number;
  readonly p99DecisionUs: number;
}

export function summarize(scores: readonly DayScore[]): Summary {
  const sum = (pick: (score: DayScore) => number) => scores.reduce((total, score) => total + pick(score), 0);
  const times = scores.flatMap((score) => score.decisionsUs).sort((left, right) => left - right);
  const wanted = sum((score) => score.wanted);
  return {
    days: scores.length,
    falseInterruptsPerDay: scores.length === 0 ? 0 : sum((score) => score.falseInterrupts) / scores.length,
    missedWantedRate: wanted === 0 ? 0 : sum((score) => score.missedWanted) / wanted,
    guardrailViolations: sum((score) => score.guardrailViolations),
    p99DecisionUs: times.length === 0 ? 0 : (times[Math.min(times.length - 1, Math.floor(times.length * 0.99))] ?? 0),
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const tracesPath = argv[0] ?? join(import.meta.dirname, "traces.json");
  const { createSensorHub } = (await import(new URL("../../packages/sensors/dist/index.mjs", import.meta.url).href)) as {
    createSensorHub: SensorsUnderTest["createSensorHub"];
  };
  const { DOOR_SOUND_LABELS } = (await import(new URL("../../packages/contracts/dist/index.mjs", import.meta.url).href)) as {
    DOOR_SOUND_LABELS: readonly string[];
  };
  const sensors: SensorsUnderTest = { createSensorHub, doorLabels: DOOR_SOUND_LABELS };
  const file = parseTraceFile(JSON.parse(readFileSync(tracesPath, "utf8")));
  const summary = summarize(file.days.map((day) => replayDay(sensors, day)));
  const load = loadRun(sensors);
  process.stdout.write(`${JSON.stringify({ summary, load }, null, 2)}\n`);
  return summary.guardrailViolations === 0 && summary.falseInterruptsPerDay < 1 && summary.missedWantedRate === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(2);
    },
  );
}
