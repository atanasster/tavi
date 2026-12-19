import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      undefined,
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

  it("do not count a phrase as the reply's first words, and never end before them (SER8 DEV-14)", () => {
    let clock = 1_000;
    const recorded: DeviceTurnStages[] = [];
    const phrase = { kind: "speech.chunk", phrase: "stillWorking" } as unknown as ClientEvent;
    const timed = timedSpeech(
      (input) => ({ events: [input], done: input.kind === "task.failed" }),
      (stages) => void recorded.push(stages),
      undefined,
      () => clock,
    );
    clock = 9_000;
    timed(phrase);
    clock = 12_000;
    timed(event("task.failed"));
    expect(recorded).toEqual([{ at: new Date(1_000).toISOString(), doneMs: 11_000, end: "task.failed" }]);
  });

  it("record a look's capture and, in the turn that looked, what its prompts took to read", () => {
    let clock = 1_000;
    const recorded: DeviceTurnStages[] = [];
    const timed = timedSpeech(
      (input) => ({ events: [input], done: input.kind === "task.completed" }),
      (stages) => void recorded.push(stages),
      "device:u1",
      () => clock,
    );
    timed({ kind: "tool.completed", toolName: "camera.look", durationMs: 412.4 } as unknown as ClientEvent);
    clock = 6_000;
    timed({
      kind: "task.completed",
      metrics: { models: ["local/qwen3.5-2b"], totalTokens: 400, partial: false, promptEvalTokens: 310, promptEvalMs: 4_100 },
    } as unknown as ClientEvent);
    expect(recorded[0]).toMatchObject({ key: "device:u1", captureMs: 412, lookTokens: 310, lookPromptMs: 4_100 });
    expect(stageSummary(recorded)).toMatchObject({
      capture: { p50: 412, p95: 412 },
      lookPrompt: { p50: 4_100, p95: 4_100 },
      lookTokens: { p50: 310, p95: 310 },
    });
  });

  it("record no look's cost for a turn that did not look", () => {
    const recorded: DeviceTurnStages[] = [];
    const timed = timedSpeech(
      (input) => ({ events: [input], done: input.kind === "task.completed" }),
      (stages) => void recorded.push(stages),
    );
    timed({
      kind: "task.completed",
      metrics: { models: ["m"], totalTokens: 1, partial: false, promptEvalTokens: 10, promptEvalMs: 20 },
    } as unknown as ClientEvent);
    expect(recorded[0]).not.toHaveProperty("lookTokens");
    expect(recorded[0]).not.toHaveProperty("captureMs");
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
      undefined,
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
      intents: 0,
      firstSpeech: { p50: total - DEVICE_STAGES_KEPT + 24, p95: total - 3 },
      done: { p50: (total - DEVICE_STAGES_KEPT + 24) * 2, p95: (total - 3) * 2 },
    });
    expect(percentile([], 0.5)).toBeUndefined();
    expect(await readDeviceStages(directories.create())).toEqual([]);
  });

  it("count a log an earlier owner left, and the one written after a failure, once each", async () => {
    const directory = directories.create();
    const line = (turn: number) =>
      JSON.stringify({ at: new Date(turn * 1000).toISOString(), firstSpeechMs: turn, doneMs: turn, end: "task.completed" });
    // An owner restarted on a log one line short of its cut-back: the next turn cuts it back.
    writeFileSync(
      join(directory, DEVICE_STAGES_FILE),
      `${Array.from({ length: DEVICE_STAGES_KEPT * 2 - 1 }, (_, turn) => line(turn)).join("\n")}\n`,
    );
    const said: string[] = [];
    const record = deviceStagesLog(directory, (message) => said.push(message));
    record({ at: new Date(999_000).toISOString(), firstSpeechMs: 999, doneMs: 999, end: "task.completed" });
    await waitFor(() => readFileSync(join(directory, DEVICE_STAGES_FILE), "utf8").trim().split("\n").length === DEVICE_STAGES_KEPT);
    // A write that fails is said, and the log is counted again on the next, as it is then.
    rmSync(directory, { recursive: true, force: true });
    record({ at: new Date(1_000_000).toISOString(), firstSpeechMs: 1000, doneMs: 1000, end: "task.completed" });
    await waitFor(() => said.length === 1);
    mkdirSync(directory);
    writeFileSync(join(directory, DEVICE_STAGES_FILE), `${line(1)}\n`);
    record({ at: new Date(1_001_000).toISOString(), firstSpeechMs: 1001, doneMs: 1001, end: "task.completed" });
    await waitFor(async () => (await readDeviceStages(directory)).length === 2);
    expect(readFileSync(join(directory, DEVICE_STAGES_FILE), "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("join the device's own timings to their turn, before or after its line, and fast intents count but for a turn's end", async () => {
    const directory = directories.create();
    const record = deviceStagesLog(directory);
    const at = "2026-12-03T10:00:00.000Z";
    record({ at, key: "device:u1", engine: true, endpointMs: 400, sttMs: 120 });
    record({ at, key: "device:u1", firstSpeechMs: 900, doneMs: 3_000, end: "task.completed" });
    record({ at, key: "device:u1", engine: true, firstAudioMs: 1_300, sttMs: 130 });
    record({ at, key: "device:u2", intent: true, doneMs: 4, end: "intent" });
    record({ at, key: "device:u2", engine: true, firstAudioMs: 300 });
    // A report for a turn the log never had stays out.
    record({ at, key: "device:gone", engine: true, firstAudioMs: 9_999 });
    await waitFor(async () => (await readDeviceStages(directory)).at(-1)?.firstAudioMs === 300);
    const turns = await readDeviceStages(directory);
    expect(turns).toEqual([
      { at, key: "device:u1", firstSpeechMs: 900, doneMs: 3_000, end: "task.completed", endpointMs: 400, sttMs: 130, firstAudioMs: 1_300 },
      { at, key: "device:u2", intent: true, doneMs: 4, end: "intent", firstAudioMs: 300 },
    ]);
    expect(stageSummary(turns)).toEqual({
      turns: 2,
      intents: 1,
      intentDone: { p50: 4, p95: 4 },
      firstSpeech: { p50: 900, p95: 900 },
      done: { p50: 3_000, p95: 3_000 },
      endpoint: { p50: 400, p95: 400 },
      firstAudio: { p50: 300, p95: 1_300 },
      stt: { p50: 130, p95: 130 },
    });
    // A filler's time is its own line.
    expect(stageSummary([{ at, firstSpeechMs: 2_000, firstFillerMs: 800, doneMs: 2_000, end: "task.completed" }]).firstFiller).toEqual({
      p50: 800,
      p95: 800,
    });
  });

  it("are cut back by turns, the device's timings folded into the turns kept, and those of a turn still running kept", async () => {
    const directory = directories.create();
    const record = deviceStagesLog(directory);
    const total = DEVICE_STAGES_KEPT + 10;
    for (let turn = 0; turn < total; turn += 1) {
      const key = `device:u${String(turn)}`;
      record({ at: new Date(turn * 1000).toISOString(), key, doneMs: turn, end: "task.completed" });
      record({ at: new Date(turn * 1000).toISOString(), key, engine: true, firstAudioMs: turn });
    }
    // Measured by the device before its turn's own line is written.
    record({ at: new Date(total * 1000).toISOString(), key: "device:running", engine: true, firstAudioMs: 7 });
    record({ at: new Date(total * 1000).toISOString(), key: "device:last", doneMs: 1, end: "task.completed" });
    await waitFor(async () => (await readDeviceStages(directory)).at(-1)?.key === "device:last");
    const lines = readFileSync(join(directory, DEVICE_STAGES_FILE), "utf8").trim().split("\n");
    expect(lines.length).toBeLessThan(DEVICE_STAGES_KEPT * 2);
    const turns = await readDeviceStages(directory);
    expect(turns).toHaveLength(DEVICE_STAGES_KEPT);
    expect(turns.slice(0, -1).every((turn) => turn.firstAudioMs === turn.doneMs)).toBe(true);
    record({ at: new Date((total + 1) * 1000).toISOString(), key: "device:running", doneMs: 2, end: "task.completed" });
    await waitFor(async () => (await readDeviceStages(directory)).at(-1)?.key === "device:running");
    expect((await readDeviceStages(directory)).at(-1)?.firstAudioMs).toBe(7);
  });

  it("are none with no log, and a log that cannot be read says so rather than none", async () => {
    const directory = directories.create();
    mkdirSync(join(directory, DEVICE_STAGES_FILE));
    await expect(readDeviceStages(directory)).rejects.toThrow(/EISDIR/);
  });
});
