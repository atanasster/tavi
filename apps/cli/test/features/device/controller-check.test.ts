import { createServer } from "node:net";

import { type ControllerMotionFrame, encodeMotionFrame, motionLineReader } from "@tavi/contracts";

import { delay, socketEndpoint, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { checkController, controllerReportText } from "../../../src/features/device/controller-check.js";
import { SIMULATED_LIMITS, startSimulatedController, type SimulatedControllerOptions } from "../../../src/features/device/motion-sim.js";

const directories = temporaryDirectories();
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  directories.cleanup();
});

async function controller(options: Partial<SimulatedControllerOptions> = {}) {
  const started = await startSimulatedController({ socketPath: socketEndpoint(directories.create(), "c.sock"), ...options });
  cleanups.push(() => started.close());
  return started;
}

/** The bounds widened for a shared, loaded test machine: the defaults are for a board on native USB. */
const LOADED = { stopTargetMs: 500, deadmanSlackMs: 250 } as const;

const resultsOf = (checks: readonly { readonly name: string; readonly result: string }[]) =>
  Object.fromEntries(checks.map((check) => [check.name, check.result]));

describe("tavi device check-controller", () => {
  it("passes a version 3 controller that keeps the protocol, and measures what the owner relies on", async () => {
    const simulated = await controller();
    const said: string[] = [];
    const report = await checkController(simulated.socketPath, { ...LOADED, say: (line) => said.push(line) });
    expect(resultsOf(report.checks)).toEqual({
      handshake: "pass",
      beat: "pass",
      stop: "pass",
      garbage: "pass",
      retarget: "pass",
      deadman: "pass",
      reboot: "skipped",
    });
    expect(report.ok).toBe(true);
    expect(report.controller).toMatchObject({ version: 3, deadmanMs: 300, limits: { panDeg: 90 } });
    // The deadman is timed: about what the controller names, never sooner.
    const deadman = report.checks.find((check) => check.name === "deadman");
    expect(deadman?.ms).toBeGreaterThanOrEqual(290);
    expect(deadman?.ms).toBeLessThanOrEqual(300 + LOADED.deadmanSlackMs);
    // Timed by its telemetry: the simulated board says when its motors stop moving.
    expect(deadman?.detail).toContain("by its telemetry");
    expect(said).toContain("timing the deadman: the owner falls silent");
    const text = controllerReportText(report);
    expect(text).toContain("version 3; limits pan ±90°, tilt ±30°, turn ±180°, move ±100 cm; deadman 300 ms");
    expect(text).toMatch(/ok {3}stop: answered in [\d.]+ ms/);
    expect(text.split("\n").at(-1)).toBe("It conforms.");
  });

  it("asks for a reset mid-goal, and passes a controller that forgets the goal and says hello again", async () => {
    const simulated = await controller();
    const report = await checkController(simulated.socketPath, {
      ...LOADED,
      rebootWithinMs: 2_000,
      say: (line) => {
        if (line.startsWith("press the board's reset button")) setTimeout(() => simulated.restart(), 100);
      },
    });
    expect(report.checks.find((check) => check.name === "reboot")).toMatchObject({ result: "pass" });
    // Nobody pressed it: it fails, saying so.
    const untouched = await controller();
    const missed = await checkController(untouched.socketPath, { ...LOADED, rebootWithinMs: 300 });
    expect(missed.checks.find((check) => check.name === "reboot")).toMatchObject({
      result: "fail",
      detail: expect.stringContaining("no hello"),
    });
    expect(missed.ok).toBe(false);
  });

  it("fails a version 3 controller with wheels whose deadman is too long, and a frozen one, and skips what an older one lacks", async () => {
    const slow = await controller({ deadmanMs: 800 });
    const tooLong = await checkController(slow.socketPath);
    expect(tooLong.checks.find((check) => check.name === "handshake")).toMatchObject({
      result: "fail",
      detail: expect.stringContaining("at most 500 ms"),
    });
    const older = await controller({ version: 2 });
    const old = await checkController(older.socketPath, LOADED);
    // Its goals take no durationMs, so one ends before its one-second deadman can be timed: said, not guessed.
    expect(resultsOf(old.checks)).toMatchObject({ handshake: "pass", beat: "skipped", stop: "pass", deadman: "skipped" });
    const frozen = await controller();
    const report = await checkController(frozen.socketPath, {
      answerMs: 300,
      say: (line) => {
        if (line === "timing a stop") frozen.freeze();
      },
    });
    expect(report.checks.find((check) => check.name === "stop")).toMatchObject({ result: "fail" });
    expect(report.ok).toBe(false);
    expect(controllerReportText(report).split("\n").at(-1)).toBe("It does not conform: see FAIL above.");
  }, 30_000);

  it("fails one across the network whose deadman was not seen to work, and moves nothing when it may not begin", async () => {
    const head = { ...SIMULATED_LIMITS, turnDeg: 0, moveCm: 0 };
    const across = async (options: Partial<SimulatedControllerOptions>) => {
      const { checks, ok } = await checkController((await controller(options)).socketPath, { ...LOADED, networked: true });
      return { ok, failed: checks.filter(({ result }) => result === "fail").map(({ name, detail }) => `${name}: ${detail}`) };
    };
    expect((await across({ limits: head })).ok).toBe(true);
    // At this computer, a head may name what it likes.
    const long = { limits: head, deadmanMs: 800 };
    expect((await checkController((await controller(long)).socketPath, LOADED)).ok).toBe(true);
    expect(await across(long)).toEqual({ ok: false, failed: [expect.stringContaining("800 ms: at most 500 ms")] });
    // It keeps a second whatever it names, and its goals end before that.
    expect(await across({ version: 2 })).toEqual({
      ok: false,
      failed: [
        expect.stringContaining("takes version 3 or later"),
        expect.stringMatching(/^deadman: .*before the deadman could be timed/u),
      ],
    });

    const { socketPath } = await controller();
    const barred = await checkController(socketPath, {
      deadmanSlackMs: LOADED.deadmanSlackMs,
      networked: true,
      begins: async () => ({ barred: "nobody notes it" }),
    });
    expect(barred).toMatchObject({ ok: false, checks: [{ name: "handshake", result: "fail", detail: "nobody notes it" }] });
    // Nothing stops at once, whatever it says of itself, and nothing on a network may take longer than half a second.
    for (const [stopMs, atMost] of [
      [0, 0],
      [9_000, 500],
    ] as const) {
      const again = await controller();
      const { checks } = await checkController(again.socketPath, {
        deadmanSlackMs: LOADED.deadmanSlackMs,
        networked: true,

        begins: async () => ({ stopMs }),
      });
      expect(checks.find(({ name }) => name === "stop")).toMatchObject({
        result: atMost === 0 ? "fail" : "pass",
        detail: expect.stringContaining(`at most ${String(atMost)} ms, by what it says of itself`) as string,
      });
    }
  }, 60_000);

  it("opens the line again when a reset drops it, as a native-USB board's does, and says hello again", async () => {
    const socketPath = socketEndpoint(directories.create(), "c.sock");
    let simulated = await startSimulatedController({ socketPath });
    cleanups.push(() => simulated.close());
    const report = await checkController(socketPath, {
      ...LOADED,
      rebootWithinMs: 3_000,
      say: (line) => {
        if (!line.startsWith("press the board's reset button")) return;
        void simulated.close().then(async () => {
          await delay(300);
          simulated = await startSimulatedController({ socketPath });
        });
      },
    });
    expect(report.checks.find((check) => check.name === "reboot")).toMatchObject({ result: "pass" });
    expect(report.checks.filter((check) => check.name === "handshake")).toHaveLength(1);
  });

  it("fails a board that takes garbage, keeps a goal it was told to replace, and runs on when the owner falls silent", async () => {
    const socketPath = socketEndpoint(directories.create(), "bad.sock");
    const server = createServer((socket) => {
      let seq = 0;
      const say = (frame: ControllerMotionFrame) => {
        seq += 1;
        socket.write(`${encodeMotionFrame(seq, frame)}\n`);
      };
      const timers: ReturnType<typeof setTimeout>[] = [];
      socket.on("close", () => {
        for (const timer of timers) clearTimeout(timer);
      });
      socket.on(
        "data",
        motionLineReader((line) => {
          // It reads no checksum and refuses nothing: whatever parses is done.
          const match = /^\d+ \d+ ([a-z]+) (\{.*\})\*/.exec(line);
          if (match === null) return;
          const fields = JSON.parse(match[2] as string) as { n?: number; goal?: { goalId: string } };
          if (match[1] === "hello") say({ type: "hello", version: 3, limits: SIMULATED_LIMITS, deadmanMs: 300 });
          else if (match[1] === "beat" && fields.n !== undefined) say({ type: "beat", n: fields.n });
          else if (match[1] === "stop") for (const timer of timers.splice(0)) clearTimeout(timer);
          else if (match[1] === "goal" && fields.goal !== undefined) {
            const { goalId } = fields.goal;
            // Every goal runs its course, whatever comes after it, stopped only by a stop.
            timers.push(setTimeout(() => say({ type: "status", goalId, outcome: "done" }), 600));
          }
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const report = await checkController(socketPath, { ...LOADED, answerMs: 1_000 });
    expect(resultsOf(report.checks)).toMatchObject({ handshake: "pass", garbage: "fail", retarget: "fail", deadman: "fail" });
    expect(report.checks.find((check) => check.name === "stop")).toMatchObject({ result: "fail" });
  }, 30_000);

  it("fails a path where no controller answers", async () => {
    const silent = await controller({ bootMs: 60_000 });
    const report = await checkController(silent.socketPath);
    expect(report).toMatchObject({ ok: false, checks: [{ name: "handshake", result: "fail" }] });
    expect(report.controller).toBeUndefined();
  });
});
