import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ClientEvent } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEVICE_STAGES_FILE,
  DEVICE_STAGES_KEPT,
  deviceStagesLog,
  percentile,
  readDeviceStages,
  stageSummary,
  timedSpeech,
  type DeviceTurnStages,
} from "../../../src/features/device/stages.js";
import type { SpokenEvents } from "../../../src/features/device/speech-stream.js";

const directories = temporaryDirectories({ prefix: "tavi-stages-" });
afterEach(() => directories.cleanup());

const event = (kind: string): ClientEvent => ({ kind }) as unknown as ClientEvent;

describe("a spoken turn's stages", () => {
  it("are timed from admission to the first piece of speech and to the turn's end, once", () => {
    let clock = 1_000;
    const recorded: DeviceTurnStages[] = [];
    const spoken: Record<string, SpokenEvents> = {
      "run.started": { events: [event("run.started")], done: false },
      "text.delta": { events: [event("speech.chunk")], done: false },
      "task.completed": { events: [event("speech.chunk"), event("task.completed")], done: true },
    };
    const timed = timedSpeech(
      (input) => spoken[input.kind] ?? { events: [], done: false },
      (stages) => void recorded.push(stages),
      () => clock,
    );
    clock = 1_300;
    timed(event("run.started"));
    clock = 1_900;
    timed(event("text.delta"));
    clock = 2_500;
    timed(event("text.delta"));
    clock = 4_000;
    timed(event("task.completed"));
    timed(event("task.completed"));
    expect(recorded).toEqual([{ at: new Date(1_000).toISOString(), firstSpeechMs: 900, doneMs: 3_000, end: "task.completed" }]);
  });

  it("time a filler apart from the reply's first chunk, the filler said between events included", () => {
    let clock = 1_000;
    const recorded: DeviceTurnStages[] = [];
    const filler = { kind: "speech.chunk", filler: "oneMoment" } as unknown as ClientEvent;
    let sendLater: ((spoken: SpokenEvents) => void) | undefined;
    const transform = Object.assign(
      (input: ClientEvent): SpokenEvents =>
        input.kind === "task.completed"
          ? { events: [event("speech.chunk"), event("task.completed")], done: true }
          : { events: [], done: false },
      {
        later: (send: (spoken: SpokenEvents) => void) => {
          sendLater = send;
        },
      },
    );
    const timed = timedSpeech(
      transform,
      (stages) => void recorded.push(stages),
      () => clock,
    );
    const forwarded: SpokenEvents[] = [];
    timed.later?.((spoken) => void forwarded.push(spoken));
    clock = 1_800;
    sendLater?.({ events: [filler], done: false });
    clock = 3_000;
    timed(event("task.completed"));
    expect(forwarded).toHaveLength(1);
    expect(recorded).toEqual([
      { at: new Date(1_000).toISOString(), firstSpeechMs: 2_000, firstFillerMs: 800, doneMs: 2_000, end: "task.completed" },
    ]);
  });

  it("are kept for the newest turns only, and summed up as p50 and p95", async () => {
    const directory = directories.create();
    const record = deviceStagesLog(directory);
    const total = DEVICE_STAGES_KEPT * 2 + 5;
    for (let turn = 0; turn < total; turn += 1)
      record({ at: new Date(turn * 1000).toISOString(), firstSpeechMs: turn, doneMs: turn * 2, end: "task.completed" });
    await waitFor(async () => (await readDeviceStages(directory)).at(-1)?.firstSpeechMs === total - 1);
    const turns = await readDeviceStages(directory);
    expect(turns).toHaveLength(DEVICE_STAGES_KEPT);
    expect(turns[0]?.firstSpeechMs).toBe(total - DEVICE_STAGES_KEPT);
    // Cut back once it held twice as many: a turn is otherwise one small append.
    expect(readFileSync(join(directory, DEVICE_STAGES_FILE), "utf8").trim().split("\n").length).toBeLessThan(DEVICE_STAGES_KEPT * 2);
    expect(stageSummary(turns)).toEqual({
      turns: DEVICE_STAGES_KEPT,
      firstSpeech: { p50: total - DEVICE_STAGES_KEPT + 24, p95: total - 3 },
      done: { p50: (total - DEVICE_STAGES_KEPT + 24) * 2, p95: (total - 3) * 2 },
    });
    expect(percentile([], 0.5)).toBeUndefined();
    expect(await readDeviceStages(directories.create())).toEqual([]);
  });

  it("are none with no log, and a log that cannot be read says so rather than none", async () => {
    const directory = directories.create();
    mkdirSync(join(directory, DEVICE_STAGES_FILE));
    await expect(readDeviceStages(directory)).rejects.toThrow(/EISDIR/);
  });
});
