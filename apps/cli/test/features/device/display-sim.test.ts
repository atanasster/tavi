import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { CLIENT_PROTOCOL_VERSION, type ClientEvent } from "@tavi/contracts";
import type { IpcClient } from "@tavi/runtime";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  attachSimulatedScreen,
  faceLine,
  SIMULATED_SCREEN_CAPABILITIES,
  screenLine,
  touchOf,
} from "../../../src/features/device/display-sim.js";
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

  it("writes the face a state and a mood head for, from the reference face, with where it attends", () => {
    expect(faceLine({ lifecycle: "listening", affect: { expression: "neutral" } }, undefined)).toBe(
      "[face] listening, neutral: eyeOpen 95, eyeWidth 50, eyeHeight 68, eyeRound 60, lidSlope 0, lidRaise 0, gazeX 0, gazeY 0, browHeight 15, browAngle 0, mouthCurve 10, mouthWidth 40, mouthOpen 0, tilt 0, squash 0, energy 50",
    );
    expect(faceLine({ lifecycle: "idle", affect: { expression: "sad" } }, { azimuthDeg: 90, weight: 1 })).toMatch(
      /^\[face\] idle, sad: .*gazeX 100, .*mouthCurve -\d+/,
    );
  });

  it("writes a face line with the attention it was last sent, as the state changes, and only on a screen that draws the face", async () => {
    const run = async (screen: "panel" | "mono") => {
      let deliver: Parameters<IpcClient["onEvent"]>[0] | undefined;
      const client: Pick<IpcClient, "onEvent" | "request"> = {
        onEvent: (listener) => {
          deliver = listener;
          return () => undefined;
        },
        request: async (_command, _payload, _requestId, options) => {
          const response = { ok: true, result: { subscriptionId: "s1" } };
          options?.onResponse?.(response);
          return response;
        },
      };
      const lines: string[] = [];
      await attachSimulatedScreen(
        client,
        SIMULATED_SCREEN_CAPABILITIES[screen],
        (line) => lines.push(line),
        (name) => name,
      );
      const send = (event: ClientEvent) => deliver?.({ subscriptionId: "s1", event });
      const cue = (lifecycle: "idle" | "listening", rev: number): ClientEvent => ({
        ...at,
        kind: "device.cue",
        rev,
        cue: { lifecycle, affect: { expression: "neutral" } },
        expressive: true,
      });
      send({ ...at, kind: "display.attend", rev: 1, gaze: { azimuthDeg: 45, weight: 1 } });
      send(cue("listening", 2));
      send(cue("listening", 3));
      send({ ...at, kind: "display.attend", rev: 4, gaze: { azimuthDeg: -45, weight: 1 } });
      send(cue("idle", 5));
      return lines.filter((line) => line.startsWith("[face]"));
    };
    const faces = await run("panel");
    expect(faces).toHaveLength(2);
    expect(faces[0]).toMatch(/^\[face\] listening, neutral: .*gazeX 100,/);
    expect(faces[1]).toMatch(/^\[face\] idle, neutral: .*gazeX -100,/);
    expect(await run("mono")).toEqual([]);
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
