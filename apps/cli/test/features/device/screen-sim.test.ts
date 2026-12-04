import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { checkDisplay } from "../../../src/features/device/display-check.js";
import { SIMULATED_SCREEN_CAPABILITIES } from "../../../src/features/device/display-sim.js";
import { createMotionLink, type MotionScreen } from "../../../src/features/device/motion.js";
import { type SimulatedController, startSimulatedController } from "../../../src/features/device/motion-sim.js";

const directories = temporaryDirectories();
const controllers: SimulatedController[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.close();
  directories.cleanup();
});

async function board(options: {
  readonly touch?: boolean;
  readonly screenOnly?: boolean;
  readonly screen?: keyof typeof SIMULATED_SCREEN_CAPABILITIES;
}) {
  const said: string[] = [];
  const controller = await startSimulatedController({
    socketPath: join(directories.create(), "board.sock"),
    display: SIMULATED_SCREEN_CAPABILITIES[options.screen ?? "panel"],
    screenOnly: options.screenOnly ?? true,
    ...(options.touch === undefined ? {} : { touch: options.touch }),
    log: (line) => said.push(line),
  });
  controllers.push(controller);
  return { controller, said };
}

const resultOf = (report: Awaited<ReturnType<typeof checkDisplay>>) =>
  Object.fromEntries(report.checks.map((check) => [check.name, check.result]));

describe("the simulated board's screen", () => {
  it("passes check-display with a person at it, as a screen that keeps every rule", async () => {
    const { controller, said } = await board({ touch: true });
    const report = await checkDisplay(controller.socketPath, { touchMs: 6_000, answerMs: 1_000 });
    expect(resultOf(report)).toEqual({
      handshake: "pass",
      scene: "pass",
      stale: "pass",
      arming: "pass",
      hold: "pass",
      rev: "pass",
      expiry: "pass",
      silence: "pass",
      reconnect: "pass",
    });
    expect(said).toContain('[screen] approval card "Hold to accept" (hold to confirm)');
    expect(said).toContain("[screen] dropped a frame at rev 2, already past it");
    expect(said).toContain('[screen] card "Gone in two seconds" ran out');
    expect(said).toContain("[screen] lost the owner: shown as disconnected");
  }, 60_000);

  it("skips what a person must show when no one is at it, and fails none of it", async () => {
    const { controller } = await board({});
    const report = await checkDisplay(controller.socketPath, { touchMs: 500, answerMs: 500 });
    const results = resultOf(report);
    expect(results).toMatchObject({ handshake: "pass", scene: "pass", arming: "skipped", hold: "skipped" });
    expect(Object.values(results)).not.toContain("fail");
  }, 60_000);

  it("is a head and a screen on one line unless it is a screen only: its hello names limits beside the screen", async () => {
    const { controller } = await board({ screenOnly: false });
    expect(controller.version).toBe(4);
    const screens: (MotionScreen | undefined)[] = [];
    const link = createMotionLink(controller.socketPath, { onScreen: (screen) => screens.push(screen) });
    try {
      await link.open();
      await expect.poll(() => screens.length).toBe(1);
      expect(link.moves).toBe(true);
      expect(screens[0]?.capabilities).toEqual(SIMULATED_SCREEN_CAPABILITIES.panel);
    } finally {
      await link.close();
    }
  }, 20_000);
});
