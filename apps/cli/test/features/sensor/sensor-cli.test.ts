import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { DEVICE_DECISIONS_FILE, type SensorDecisionLine } from "../../../src/features/device/decisions.js";
import { deviceDirectoryOf } from "../../../src/features/device/folder.js";
import { DEVICE_LEARNED_FILE, learnedWeights, readLearned, relearn } from "../../../src/features/device/learned.js";
import { sensorCliCommand } from "../../../src/features/sensor/client.js";

const directories = temporaryDirectories({ prefix: "tavi-sensor-" });
afterEach(() => directories.cleanup());

/** A greeting at `local`, `minute` minutes into the day, and, when `stopped`, the person stopping it three seconds on. */
function greeting(local: string, minute: number, stopped: boolean): SensorDecisionLine[] {
  const at = Date.UTC(2026, 11, 3, 0, minute);
  const line: SensorDecisionLine = {
    at: new Date(at).toISOString(),
    local,
    kind: "presence.entered",
    source: "device:cam0",
    mode: "shadow",
    p: 0.88,
    action: "react",
    outcome: "started",
    features: {},
  };
  return stopped ? [line, { ...line, at: new Date(at + 3_000).toISOString(), outcome: "dismissed" }] : [line];
}

/** A data directory whose device folder logged mornings that were mostly stopped. */
function loggedMornings(): { readonly dataDirectory: string; readonly folder: string } {
  const dataDirectory = directories.create();
  const folder = deviceDirectoryOf({ dataDirectory }, {});
  mkdirSync(folder, { recursive: true });
  const lines = Array.from({ length: 10 }, (_, index) => greeting("07:30", index * 10, index > 0)).flat();
  writeFileSync(join(folder, DEVICE_DECISIONS_FILE), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  return { dataDirectory, folder };
}

describe("tavi sensor review", () => {
  it("parses review with one of --accept or --reset", () => {
    expect(parseArgs(["sensor", "review", "--accept", "2"])).toEqual({ command: "sensor", sensor: { action: "review", accept: 2 } });
    expect(parseArgs(["sensor", "review", "--reset", "all", "--format", "json"])).toMatchObject({
      command: "sensor",
      sensor: { action: "review", reset: "all", format: "json" },
    });
    expect(() => parseArgs(["sensor", "review", "--accept", "1", "--reset", "1"])).toThrow(/one at a time/);
    expect(() => parseArgs(["sensor", "review", "--accept", "0"])).toThrow(/number or all/);
    expect(() => parseArgs(["sensor", "learn"])).toThrow(/Unknown sensor action/);
    expect(parseArgs(["sensor", "report", "os.focus", "on"])).toEqual({
      command: "sensor",
      sensor: { action: "report", kind: "os.focus", on: true },
    });
    expect(parseArgs(["sensor", "report", "os.mic", "off"])).toMatchObject({ sensor: { kind: "os.mic", on: false } });
    expect(() => parseArgs(["sensor", "report", "os.idle", "on"])).toThrow(/takes one of os.focus, os.mic, os.meeting/);
    expect(() => parseArgs(["sensor", "report", "os.focus", "maybe"])).toThrow(/on or off/);
    expect(() => parseArgs(["sensor", "report", "os.focus"])).toThrow(/needs a kind and on or off/);
    expect(() => parseArgs(["sensor", "report", "os.focus", "on", "--accept", "1"])).toThrow(/does not accept --accept/);
  });

  it("says when nothing is learned yet", async () => {
    const io = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory: directories.create() }, io.io)).toBe(EXIT.ok);
    expect(io.out()).toContain("Nothing learned yet.");
  });

  it("learns from the log, lists it in words, and accepts and resets it", async () => {
    const { dataDirectory, folder } = loggedMornings();
    const learned = await relearn(folder, new Date("2026-12-03T12:00:00.000Z"));
    expect(learned.promoted).toBe(true);
    expect(learned.candidate.falseInterrupts).toBeLessThanOrEqual(learned.current.falseInterrupts);
    if (process.platform !== "win32") expect(statSync(join(folder, DEVICE_LEARNED_FILE)).mode & 0o777).toBe(0o600);

    const listed = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory }, listed.io)).toBe(EXIT.ok);
    expect(listed.out()).toContain("1. Greets you less often before 09:00 (from 10 times, 10% let stand)");

    expect(await sensorCliCommand({ action: "review", dataDirectory, accept: 1 }, capture().io)).toBe(EXIT.ok);
    expect((await readLearned(folder)).accepted).toEqual(["presence.entered@early"]);
    // An accepted lesson is kept as it is when the owner learns again.
    const kept = (await readLearned(folder)).shifts;
    await relearn(folder, new Date("2026-12-03T13:00:00.000Z"));
    expect((await readLearned(folder)).shifts).toEqual(kept);

    const reset = capture();
    expect(
      await sensorCliCommand(
        { action: "review", dataDirectory, reset: "all", format: "json" },
        reset.io,
        () => new Date("2026-12-04T00:00:00.000Z"),
      ),
    ).toBe(EXIT.ok);
    expect(JSON.parse(reset.out())).toMatchObject({ statements: [] });
    expect(await readLearned(folder)).toMatchObject({
      shifts: [],
      accepted: [],
      resets: { "presence.entered@early": "2026-12-04T00:00:00.000Z" },
    });
    // Reset: what happened before is not learned again.
    await relearn(folder, new Date("2026-12-04T01:00:00.000Z"));
    expect((await readLearned(folder)).shifts).toEqual([]);

    const missing = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory, accept: 3 }, missing.io)).toBe(EXIT.usage);
    expect(missing.err()).toContain("there is no statement 3");
  });

  it("gives the owner the prior moved by what it learned, and reads the file again once it changes", async () => {
    const { folder } = loggedMornings();
    let monotonic = 0;
    const weights = learnedWeights(folder, { now: () => new Date("2026-12-03T12:00:00.000Z"), monotonicMs: () => monotonic });
    const { PRIOR_WEIGHTS } = await import("@tavi/sensors");
    const prior = PRIOR_WEIGHTS.bias["presence.entered"] ?? 0;
    // The first call starts learning in the background; a later one reads what it wrote.
    await weights(7);
    for (let tries = 0; tries < 50 && (await readLearned(folder)).shifts.length === 0; tries += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    monotonic += 1_000;
    expect((await weights(7)).bias["presence.entered"]).toBeLessThan(prior);
    expect((await weights(12)).bias["presence.entered"]).toBe(prior);
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), JSON.stringify({ version: 1, shifts: [], accepted: [], resets: {} }));
    expect((await weights(7)).bias["presence.entered"]).toBe(prior);
    expect(readFileSync(join(folder, DEVICE_LEARNED_FILE), "utf8")).not.toContain("cam0");
  });
});
