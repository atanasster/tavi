import { TaviError } from "@tavi/contracts";
import { socketEndpoint, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { deviceBodies } from "../../../src/features/device/bodies.js";
import { STOPPED_LATE } from "../../../src/features/device/calls.js";
import { createMotionLink, type MotionLink } from "../../../src/features/device/motion.js";
import { startSimulatedController } from "../../../src/features/device/motion-sim.js";

const directories = temporaryDirectories({ prefix: "tavi-bodies-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

describe("the motors of the devices served by name", () => {
  async function head(options: { readonly msPer?: number; readonly idleMs?: number; readonly shared?: MotionLink } = {}) {
    const path = socketEndpoint(directories.create(), "m");
    const said: string[] = [];
    const logged: object[] = [];
    const lifted: string[] = [];
    const controller = await startSimulatedController({ socketPath: path, msPer: options.msPer ?? 1, log: (line) => said.push(line) });
    const bodies = deviceBodies({
      sharedLink: () => options.shared,
      onPickup: (deviceId) => lifted.push(deviceId),
      log: (message, fields) => logged.push({ message, ...fields }),
      ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
    });
    running.push(controller.close, bodies.close);
    const at = { deviceId: "desk", path };
    return { path, controller, bodies, at, said, lifted, logged };
  }

  it("point a head, and say how that ended", async () => {
    const { bodies, at } = await head();
    expect(await bodies.lookAt(at, { panDeg: 20, tiltDeg: 0 })).toEqual({ how: "ended", outcome: "done", verified: "measured" });
    expect(await bodies.lookAt(at, { panDeg: 180, tiltDeg: 0 })).toEqual({ how: "ended", outcome: "limit" });
  });

  it("stop within the deadman when whoever asked is stopped, or anybody has it stop", async () => {
    const { bodies, at, said } = await head({ msPer: 200 });
    const moves = () => said.filter((line) => line.includes("look")).length;
    const turn = new AbortController();
    const first = bodies.lookAt(at, { panDeg: 30, tiltDeg: 0 }, turn.signal);
    await waitFor(() => moves() === 1);
    const from = performance.now();
    turn.abort();
    expect(await first).toEqual({ how: "ended", outcome: "stopped" });
    expect(performance.now() - from).toBeLessThan(300);
    const second = bodies.lookAt(at, { panDeg: -30, tiltDeg: 0 });
    await waitFor(() => moves() > 1);
    bodies.stop("another", []);
    bodies.stop("desk", []);
    expect(await second).toEqual({ how: "ended", outcome: "stopped" });
  });

  it("are noted when they stop later than the device says it does, whoever told them to", async () => {
    const { bodies, at, said, logged } = await head({ msPer: 200 });
    const moves = () => said.filter((line) => line.includes("look")).length;
    const stopped = async (stopMs: number, stops: (turn: AbortController) => void) => {
      const [turn, from] = [new AbortController(), moves()];
      const moving = bodies.lookAt({ ...at, stopMs }, { panDeg: from % 2 === 0 ? 30 : -30, tiltDeg: 0 }, turn.signal);
      await waitFor(() => moves() > from);
      stops(turn);
      expect(await moving).toMatchObject({ outcome: "stopped" });
    };
    await stopped(60_000, (turn) => turn.abort());
    expect(logged).toEqual([]);
    await stopped(-1, (turn) => turn.abort());
    await stopped(-1, () => bodies.stop("desk", []));
    const late = { message: STOPPED_LATE, device: "desk", tool: "look_at", withinMs: -1, tookMs: expect.any(Number) };
    expect(logged).toEqual([late, late]);
    // Nothing went out: it was taken back while the line opened, and nothing moved on.
    const early = await head({ msPer: 200 });
    const turn = new AbortController();
    const never = early.bodies.lookAt({ ...early.at, stopMs: -1 }, { panDeg: 30, tiltDeg: 0 }, turn.signal);
    turn.abort();
    expect(await never).toMatchObject({ outcome: "stopped" });
    expect(early.logged).toEqual([]);
    // One that came to its end was told nothing.
    expect(await bodies.lookAt({ ...at, stopMs: -1 }, { panDeg: 0, tiltDeg: 0 })).toMatchObject({ how: "ended" });
    expect(logged).toHaveLength(2);
  });

  it("are noted when they never say that they stopped, however long they say it takes", async () => {
    const link = {
      open: async () => undefined,
      movedWithin: () => false,
      goal: async (_goal: unknown, { told }: Parameters<MotionLink["goal"]>[1]) => {
        told?.("sent");
        bodies.stop("desk", []);
        told?.("unanswered");
        return "stopped";
      },
      stop: () => true,
    };
    const { bodies, at, logged } = await head({ shared: link as unknown as MotionLink });
    await bodies.lookAt({ ...at, stopMs: 60_000 }, { panDeg: 5, tiltDeg: 0 });
    expect(logged).toEqual([{ message: STOPPED_LATE, device: "desk", tool: "look_at", withinMs: 60_000 }]);
  });

  it("tell of one that is lifted, which stops by itself", async () => {
    const { bodies, at, controller, said, lifted } = await head({ msPer: 200 });
    const moving = bodies.lookAt(at, { panDeg: 30, tiltDeg: 0 });
    await waitFor(() => said.some((line) => line.includes("look")));
    controller.pickup();
    expect(await moving).toMatchObject({ outcome: "stopped" });
    await waitFor(() => lifted.length > 0);
    expect(lifted).toEqual(["desk"]);
  });

  it("let go of a line that nothing moved on for a while, and open it again", async () => {
    const { bodies, at, path } = await head({ idleMs: 50 });
    await bodies.lookAt(at, { panDeg: 5, tiltDeg: 0 });
    // The controller is one end's at a time: another reaches it once it was let go.
    const other = createMotionLink(path);
    running.push(other.close);
    await waitFor(async () => {
      await other.open();
      return other.status().attached;
    });
    other.close();
    expect(await bodies.lookAt(at, { panDeg: 6, tiltDeg: 0 })).toMatchObject({ outcome: "done" });
  });

  it("are the owner's own where it holds the line itself, and that line stays", async () => {
    const { path, controller } = await head({ msPer: 40 });
    const own = createMotionLink(path);
    running.push(own.close);
    const { bodies } = await head({ shared: own });
    // Home moves it on that line, which no chat has moved it on by name yet: a stop reaches it all the same.
    const homes = own.goal({ goal: "look_at", panDeg: 40, tiltDeg: 0 }, { timeoutMs: 5_000 });
    await waitFor(() => own.movedWithin(0));
    const at = { deviceId: "desk", path };
    expect(await bodies.lookAt(at, { panDeg: 5, tiltDeg: 0 })).toEqual({ how: "refused", refused: "busy" });
    bodies.stop("desk", [path]);
    expect(await homes).toBe("stopped");
    await waitFor(() => !own.movedWithin(0));
    expect(await bodies.lookAt(at, { panDeg: 5, tiltDeg: 0 })).toMatchObject({ outcome: "done" });
    bodies.close();
    expect(own.status().attached).toBe(true);
    expect(controller.version).toBe(3);
  });

  it("answer what a controller refused, or was never sent, as what it is: nothing moved", async () => {
    for (const notMoved of ["refused", "busy"] as const) {
      const failing = new TaviError("UNAVAILABLE", "it did not", { details: { notMoved } });
      const link = { open: async () => undefined, movedWithin: () => false, goal: async () => await Promise.reject(failing) };
      const { bodies, at } = await head({ shared: link as unknown as MotionLink });
      expect(await bodies.lookAt(at, { panDeg: 5, tiltDeg: 0 })).toEqual({ how: "refused", refused: notMoved });
    }
  });

  it("answer that nothing was done where no controller is there", async () => {
    const { bodies, at, controller } = await head();
    await controller.close();
    expect(await bodies.lookAt(at, { panDeg: 5, tiltDeg: 0 })).toEqual({ how: "away" });
  });
});
