import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEVICE_DECISIONS_FILE,
  DEVICE_DECISIONS_MAX_BYTES,
  decisionWords,
  deviceDecisionsLog,
  readDeviceDecisions,
  type SensorDecisionLine,
} from "../../../src/features/device/decisions.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

const line = (more: Partial<SensorDecisionLine> = {}): SensorDecisionLine => ({
  at: "2026-12-03T14:02:00.000Z",
  local: "14:02",
  kind: "presence.entered",
  source: "device:cam0",
  mode: "on",
  p: 0.88,
  action: "react",
  outcome: "started",
  features: { night: 0 },
  ...more,
});

describe("the device's sensor decision log", () => {
  it("moves a full log aside once, and keeps writing", async () => {
    const directory = directories.create();
    const path = join(directory, DEVICE_DECISIONS_FILE);
    writeFileSync(path, `${"x".repeat(DEVICE_DECISIONS_MAX_BYTES)}\n`, { mode: 0o600 });
    const log = deviceDecisionsLog(directory);
    log(line());
    await waitFor(() => existsSync(`${path}.1`) && existsSync(path) && readFileSync(path, "utf8").includes("presence.entered"));
    expect(statSync(`${path}.1`).size).toBe(DEVICE_DECISIONS_MAX_BYTES + 1);
    expect(await readDeviceDecisions(directory, 10)).toEqual([line()]);
  });

  it("reads the newest decisions, skipping a line cut short, and says them in words", async () => {
    const directory = directories.create();
    writeFileSync(
      join(directory, DEVICE_DECISIONS_FILE),
      [
        JSON.stringify(line()),
        '{"cut',
        JSON.stringify(line({ local: "14:09", rule: "debounced", action: "ignore", outcome: "ignored" })),
      ].join("\n"),
    );
    const decisions = await readDeviceDecisions(directory, 10);
    expect(decisions.map(decisionWords)).toEqual(["14:02 someone arrived: greeted", "14:09 someone arrived: too soon after the last one"]);
    expect(decisionWords(line({ mode: "shadow", action: "defer", outcome: "effect", kind: "audio.event" }))).toBe(
      "14:02 a sound: said so at once (the model would wait until you are free)",
    );
    // Acted on though a lesson alone would have let it pass.
    expect(decisionWords(line({ action: "ignore", explored: true }))).toBe(
      "14:02 someone arrived: greeted (checking you still want it stopped)",
    );
    expect(await readDeviceDecisions(directories.create(), 10)).toEqual([]);
  });
});
