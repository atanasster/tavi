import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadRun, parseTraceFile, replayDay, summarize } from "../evals/sensors/eval.js";
import { DOOR_SOUND_LABELS } from "../packages/contracts/src/index.js";
import { MAX_COUNTED_SOURCES, MAX_WORLD_SOURCES, createSensorHub } from "../packages/sensors/src/index.js";

/** The sensor eval's replay (evals/sensors): the recorded days hold the targets, and the owner stays bounded under load. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sensors = { createSensorHub, doorLabels: DOOR_SOUND_LABELS };
const file = parseTraceFile(JSON.parse(readFileSync(join(root, "evals", "sensors", "traces.json"), "utf8")));

describe("the sensor eval", () => {
  it("meets its targets on the recorded days: no guardrail broken, under one false interrupt a day, nothing wanted missed", () => {
    const scores = file.days.map((day) => replayDay(sensors, day));
    const summary = summarize(scores);
    expect(summary.guardrailViolations).toBe(0);
    expect(summary.falseInterruptsPerDay).toBeLessThan(1);
    expect(summary.missedWantedRate).toBe(0);
    // Generous for a loaded CI machine; the budget is a millisecond on the reference board.
    expect(summary.p99DecisionUs).toBeLessThan(5_000);
    expect(scores.every((score) => score.reacted > 0)).toBe(true);
  });

  it("counts a held doorbell that is never said as missed, and one said once the person is free as wanted", () => {
    const onCall = { atMs: 0, localHour: 12, kind: "os.mic", source: "os", data: { inUse: true } };
    const doorbell = { atMs: 1_000, localHour: 12, kind: "audio.event", data: { label: "doorbell" }, wanted: true };
    const free = (atMs: number) => ({ atMs, localHour: 12, kind: "os.mic", source: "os", data: { inUse: false } });
    const said = replayDay(sensors, { id: "said", note: "", events: [onCall, doorbell, free(60_000)] });
    expect(said).toMatchObject({ reacted: 1, missedWanted: 0 });
    // Still on the call when its half hour runs out: never said.
    const expired = replayDay(sensors, { id: "expired", note: "", events: [onCall, doorbell, free(1_802_000)] });
    expect(expired).toMatchObject({ reacted: 0, missedWanted: 1 });
    const unsaid = replayDay(sensors, { id: "unsaid", note: "", events: [onCall, doorbell] });
    expect(unsaid.missedWanted).toBe(1);
  });

  it("refuses a trace out of time order", () => {
    expect(() =>
      parseTraceFile({
        version: 1,
        days: [
          {
            id: "x",
            note: "",
            events: [
              { atMs: 5, localHour: 9, kind: "gesture.wave" },
              { atMs: 1, localHour: 9, kind: "gesture.wave" },
            ],
          },
        ],
      }),
    ).toThrow(/time order/);
  });

  it("takes 1,000 observations a second for a minute with what it holds bounded", () => {
    const load = loadRun(sensors, 1_000, 60);
    expect(load.events).toBe(60_000);
    expect(load.sources).toBeLessThanOrEqual(MAX_COUNTED_SOURCES + 1);
    expect(load.worldSources).toBeLessThanOrEqual(MAX_WORLD_SOURCES);
  });
});
