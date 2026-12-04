import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  busyHour,
  DISPLAY_TARGETS,
  EVAL_PANEL,
  type DisplayUnderTest,
  inputCases,
  parseTurnsFile,
  replayTurn,
  resync,
  summarize,
} from "../evals/display/eval.js";
import { createDisplayHub, screenPrivacy, withholdPrivate } from "../apps/cli/src/features/device/display-hub.js";
import { createDisplayInputGate } from "../apps/cli/src/features/device/display-input.js";

/**
 * The display eval (evals/display), against the owner's source. Short in the ordinary suite (ten minutes of the busy
 * line); `DISPLAY_EVAL=full` runs the hour and writes its summary to `evals/display/results/last-run.json`.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const file = parseTurnsFile(JSON.parse(readFileSync(join(root, "evals", "display", "turns.json"), "utf8")));
const under: DisplayUnderTest = { createDisplayHub, screenPrivacy, withholdPrivate, createDisplayInputGate };
const full = process.env["DISPLAY_EVAL"] === "full";

describe("the display eval", () => {
  it("sends nothing private to a screen that may not show it, and keeps nothing once someone comes in", () => {
    const scores = file.turns.map((turn) => replayTurn(under, turn));
    expect(scores.filter((score) => score.leaks.length > 0 || score.lingering.length > 0)).toEqual([]);
    expect(scores.length).toBeGreaterThanOrEqual(8);
  });

  it("sees every turn's private text reach a screen at the device while no one else is there", () => {
    // A secret that never reaches any screen would pass the leak check for nothing.
    for (const turn of file.turns) {
      const shown: string[] = [];
      let clock = 0;
      const hub = createDisplayHub({ epoch: turn.id, now: () => clock, privacy: screenPrivacy(() => false) });
      hub.attach({
        id: "socket:local",
        trust: "local",
        capabilities: EVAL_PANEL,
        send: (frame) => shown.push(JSON.stringify(frame)),
        close: () => undefined,
      });
      for (const step of turn.steps)
        if ("event" in step) {
          clock = step.event.atMs;
          hub.dispatch(step.event);
        }
      const sent = shown.join("\n");
      expect({ turn: turn.id, missing: turn.secrets.filter((secret) => !sent.includes(secret)) }).toEqual({ turn: turn.id, missing: [] });
    }
  });

  it("answers each touch as written, and decides the approval once", async () => {
    const { cases, decided } = await inputCases(under);
    expect(cases.map((one) => ({ name: one.name, got: one.got }))).toEqual(cases.map((one) => ({ name: one.name, got: one.expected })));
    expect(decided).toBe(1);
  });

  it("gives a screen that dropped the scene as it is now", () => {
    const score = resync(under);
    expect(score).toMatchObject({ matched: true, caption: "Shall I open it?", cards: ["Open it?"] });
    expect(score.rev).toBe(score.ownerRev);
  });

  it("keeps a busy serial line within its bytes a second", () => {
    const busy = busyHour(under, full ? 3_600 : 600);
    expect(busy.frames).toBeGreaterThan(1_000);
    expect(busy.busiestSecondBytes).toBeLessThanOrEqual(DISPLAY_TARGETS.busySecondBytes);
  }, 60_000);

  it.runIf(full)(
    "writes the full run's summary",
    async () => {
      const summary = summarize(
        file.turns.map((turn) => replayTurn(under, turn)),
        await inputCases(under),
        resync(under),
        busyHour(under, 3_600),
      );
      const results = join(root, "evals", "display", "results");
      mkdirSync(results, { recursive: true });
      writeFileSync(join(results, "last-run.json"), `${JSON.stringify(summary, null, 2)}\n`);
      expect(summary.pass).toBe(true);
    },
    300_000,
  );
});
