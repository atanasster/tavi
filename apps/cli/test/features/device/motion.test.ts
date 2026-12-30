import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import {
  type DisplayCapabilities,
  type DisplayInput,
  encodeMotionFrame,
  motionChecksum,
  motionLineReader,
  MOTION_NO_LIMITS,
  MOTION_PROTOCOL_VERSION,
  SPEECH_MAX_LEVELS,
} from "@tavi/contracts";
import { delay, socketEndpoint, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  createMotionLink,
  withShapesFor,
  createTelemetryGate,
  type MotionLink,
  type MotionScreen,
  type MotionTelemetry,
} from "../../../src/features/device/motion.js";
import {
  SIMULATED_LIMITS,
  startSimulatedController,
  type SimulatedController,
  type SimulatedControllerOptions,
} from "../../../src/features/device/motion-sim.js";

const directories = temporaryDirectories();
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  directories.cleanup();
});

/** A simulated controller on a fresh socket, and what it said. */
async function controller(options: Partial<SimulatedControllerOptions> = {}): Promise<SimulatedController & { readonly said: string[] }> {
  const said: string[] = [];
  const started = await startSimulatedController({
    socketPath: socketEndpoint(directories.create(), "c.sock"),
    log: (line) => said.push(line),
    ...options,
  });
  cleanups.push(() => started.close());
  return { ...started, said };
}

function link(path: string): MotionLink {
  const made = createMotionLink(path);
  cleanups.push(() => made.close());
  return made;
}

type Say = (frame: Parameters<typeof encodeMotionFrame>[1], version: number) => void;

/** Listen on `path`, closing the server after the test. */
async function listenOn(server: Server, path: string): Promise<void> {
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
}

/** A board scripted line by line at `path`: `answer` is told each line the owner writes, and how to say a frame back. */
async function scriptedBoard(path: string, answer: (line: string, say: Say) => void): Promise<void> {
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    let seq = 0;
    const say: Say = (frame, version) => {
      seq += 1;
      socket.write(`${encodeMotionFrame(seq, frame, version)}\n`);
    };
    socket.on(
      "data",
      motionLineReader((line) => answer(line, say)),
    );
  });
  await listenOn(server, path);
}

/** A raw line to the controller: what it answers to each line written. */
async function raw(path: string) {
  const socket = createConnection(path);
  await new Promise<void>((resolve) => socket.once("connect", resolve));
  cleanups.push(() => void socket.destroy());
  const heard: string[] = [];
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => heard.push(...chunk.split("\n").filter((line) => line !== "")));
  return { heard, write: (line: string) => socket.write(`${line}\n`) };
}

describe("the motion link", () => {
  it("says hello, sends a goal and answers with how it ended", async () => {
    const simulated = await controller();
    const motion = link(simulated.socketPath);
    await expect(motion.goal({ goal: "turn", degrees: -90 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(motion.limits).toEqual({ panDeg: 90, tiltDeg: 30, turnDeg: 180, moveCm: 100 });
    await expect(motion.goal({ goal: "look_at", panDeg: 120, tiltDeg: 0 }, { timeoutMs: 5000 })).resolves.toBe("limit");
    expect(simulated.said).toEqual(["the owner said hello", "turn -90°", "turn -90°: done", "look at 120°, 0°", "look at 120°, 0°: limit"]);
  });

  it("agrees on version 3 with a controller that speaks it", async () => {
    const simulated = await controller({ version: 3 });
    const motion = link(simulated.socketPath);
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(motion.version).toBe(3);
  });

  it("says where to attend to a version 3 controller, the latest only, ten a second at most, and again after a reconnect", async () => {
    const socketPath = socketEndpoint(directories.create(), "c.sock");
    const said: string[] = [];
    const first = await startSimulatedController({ socketPath, version: 3, log: (line) => said.push(line) });
    const motion = createMotionLink(socketPath, {
      reflexesOf: async () => ({ faceVoice: true, stopOnPickup: true, expressive: false }),
      reconnectMs: 50,
    });
    cleanups.push(() => motion.close());
    await motion.open();
    await waitFor(() => said.some((line) => line.startsWith("reflexes")));
    for (const azimuthDeg of [-40, -30, -20, -10]) motion.attend({ azimuthDeg, weight: 1 });
    await waitFor(() => said.includes("attend -10° (weight 1)"));
    expect(said.filter((line) => line.startsWith("attend"))).toEqual(["attend -40° (weight 1)", "attend -10° (weight 1)"]);
    expect(said).toContain("facing the voice at -10°");
    await first.close();
    await waitFor(() => motion.limits === undefined);
    const again: string[] = [];
    const second = await startSimulatedController({ socketPath, version: 3, log: (line) => again.push(line) });
    cleanups.push(() => second.close());
    await waitFor(() => again.includes("attend -10° (weight 1)"));
    // Said once on the new line, though a send was due on the old one as it dropped.
    motion.attend({ azimuthDeg: 5, weight: 1 });
    motion.attend({ azimuthDeg: 6, weight: 1 });
    await second.close();
    await waitFor(() => motion.limits === undefined);
    const third: string[] = [];
    const last = await startSimulatedController({ socketPath, version: 3, log: (line) => third.push(line) });
    cleanups.push(() => last.close());
    await waitFor(() => third.includes("attend 6° (weight 1)"));
    await delay(250);
    expect(third.filter((line) => line.startsWith("attend"))).toEqual(["attend 6° (weight 1)"]);
  });

  it("beats a version 3 controller at a third of its deadman, numbered, and knows the round trip", async () => {
    const simulated = await controller({ version: 3, deadmanMs: 150 });
    const motion = link(simulated.socketPath);
    await motion.open();
    await waitFor(() => "roundTripMs" in motion.status());
    expect(motion.status()).toMatchObject({ attached: true, version: 3, deadmanMs: 150, lostFrames: 0 });
    // Beaten every 50 ms, inside its 150 ms deadman: a goal longer than it is not stopped for silence.
    await expect(motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 5000 })).resolves.toBe("done");
  });

  it("drops a version 3 controller that stops answering its beats, and fails its goals at once", async () => {
    const simulated = await controller({ version: 3, msPer: 1000 });
    const motion = link(simulated.socketPath);
    await motion.open();
    const going = motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 30_000 });
    await waitFor(() => simulated.said.includes("turn 90°"));
    simulated.freeze();
    const started = performance.now();
    await expect(going).rejects.toThrow("the motion controller stopped answering");
    expect(performance.now() - started).toBeLessThan(3000);
    expect(motion.status().attached).toBe(false);
  });

  it("beats a version 3 controller that names no deadman every 200 ms, numbered, and keeps one that answers every second beat", async () => {
    const path = socketEndpoint(directories.create(), "v3.sock");
    const beats: { readonly n: number; readonly atMs: number }[] = [];
    await scriptedBoard(path, (line, say) => {
      if (line.includes(" hello ")) say({ type: "hello", version: 3, limits: SIMULATED_LIMITS }, 1);
      const beat = /^3 \d+ beat \{"n":(\d+)\}/.exec(line);
      if (beat === null) return;
      const n = Number(beat[1]);
      beats.push({ n, atMs: performance.now() });
      // Every second beat answered: the answer covers the one skipped.
      if (n % 2 === 0) say({ type: "beat", n }, 3);
    });
    const motion = link(path);
    await motion.open();
    await delay(1500);
    expect(beats.map((beat) => beat.n).slice(0, 4)).toEqual([1, 2, 3, 4]);
    const gaps = beats.slice(1).map((beat, index) => beat.atMs - (beats[index]?.atMs ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThan(150);
    const status = motion.status();
    expect(status).toMatchObject({ attached: true, version: 3, roundTripMs: expect.any(Number) });
    expect(status).not.toHaveProperty("deadmanMs");
  });

  it("takes a version 4 screen that names no limits as moving nothing, and a touch on it fails no goal", async () => {
    const path = socketEndpoint(directories.create(), "v4.sock");
    const display: DisplayCapabilities = {
      catalog: ["face"],
      face: "procedural",
      width: 360,
      height: 360,
      shape: "round",
      color: "rgb565",
      update: "fast",
      pointer: "coarse",
      buttons: 0,
      text: { scripts: ["latin"], lines: 2, columns: 20 },
    };
    await scriptedBoard(path, (line, say) => {
      if (line.includes(" hello ")) say({ type: "hello", version: 4, display }, 1);
      const beat = /^4 \d+ beat \{"n":(\d+)\}/.exec(line);
      if (beat !== null) say({ type: "beat", n: Number(beat[1]) }, 4);
      const goal = /^4 \d+ goal .*"goalId":"([^"]+)"/.exec(line);
      if (goal === null) return;
      // A touch arrives while the goal runs; the goal still ends as the board says.
      say({ type: "input", input: { inputId: "i1", rev: 0, action: "wake" } }, 4);
      say({ type: "status", goalId: goal[1] as string, outcome: "limit" }, 4);
    });
    const motion = link(path);
    await motion.open();
    expect(motion.limits).toEqual(MOTION_NO_LIMITS);
    expect(motion.status()).toMatchObject({ attached: true, version: 4 });
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("limit");
  });

  it("makes a version 4 board's screen a sink: its scene written on the line, its touches handed on, its face sent the voice", async () => {
    const path = socketEndpoint(directories.create(), "screen.sock");
    const display: DisplayCapabilities = {
      catalog: ["face", "caption", "card.approval", "status"],
      face: "procedural",
      width: 240,
      height: 240,
      shape: "round",
      color: "rgb565",
      update: "fast",
      pointer: "coarse",
      buttons: 0,
      text: { scripts: ["latin"], lines: 2, columns: 20 },
      maxLine: 1024,
    };
    const heard: string[] = [];
    let board: Socket | undefined;
    const server = createServer((socket) => {
      board = socket;
      socket.setEncoding("utf8");
      socket.on(
        "data",
        motionLineReader((line) => {
          heard.push(line);
          if (line.includes(" hello ")) socket.write(`${encodeMotionFrame(1, { type: "hello", version: 4, display }, 1)}\n`);
        }, 1024),
      );
    });
    await listenOn(server, path);
    const screens: (MotionScreen | undefined)[] = [];
    const inputs: DisplayInput[] = [];
    const motion = createMotionLink(path, { onScreen: (screen) => screens.push(screen), onInput: (input) => inputs.push(input) });
    cleanups.push(() => motion.close());
    expect(motion.moves).toBeUndefined();
    await motion.open();
    // A screen and no limits: nothing to move, so no motion is offered for it.
    expect(motion.moves).toBe(false);
    expect(screens).toHaveLength(1);
    const screen = screens[0] as MotionScreen;
    expect(screen.capabilities).toEqual(display);
    expect(screen.lineBytes).toBe(1024 - 32);

    // The scene's own frames go on the line in version 4; the cue reaches it as a head's does, not again.
    expect(
      screen.send({
        type: "card",
        card: {
          rev: 2,
          cardId: "c1",
          slot: "approval",
          kind: "approval",
          title: "Open the door",
          confirm: "tap",
          armMs: 300,
          ttlMs: 60_000,
          tainted: false,
        },
      }),
    ).toBe(true);
    expect(screen.send({ type: "cue", rev: 3, cue: { lifecycle: "thinking", affect: { expression: "neutral" } }, expressive: true })).toBe(
      true,
    );
    await waitFor(() => heard.some((line) => line.startsWith("4 ") && line.includes(" card ") && line.includes('"title":"Open the door"')));
    expect(heard.some((line) => line.includes(" cue ") && line.includes('"rev":3'))).toBe(false);
    motion.cue({ lifecycle: "speaking", affect: { expression: "happy" }, gesture: { id: "g1", kind: "nod", intensity: 1 } });
    // A face moves with the voice, and nods, with no envelope: it is not a head that moves.
    motion.speech({ chunkId: "c0", frameMs: 50, levels: "3579", shapes: "ACDX", ageMs: 0 });
    await waitFor(() => heard.some((line) => line.includes(" speech ") && line.includes('"chunkId":"c0"')));
    expect(heard.some((line) => line.includes(" cue ") && line.includes('"kind":"nod"'))).toBe(true);
    // It said nothing of mouth shapes, so it is sent the levels alone.
    expect(heard.some((line) => line.includes('"shapes"'))).toBe(false);

    // A touch on it is handed to the owner's gate.
    board?.write(`${encodeMotionFrame(2, { type: "input", input: { inputId: "t1", rev: 2, action: "accept", cardId: "c1" } }, 4)}\n`);
    await waitFor(() => inputs.length === 1);
    expect(inputs[0]).toEqual({ inputId: "t1", rev: 2, action: "accept", cardId: "c1" });

    // The line goes: the screen with it.
    board?.destroy();
    await waitFor(() => screens.length === 2);
    expect(screens[1]).toBeUndefined();
    expect(screen.send({ type: "clear", clear: { rev: 4, what: "all" } })).toBe(false);
  });

  it("sends a line's face the mouth's shapes only when it draws them and they fit the line, and a head never", () => {
    const face = {
      catalog: ["face"],
      face: "procedural",
      width: 240,
      height: 240,
      shape: "round",
      color: "rgb565",
      update: "fast",
      pointer: "none",
      buttons: 0,
      text: { scripts: ["latin"], lines: 2, columns: 20 },
    } satisfies DisplayCapabilities;
    const track = { chunkId: "c0", frameMs: 50, levels: "3579", shapes: "ACDX", ageMs: 0 };
    const { shapes: _shapes, ...levels } = track;
    expect(withShapesFor({ ...face, mouthShapes: true }, track)).toEqual(track);
    expect(withShapesFor(face, track)).toEqual(levels);
    expect(withShapesFor(undefined, track)).toEqual(levels);
    const long = { ...track, levels: "5".repeat(400), shapes: "C".repeat(400) };
    const { shapes: _longShapes, ...longLevels } = long;
    expect(withShapesFor({ ...face, mouthShapes: true }, long)).toEqual(longLevels);
    expect(withShapesFor({ ...face, mouthShapes: true, maxLine: 1024 }, long)).toEqual(long);
  });

  it("holds a board that is a head and a screen as a head: its face's voice and gestures only while it may move", async () => {
    const path = socketEndpoint(directories.create(), "both.sock");
    const heard: string[] = [];
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on("error", () => {});
      socket.on(
        "data",
        motionLineReader((line) => {
          heard.push(line);
          if (line.includes(" hello "))
            socket.write(
              `${encodeMotionFrame(1, { type: "hello", version: 4, limits: SIMULATED_LIMITS, deadmanMs: 300, envelope: { panDeg: 20, tiltDeg: 10, speedDegS: 30 }, display: { catalog: ["face"], face: "procedural", width: 240, height: 240, shape: "round", color: "rgb565", update: "fast", pointer: "none", buttons: 0, text: { scripts: ["latin"], lines: 2, columns: 20 } } }, 1)}\n`,
            );
        }),
      );
    });
    await listenOn(server, path);
    const screens: (MotionScreen | undefined)[] = [];
    const motion = createMotionLink(path, { onScreen: (screen) => screens.push(screen) });
    cleanups.push(() => motion.close());
    await motion.open();
    expect(motion.version).toBe(4);
    expect(motion.moves).toBe(true);
    expect(screens).toHaveLength(1);
    // No reflexes read, so no expressive motion: a head's voice and gestures are not sent, though its screen draws a face.
    motion.speech({ chunkId: "c0", frameMs: 50, levels: "3579", ageMs: 0 });
    motion.cue({ lifecycle: "speaking", affect: { expression: "happy" }, gesture: { id: "g1", kind: "nod", intensity: 1 } });
    await delay(100);
    expect(heard.some((line) => line.includes(" speech "))).toBe(false);
    expect(heard.some((line) => line.includes('"kind":"nod"'))).toBe(false);
  });

  it("offers motion to a version 3 controller and names it no screen", async () => {
    const simulated = await controller();
    const screens: (MotionScreen | undefined)[] = [];
    const motion = createMotionLink(simulated.socketPath, { onScreen: (screen) => screens.push(screen) });
    cleanups.push(() => motion.close());
    await motion.open();
    expect(motion.moves).toBe(true);
    expect(motion.version).toBe(3);
    expect(screens).toEqual([]);
  });

  it("says nothing of a round trip or a deadman for a version 2 controller", async () => {
    const simulated = await controller({ version: 2 });
    const motion = link(simulated.socketPath);
    await motion.open();
    await delay(300);
    expect(motion.status()).toEqual({ attached: true, version: 2, lostFrames: 0 });
  });

  it("lets a version 3 head that declared an envelope move on its own inside the owner's cap, and holds it on the arbiter's word", async () => {
    const socketPath = socketEndpoint(directories.create(), "c.sock");
    const said: string[] = [];
    const first = await startSimulatedController({ socketPath, version: 3, log: (line) => said.push(line) });
    const motion = createMotionLink(socketPath, {
      reflexesOf: async () => ({ faceVoice: false, stopOnPickup: true, expressive: true }),
      reconnectMs: 50,
    });
    cleanups.push(() => motion.close());
    await motion.open();
    const within = "within ±20° pan, ±10° tilt, 30°/s";
    await waitFor(() => said.includes(`reflexes: faceVoice off, stopOnPickup on, expressive on ${within}`));
    motion.cue({ lifecycle: "thinking", affect: { expression: "neutral" }, gesture: { kind: "acknowledge", intensity: 0.5, id: "g1" } });
    await waitFor(() => said.includes("cue thinking -, acknowledge g1"));
    // Held (a stop, quiet hours): told so, and a gesture is not sent, though the levels are.
    motion.expressive(false);
    await waitFor(() => said.includes(`reflexes: faceVoice off, stopOnPickup on, expressive off ${within}`));
    motion.cue({ lifecycle: "speaking", affect: { expression: "neutral" }, gesture: { kind: "nod", intensity: 0.5, id: "g2" } });
    await waitFor(() => said.includes("cue speaking -"));
    expect(said.some((line) => line.includes("g2"))).toBe(false);
    // The levels are said again on a new line; the gesture already past is not.
    await first.close();
    await waitFor(() => motion.limits === undefined);
    const again: string[] = [];
    const second = await startSimulatedController({ socketPath, version: 3, log: (line) => again.push(line) });
    cleanups.push(() => second.close());
    await waitFor(() => again.includes("cue speaking -"));
    expect(again).toContain(`reflexes: faceVoice off, stopOnPickup on, expressive off ${within}`);
    expect(again.some((line) => line.includes("g1") || line.includes("g2"))).toBe(false);
  });

  it("never loses a hold or the latest levels on a busy line: both are written once it drains", async () => {
    // A head that answers hello, then stops reading for a while, as a busy board does.
    const path = socketEndpoint(directories.create(), "busy.sock");
    const heard: string[] = [];
    let held: Socket | undefined;
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on(
        "data",
        motionLineReader((line) => {
          heard.push(line);
          if (line.includes(" hello "))
            socket.write(
              `${encodeMotionFrame(1, { type: "hello", version: 3, limits: SIMULATED_LIMITS, envelope: { panDeg: 30, tiltDeg: 15, speedDegS: 60 } }, 1)}\n`,
            );
        }),
      );
      held = socket;
    });
    await listenOn(server, path);
    const motion = createMotionLink(path, { reflexesOf: async () => ({ faceVoice: false, stopOnPickup: true, expressive: true }) });
    cleanups.push(() => motion.close());
    await motion.open();
    await waitFor(() => heard.some((line) => line.includes(" reflex ")));
    held?.pause();
    // Fill the line until it refuses: alternate levels, each a frame.
    const lifecycles = ["thinking", "speaking"] as const;
    for (let index = 0; index < 20_000; index += 1)
      motion.cue({ lifecycle: lifecycles[index % 2] ?? "idle", affect: { expression: "neutral" } });
    motion.cue({ lifecycle: "listening", affect: { expression: "happy" } });
    motion.expressive(false);
    held?.resume();
    await waitFor(
      () =>
        heard
          .filter((line) => line.includes(" reflex "))
          .at(-1)
          ?.includes('"expressive":false') === true,
      10_000,
    );
    await waitFor(() => heard.some((line) => line.includes('"lifecycle":"listening","expression":"happy"')), 10_000);
  });

  it("moves the simulated head as a version 3 firmware would: toward the voice inside the owner's cap, then parked asleep", async () => {
    const simulated = await controller({ version: 3 });
    const poses: MotionTelemetry[] = [];
    const motion = createMotionLink(simulated.socketPath, {
      reflexesOf: async () => ({ faceVoice: false, stopOnPickup: true, expressive: true }),
      onTelemetry: (telemetry) => poses.push(telemetry),
    });
    cleanups.push(() => motion.close());
    await motion.open();
    await waitFor(() => simulated.said.some((line) => line.includes("expressive on")));
    motion.attend({ azimuthDeg: 60, weight: 1 });
    await waitFor(() => (poses.at(-1)?.panDeg ?? 0) >= 19.5, 5000);
    // Never past the owner's cap of 20°, though the voice was at 60° and the head's own envelope is 30°.
    expect(Math.max(...poses.map((pose) => pose.panDeg ?? 0))).toBeLessThanOrEqual(20);
    motion.cue({ lifecycle: "asleep", affect: { expression: "neutral" } });
    await waitFor(() => (poses.at(-1)?.tiltDeg ?? 0) <= -9.5 && Math.abs(poses.at(-1)?.panDeg ?? 99) <= 0.5, 5000);
  });

  it("keeps a version 3 head that declares no envelope still, and tells a version 2 one nothing of it", async () => {
    const reflexesOf = async () => ({ faceVoice: false, stopOnPickup: true, expressive: true });
    const still = await controller({ version: 3, envelope: null });
    const head = createMotionLink(still.socketPath, { reflexesOf });
    cleanups.push(() => head.close());
    await head.open();
    await waitFor(() => still.said.includes("reflexes: faceVoice off, stopOnPickup on, expressive off"));
    head.cue({ lifecycle: "thinking", affect: { expression: "neutral" }, gesture: { kind: "nod", intensity: 0.5, id: "g1" } });
    await waitFor(() => still.said.includes("cue thinking -"));
    const older = await controller({ version: 2 });
    const old = createMotionLink(older.socketPath, { reflexesOf });
    cleanups.push(() => old.close());
    await old.open();
    old.cue({ lifecycle: "thinking", affect: { expression: "neutral" } });
    await expect(old.goal({ goal: "turn", degrees: 0 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(older.said).toContain("reflexes: faceVoice off, stopOnPickup on");
    expect(older.said.some((line) => line.startsWith("cue") || line.startsWith("refused"))).toBe(false);
  });

  it("sends a version 3 head the voice's track while expressive motion runs, the longest within a line, and no other head", async () => {
    const reflexesOf = async () => ({ faceVoice: false, stopOnPickup: true, expressive: true });
    const simulated = await controller({ version: 3 });
    const head = createMotionLink(simulated.socketPath, { reflexesOf });
    cleanups.push(() => head.close());
    await head.open();
    await waitFor(() => simulated.said.some((line) => line.includes("expressive on")));
    // The longest track a frame may carry still fits a line.
    head.speech({ chunkId: "a".repeat(32), frameMs: 50, levels: "9".repeat(SPEECH_MAX_LEVELS), ageMs: -60_000 });
    await waitFor(() => simulated.said.includes(`speech ${"a".repeat(32)} ${String(SPEECH_MAX_LEVELS)} levels (age -60000 ms)`));
    head.expressive(false);
    await waitFor(() => simulated.said.some((line) => line.includes("expressive off")));
    head.speech({ chunkId: "held-1", frameMs: 50, levels: "2585", ageMs: 0 });
    const older = await controller({ version: 2 });
    const old = createMotionLink(older.socketPath, { reflexesOf });
    cleanups.push(() => old.close());
    await old.open();
    old.speech({ chunkId: "old-1", frameMs: 50, levels: "2585", ageMs: 0 });
    await expect(head.goal({ goal: "turn", degrees: 0 }, { timeoutMs: 5000 })).resolves.toBe("done");
    await expect(old.goal({ goal: "turn", degrees: 0 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(simulated.said.some((line) => line.includes("held-1") || line.startsWith("refused"))).toBe(false);
    expect(older.said.some((line) => line.startsWith("speech") || line.startsWith("refused"))).toBe(false);
  });

  it("tells a controller older than version 3 nowhere to attend", async () => {
    const simulated = await controller({ version: 2 });
    const motion = link(simulated.socketPath);
    await motion.open();
    motion.attend({ azimuthDeg: 30, weight: 1 });
    await expect(motion.goal({ goal: "turn", degrees: 0 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(simulated.said.some((line) => line.startsWith("attend") || line.startsWith("refused"))).toBe(false);
  });

  it("reports a move blocked on the way", async () => {
    const simulated = await controller({ blockAfterCm: 20 });
    await expect(link(simulated.socketPath).goal({ goal: "move", distanceCm: 50 }, { timeoutMs: 5000 })).resolves.toBe("blocked");
  });

  it("stops a goal when told, when its turn is stopped, and when it takes too long", async () => {
    const simulated = await controller({ msPer: 1000 });
    const attached: boolean[] = [];
    const motion = createMotionLink(simulated.socketPath, { onAttached: (now) => attached.push(now) });
    cleanups.push(() => motion.close());
    const told = motion.goal({ goal: "move", distanceCm: 30 }, { timeoutMs: 60_000 });
    await waitFor(() => simulated.said.includes("move 30 cm"));
    expect(motion.stop()).toBe(true);
    await expect(told).resolves.toBe("stopped");
    const turn = new AbortController();
    const aborted = motion.goal({ goal: "turn", degrees: 45 }, { timeoutMs: 60_000, signal: turn.signal });
    await waitFor(() => simulated.said.includes("turn 45°"));
    turn.abort();
    await expect(aborted).resolves.toBe("stopped");
    await expect(motion.goal({ goal: "turn", degrees: 45 }, { timeoutMs: 100 })).rejects.toThrow("did not finish within 100 ms");
    await waitFor(() => simulated.said.at(-1) === "turn 45°: stopped (told to stop)");
    // Each stop was answered in time: past the wait for an answer, the line is still the one it opened.
    await delay(700);
    expect(attached).toEqual([true]);
  });

  it("stops the motors when the owner falls silent", async () => {
    const simulated = await controller({ version: 2, msPer: 1000, heartbeatTimeoutMs: 150 });
    const line = await raw(simulated.socketPath);
    line.write(encodeMotionFrame(1, { type: "hello" }, 1));
    line.write(encodeMotionFrame(2, { type: "goal", goal: { goal: "turn", goalId: "g1", degrees: 90 } }, 2));
    await waitFor(() => line.heard.some((heard) => heard.includes("status")));
    expect(line.heard.find((heard) => heard.includes("status"))).toContain('"outcome":"stopped"');
    expect(simulated.said.at(-1)).toBe("turn 90°: stopped (no heartbeat for 150 ms)");
  });

  it("refuses a frame whose checksum fails or that is of another version, and moves nothing", async () => {
    const simulated = await controller({ version: 2 });
    const line = await raw(simulated.socketPath);
    line.write(encodeMotionFrame(1, { type: "goal", goal: { goal: "turn", goalId: "g1", degrees: 90 } }).replace("90", "91"));
    const other = "3 2 stop {}";
    line.write(`${other}*${motionChecksum(other)}`);
    await waitFor(() => line.heard.length === 2);
    expect(line.heard[0]).toContain('"error":"checksum"');
    expect(line.heard[1]).toContain('"error":"version"');
    expect(simulated.said).toEqual(["refused a frame (checksum)", "refused a frame (version)"]);
  });

  it("says hello again until a controller still booting answers, and still tells a restart after it", async () => {
    const simulated = await controller({ version: 2, bootMs: 1000, msPer: 1000 });
    const motion = link(simulated.socketPath);
    await motion.open();
    expect(motion.version).toBe(2);
    expect(simulated.said.filter((line) => line === "the owner said hello")).toHaveLength(1);
    await expect(motion.goal({ goal: "turn", degrees: 0 }, { timeoutMs: 5000 })).resolves.toBe("done");
    // Hellos said while it booted were never answered: a restart's hello must not be taken for one of them.
    const pending = motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 60_000 });
    await waitFor(() => simulated.said.includes("turn 90°"));
    simulated.restart();
    await expect(pending).rejects.toThrow("the motion controller restarted");
  });

  it("keeps the line when a controller answers each of several hellos late", async () => {
    // A controller slow to answer: the owner says hello again before the first answer, and both are answered.
    const path = socketEndpoint(directories.create(), "late.sock");
    let seq = 0;
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on(
        "data",
        motionLineReader((line) => {
          if (line.includes(" hello "))
            setTimeout(() => {
              seq += 1;
              socket.write(`${encodeMotionFrame(seq, { type: "hello", version: 1, limits: SIMULATED_LIMITS }, 1)}\n`);
            }, 400);
          const goal = /"goalId":"(\w+)"/.exec(line);
          if (goal !== null) {
            seq += 1;
            socket.write(`${encodeMotionFrame(seq, { type: "status", goalId: goal[1] as string, outcome: "done" }, 1)}\n`);
          }
        }),
      );
    });
    await listenOn(server, path);
    const attached: boolean[] = [];
    const motion = createMotionLink(path, { onAttached: (now) => attached.push(now) });
    cleanups.push(() => motion.close());
    await motion.open();
    // Long enough for the late answers to come.
    await delay(600);
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(attached).toEqual([true]);
  });

  it("refuses a controller of another version, one that is not there, and goals once it went away", async () => {
    // A controller of a protocol past this owner's frames every line in it: its hello is refused before it is read.
    const other = await controller({ version: MOTION_PROTOCOL_VERSION + 1 });
    await expect(link(other.socketPath).goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).rejects.toThrow(
      "speaks another protocol version",
    );
    await expect(
      link(socketEndpoint(directories.create(), "none.sock")).goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 }),
    ).rejects.toThrow("cannot be reached");
    const simulated = await controller({ msPer: 1000 });
    const motion = link(simulated.socketPath);
    const pending = motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 60_000 });
    await waitFor(() => simulated.said.includes("turn 90°"));
    await simulated.close();
    await expect(pending).rejects.toThrow("went away");
    expect(motion.stop()).toBe(false);
  });

  it("fails the goal in flight when the controller restarts on an open line, and says hello again for the next", async () => {
    const simulated = await controller({ msPer: 1000 });
    const diagnostics: string[] = [];
    const motion = createMotionLink(simulated.socketPath, { onDiagnostic: (message) => diagnostics.push(message) });
    cleanups.push(() => motion.close());
    const pending = motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 60_000 });
    await waitFor(() => simulated.said.includes("turn 90°"));
    simulated.restart();
    await expect(pending).rejects.toThrow("the motion controller restarted");
    await expect(motion.goal({ goal: "turn", degrees: 0 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(simulated.said.filter((line) => line === "the owner said hello")).toHaveLength(2);
    // A restart numbers its frames from 1 again: no frame was lost.
    expect(motion.lostFrames).toBe(0);
    expect(diagnostics).toEqual([]);
  });

  it("never sends a goal stopped while the line was still opening, and refuses goals once closed", async () => {
    // A controller slow to say hello: the stop comes before it does.
    const path = socketEndpoint(directories.create(), "slow.sock");
    const heard: string[] = [];
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        heard.push(...chunk.split("\n").filter((line) => line !== ""));
        if (chunk.includes(" hello "))
          setTimeout(() => socket.write(`${encodeMotionFrame(1, { type: "hello", version: 1, limits: SIMULATED_LIMITS })}\n`), 200);
      });
    });
    await listenOn(server, path);
    const motion = link(path);
    const moving = motion.goal({ goal: "move", distanceCm: 50 }, { timeoutMs: 5000 });
    await waitFor(() => heard.length > 0);
    expect(motion.stop()).toBe(false);
    await expect(moving).resolves.toBe("stopped");
    expect(heard.some((line) => line.includes(" goal "))).toBe(false);
    const turn = new AbortController();
    turn.abort();
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000, signal: turn.signal })).resolves.toBe("stopped");
    motion.close();
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).rejects.toThrow("the owner is closing");
  });

  it("settles a stopped goal stopped when the controller never answers the stop, stops again and drops the line", async () => {
    // A controller that takes goals and stops but never says how either ended.
    const path = socketEndpoint(directories.create(), "mute.sock");
    const heard: string[] = [];
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on(
        "data",
        motionLineReader((line) => {
          heard.push(line);
          if (line.includes(" hello "))
            socket.write(`${encodeMotionFrame(1, { type: "hello", version: 1, limits: SIMULATED_LIMITS }, 1)}\n`);
        }),
      );
    });
    await listenOn(server, path);
    const attached: boolean[] = [];
    const motion = createMotionLink(path, { onAttached: (now) => attached.push(now) });
    cleanups.push(() => motion.close());
    const turn = new AbortController();
    const moving = motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 60_000, signal: turn.signal });
    await waitFor(() => heard.some((line) => line.includes(" goal ")));
    const abortedAt = performance.now();
    turn.abort();
    await expect(moving).resolves.toBe("stopped");
    expect(performance.now() - abortedAt).toBeLessThan(2_000);
    await waitFor(() => heard.filter((line) => line.includes(" stop ")).length === 2);
    expect(attached).toEqual([true, false]);
    // A goal that timed out is also given up on, and the line dropped, when its stop goes unanswered.
    const late = motion.goal({ goal: "turn", degrees: 45 }, { timeoutMs: 100 });
    await expect(late).rejects.toThrow("did not finish within 100 ms");
    await waitFor(() => attached.length === 4);
    // And so is one told to stop as a spoken "stop" tells it.
    const told = motion.goal({ goal: "turn", degrees: 30 }, { timeoutMs: 60_000 });
    await waitFor(() => attached.length === 5 && heard.filter((line) => line.includes(" goal ")).length === 3);
    expect(motion.stop()).toBe(true);
    await expect(told).resolves.toBe("stopped");
    await waitFor(() => attached.length === 6);
    expect(attached).toEqual([true, false, true, false, true, false]);
  });

  it("counts the controller's frames lost on the way, and reads no frame of a version above the one agreed", async () => {
    const path = socketEndpoint(directories.create(), "lossy.sock");
    let goals = 0;
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on(
        "data",
        motionLineReader((line) => {
          if (line.includes(" hello "))
            socket.write(`${encodeMotionFrame(1, { type: "hello", version: 1, limits: SIMULATED_LIMITS }, 1)}\n`);
          const goal = /"goalId":"(\w+)"/.exec(line);
          if (goal === null) return;
          goals += 1;
          const status = { type: "status", goalId: goal[1] as string, outcome: "done" } as const;
          // The first answer skips three numbers; the second is framed in version 2 on a version 1 line.
          socket.write(`${goals === 1 ? encodeMotionFrame(5, status, 1) : encodeMotionFrame(6, status, 2)}\n`);
        }),
      );
    });
    await listenOn(server, path);
    const diagnostics: unknown[] = [];
    const motion = createMotionLink(path, { onDiagnostic: (message, fields) => diagnostics.push({ message, fields }) });
    cleanups.push(() => motion.close());
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(motion.lostFrames).toBe(3);
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 300 })).rejects.toThrow("did not finish within 300 ms");
    // Its stop went unanswered too: the line is dropped, and what it lost is said.
    await waitFor(() => diagnostics.length > 0);
    expect(diagnostics).toEqual([{ message: "the motion controller's line lost frames", fields: { lost: 3 } }]);
    expect(motion.lostFrames).toBe(3);
  });

  it("stops again and fails what waits when the controller refuses a frame it cannot name", async () => {
    const path = socketEndpoint(directories.create(), "picky.sock");
    const heard: string[] = [];
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        const lines = chunk.split("\n").filter((line) => line !== "");
        heard.push(...lines);
        for (const line of lines) {
          if (line.includes(" hello ")) socket.write(`${encodeMotionFrame(1, { type: "hello", version: 1, limits: SIMULATED_LIMITS })}\n`);
          if (line.includes(" goal ")) socket.write(`${encodeMotionFrame(2, { type: "error", error: "checksum" }, 1)}\n`);
        }
      });
    });
    await listenOn(server, path);
    await expect(link(path).goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).rejects.toThrow("refused a frame (checksum)");
    await waitFor(() => heard.some((line) => line.includes(" stop ")));
  });

  it("speaks version 1 to a version 1 controller: no reflexes, no telemetry", async () => {
    const old = await controller({ version: 1 });
    const heard: unknown[] = [];
    const motion = createMotionLink(old.socketPath, {
      reflexesOf: async () => ({ faceVoice: true, stopOnPickup: true, expressive: false }),
      onTelemetry: (telemetry) => heard.push(telemetry),
    });
    cleanups.push(() => motion.close());
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(motion.version).toBe(1);
    expect(old.said.some((line) => line.startsWith("reflexes"))).toBe(false);
    expect(old.said.some((line) => line.startsWith("refused"))).toBe(false);
    expect(heard).toEqual([]);
  });

  it("sets the reflexes as it connects, reads the telemetry, and is stopped by a pickup", async () => {
    const simulated = await controller({ version: 2, msPer: 1000, batteryPct: 80 });
    const heard: unknown[] = [];
    let reflexes = { faceVoice: true, stopOnPickup: true, expressive: false };
    const motion = createMotionLink(simulated.socketPath, {
      reflexesOf: async () => reflexes,
      onTelemetry: (telemetry) => heard.push(telemetry),
    });
    cleanups.push(() => motion.close());
    await motion.open();
    expect(motion.version).toBe(2);
    await waitFor(() => simulated.said.includes("reflexes: faceVoice on, stopOnPickup on"));
    reflexes = { faceVoice: false, stopOnPickup: true, expressive: false };
    await motion.refreshReflexes();
    await waitFor(() => simulated.said.includes("reflexes: faceVoice off, stopOnPickup on"));
    const moving = motion.goal({ goal: "look_at", panDeg: 20, tiltDeg: 0 }, { timeoutMs: 60_000 });
    await waitFor(() => simulated.said.includes("look at 20°, 0°"));
    expect(motion.movedWithin(0)).toBe(true);
    simulated.pickup();
    await expect(moving).resolves.toBe("stopped");
    await waitFor(() => heard.some((telemetry) => (telemetry as { event?: string }).event === "pickup"));
    expect(simulated.said).toContain("look at 20°, 0°: stopped (picked up)");
    expect(heard.at(-1)).toEqual({ panDeg: 0, tiltDeg: 0, batteryPct: 80, event: "pickup" });
  });

  it("tells a version 3 controller whether it moves, and a fault once as it trips", async () => {
    const simulated = await controller({ version: 3, msPer: 1000 });
    const heard: MotionTelemetry[] = [];
    const motion = createMotionLink(simulated.socketPath, { onTelemetry: (telemetry) => heard.push(telemetry) });
    cleanups.push(() => motion.close());
    await motion.open();
    const going = motion.goal({ goal: "look_at", panDeg: 20, tiltDeg: 0 }, { timeoutMs: 60_000 });
    await waitFor(() => heard.some((telemetry) => telemetry.moving === true));
    simulated.fault("stall");
    await expect(going).resolves.toBe("stopped");
    await waitFor(() => heard.some((telemetry) => telemetry.fault === "stall"));
    expect(heard.filter((telemetry) => telemetry.fault !== undefined)).toHaveLength(1);
    expect(heard.at(-1)).toMatchObject({ moving: false, fault: "stall" });
    expect(simulated.said).toContain("look at 20°, 0°: stopped (stall)");
  });

  it("sends a version 3 controller only the cues it says it shows, every kind to one that names none", async () => {
    const reflexes = async () => ({ faceVoice: false, stopOnPickup: true, expressive: true });
    const cue = {
      lifecycle: "thinking",
      affect: { expression: "happy", intensity: 0.5 },
      gesture: { kind: "nod", id: "g1", intensity: 0.5 },
    } as const;
    const narrow = await controller({ version: 3, cues: ["lifecycle"] });
    const told = createMotionLink(narrow.socketPath, { reflexesOf: reflexes });
    cleanups.push(() => told.close());
    await told.open();
    told.cue(cue);
    told.attend({ azimuthDeg: 10, weight: 1 });
    told.speech({ chunkId: "t1-0", frameMs: 50, levels: "999", ageMs: 0 });
    await waitFor(() => narrow.said.includes("cue thinking -"));
    await delay(150);
    expect(narrow.said.filter((line) => /^(cue|attend|speech) /.test(line))).toEqual(["cue thinking -"]);
    const silent = await controller({ version: 3, cues: null });
    const all = createMotionLink(silent.socketPath, { reflexesOf: reflexes });
    cleanups.push(() => all.close());
    await all.open();
    all.cue(cue);
    all.attend({ azimuthDeg: 10, weight: 1 });
    await waitFor(() => silent.said.includes("cue thinking happy, nod g1") && silent.said.includes("attend 10° (weight 1)"));
  });

  it("says when a version 3 controller with wheels names a deadman past half a second", async () => {
    const slow = await controller({ version: 3, deadmanMs: 800 });
    const said: string[] = [];
    const motion = createMotionLink(slow.socketPath, { onDiagnostic: (message) => said.push(message) });
    cleanups.push(() => motion.close());
    await motion.open();
    expect(said).toContain("the motion controller's wheels run on too long after the owner falls silent");
  });

  it("is picked up once, when scripted, after the owner says hello, and says when the controller comes and goes", async () => {
    const simulated = await controller({ msPer: 1000, pickupAfterMs: 50 });
    const attached: boolean[] = [];
    const motion = createMotionLink(simulated.socketPath, { onAttached: (now) => attached.push(now) });
    cleanups.push(() => motion.close());
    await expect(motion.goal({ goal: "turn", degrees: 90 }, { timeoutMs: 60_000 })).resolves.toBe("stopped");
    expect(simulated.said).toEqual(["the owner said hello", "turn 90°", "picked up", "turn 90°: stopped (picked up)"]);
    await simulated.close();
    await waitFor(() => attached.length === 2);
    expect(attached).toEqual([true, false]);
  });

  it("is tapped and tipped over once each, when scripted, and reports both in its telemetry, moving on", async () => {
    const simulated = await controller({ version: 3, tapAfterMs: 30, tiltAfterMs: 60 });
    const heard: MotionTelemetry[] = [];
    const motion = createMotionLink(simulated.socketPath, { onTelemetry: (telemetry) => heard.push(telemetry) });
    cleanups.push(() => motion.close());
    await motion.open();
    await waitFor(() => heard.some((telemetry) => telemetry.event === "tilt"));
    expect(heard.filter((telemetry) => telemetry.event !== undefined).map((telemetry) => telemetry.event)).toEqual(["tap", "tilt"]);
    expect(simulated.said).toEqual(expect.arrayContaining(["tapped", "tipped over"]));
  });

  it("opens the line again on its own when kept open", async () => {
    const socketPath = socketEndpoint(directories.create(), "c.sock");
    const first = await startSimulatedController({ version: 2, socketPath });
    const motion = createMotionLink(socketPath, { reconnectMs: 50 });
    cleanups.push(() => motion.close());
    await motion.open();
    await first.close();
    await waitFor(() => motion.limits === undefined);
    const again = await controller({ version: 2, socketPath });
    // The controller has heard the hello before the owner has read its answer: the answer is what is waited for.
    await waitFor(() => motion.version === 2);
    expect(again.said).toContain("the owner said hello");
  });

  it("connects again to a controller that came back", async () => {
    const socketPath = socketEndpoint(directories.create(), "c.sock");
    const first = await startSimulatedController({ socketPath });
    const motion = link(socketPath);
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("done");
    await first.close();
    await waitFor(() => motion.limits === undefined);
    const again = await controller({ socketPath });
    await expect(motion.goal({ goal: "turn", degrees: 20 }, { timeoutMs: 5000 })).resolves.toBe("done");
    expect(again.said).toContain("turn 20°: done");
  });

  it("refuses to listen where something other than a socket is", async () => {
    const file = join(directories.create(), "notes.txt");
    writeFileSync(file, "keep me");
    await expect(startSimulatedController({ socketPath: file })).rejects.toThrow("is not a socket");
    expect(readFileSync(file, "utf8")).toBe("keep me");
  });

  it("refuses to listen where another controller is listening, and leaves it its socket", async () => {
    const socketPath = socketEndpoint(directories.create(), "m.sock");
    const first = await startSimulatedController({ socketPath });
    try {
      await expect(startSimulatedController({ socketPath })).rejects.toThrow(/another controller is listening there/);
      // The first still answers there; on Windows the endpoint is a named pipe, which has no file to look at.
      await expect(link(socketPath).goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).resolves.toBe("done");
      if (process.platform !== "win32") expect(statSync(socketPath).isSocket()).toBe(true);
    } finally {
      await first.close();
    }
  });
});

describe("the controller's telemetry rate", () => {
  it("keeps five frames a second, drops the rest, and keeps every frame that carries an event", () => {
    const gate = createTelemetryGate();
    const kept = [0, 100, 200, 300, 400, 500, 600].map((atMs) => gate({ panDeg: 0 }, atMs));
    expect(kept).toEqual([true, true, true, true, true, false, false]);
    expect(gate({ event: "pickup" }, 700)).toBe(true);
    expect(gate({ panDeg: 0 }, 1_000)).toBe(true);
  });
});
