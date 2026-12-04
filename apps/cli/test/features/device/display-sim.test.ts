import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { CLIENT_PROTOCOL_VERSION } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { SIMULATED_SCREEN_CAPABILITIES, screenLine, touchOf } from "../../../src/features/device/display-sim.js";
import { readSimulatorScript } from "../../../src/features/device/simulator.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

const at = {
  protocolVersion: CLIENT_PROTOCOL_VERSION,
  epoch: "e",
  sequence: 1,
  runId: "r",
  attemptId: "a",
  at: "2026-12-04T00:00:00.000Z",
} as const;

describe("the simulated screen", () => {
  it("writes each frame it is sent as a transcript line", () => {
    expect(
      screenLine({
        ...at,
        kind: "display.caption",
        caption: { rev: 2, speaker: "person", text: "hi", lang: "en", final: false, ttlMs: 900 },
      }),
    ).toBe('[screen] person (so far): "hi"');
    expect(screenLine({ ...at, kind: "display.status", status: { rev: 3, muted: true, quiet: false, timer: { endsInMs: 59_600 } } })).toBe(
      "[screen] marks: muted, timer 60 s",
    );
    expect(screenLine({ ...at, kind: "display.clear", clear: { rev: 4, what: "card", cardId: "a-1" } })).toBe("[screen] cleared card");
    // A cue the sidecar's watch is told, with no rev, is no screen's.
    expect(screenLine({ ...at, kind: "device.cue", cue: { lifecycle: "idle", affect: { expression: "neutral" } }, expressive: true })).toBe(
      undefined,
    );
  });

  it("is a screen of each kind the command line names, and is touched by touch:wake and touch:stop only", () => {
    expect(SIMULATED_SCREEN_CAPABILITIES.mono.text.scripts).toEqual(["latin"]);
    expect(SIMULATED_SCREEN_CAPABILITIES.eink.update).toBe("slow");
    expect([touchOf("touch:wake"), touchOf("touch:stop"), touchOf("touch:dance"), touchOf("wake")]).toEqual([
      "wake",
      "stop",
      undefined,
      undefined,
    ]);
  });

  it("refuses a script's touch that says more than the touch", () => {
    const directory = directories.create();
    const script = join(directory, "script.json");
    const isUtterance = (name: string) => name.endsWith(".wav") || touchOf(name) !== undefined;
    writeFileSync(script, JSON.stringify([{ say: "touch:wake" }]));
    expect(readSimulatorScript(script, isUtterance)).toEqual([{ say: "touch:wake" }]);
    writeFileSync(script, JSON.stringify([{ say: "touch:wake", lang: "bg" }]));
    expect(() => readSimulatorScript(script, isUtterance)).toThrow(/a touch on the screen, which takes nothing more/);
  });
});
