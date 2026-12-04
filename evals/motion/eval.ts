import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";

import type { EmbodimentEvent, EmbodimentHub, EmbodimentOutput, EmbodimentState } from "../../apps/cli/src/features/device/embodiment.js";
import type { MotionLink, MotionLinkOptions } from "../../apps/cli/src/features/device/motion.js";
import type { SimulatedController, SimulatedControllerOptions } from "../../apps/cli/src/features/device/motion-sim.js";

/**
 * The motion eval (reports/motion-controller-audit-and-plan.md, Phase 3): what the owner's motion side must hold,
 * measured with no hardware.
 *
 * - **Cues:** recorded turns, each a sequence of the arbiter's events, replayed through `reduceEmbodiment`; the cues
 *   and holds it gives must be the ones written beside the turn (`turns.json`).
 * - **Stop round trip:** from the owner aborting a goal to its `stopped`, through the simulated controller, with the
 *   event loop kept busy. Target: under 5 ms at p95.
 * - **Fuzzing:** corrupt bytes, half frames and oversized lines both ways (into what the owner's link reads, through
 *   a proxy, and at the simulated controller), then a storm of reboots: nothing crashes, every goal settles by its
 *   deadline, and the line works after.
 * - **Memory:** an hour of cues (turns, the voice's direction ten times a second, speech tracks) through the hub to a
 *   version 3 head, compressed in time. Target: under 2 MB more heap after.
 *
 * Erasable TypeScript only, with what it measures passed in, so `tests/motion-eval.test.ts` runs it against the
 * owner's own source.
 */

/** A turn as recorded: the arbiter's events in order, and what it must give for them. */
export interface RecordedTurn {
  readonly id: string;
  readonly note: string;
  readonly events: readonly EmbodimentEvent[];
  /**
   * The outputs it must give, in order, with attention left out: a cue as its lifecycle, with `+<gesture>` when it
   * carries one (`thinking+acknowledge`); `hold` and `free` as expressive motion is held and let go.
   */
  readonly expect: readonly string[];
}

export interface TurnsFile {
  readonly version: 1;
  readonly turns: readonly RecordedTurn[];
}

export function parseTurnsFile(value: unknown): TurnsFile {
  const file = value as TurnsFile;
  if (file?.version !== 1 || !Array.isArray(file.turns)) throw new Error("turns.json: expected { version: 1, turns: [...] }");
  for (const turn of file.turns)
    if (typeof turn.id !== "string" || !Array.isArray(turn.events) || !Array.isArray(turn.expect))
      throw new Error(`turns.json: turn ${JSON.stringify(turn.id)} needs id, events and expect`);
  return file;
}

/** The arbiter under test: its reducer and where it starts. */
export interface ArbiterUnderTest {
  readonly reduce: (
    state: EmbodimentState,
    event: EmbodimentEvent,
  ) => { readonly state: EmbodimentState; readonly out: readonly EmbodimentOutput[] };
  readonly initial: EmbodimentState;
}

/** An output as `expect` writes it; undefined for attention and speech, which a turn's sequence leaves out. */
export function outputWord(output: EmbodimentOutput): string | undefined {
  if (output.kind === "cue")
    return output.cue.gesture === undefined ? output.cue.lifecycle : `${output.cue.lifecycle}+${output.cue.gesture.kind}`;
  if (output.kind === "expressive") return output.on ? "free" : "hold";
  return undefined;
}

export interface TurnScore {
  readonly id: string;
  readonly got: readonly string[];
  readonly matched: boolean;
}

export function replayTurn(arbiter: ArbiterUnderTest, turn: RecordedTurn): TurnScore {
  let state = arbiter.initial;
  const got: string[] = [];
  for (const event of turn.events) {
    const reduced = arbiter.reduce(state, event);
    state = reduced.state;
    for (const output of reduced.out) {
      const word = outputWord(output);
      if (word !== undefined) got.push(word);
    }
  }
  return { id: turn.id, got, matched: JSON.stringify(got) === JSON.stringify(turn.expect) };
}

/** The owner's motion side under test: its link and the simulated controller it talks to. */
export interface MotionUnderTest {
  readonly createMotionLink: (path: string, options?: MotionLinkOptions) => MotionLink;
  readonly startSimulatedController: (options: SimulatedControllerOptions) => Promise<SimulatedController>;
  readonly createEmbodimentHub: () => EmbodimentHub;
}

/** Keeps the event loop busy: `busyMs` of work every `everyMs`, as an owner running a turn might. Stops when called. */
export function loadEventLoop(busyMs: number, everyMs: number): () => void {
  const timer = setInterval(() => {
    const until = performance.now() + busyMs;
    while (performance.now() < until) {
      // Busy: the work a loaded owner does between I/O.
    }
  }, everyMs);
  return () => clearInterval(timer);
}

const percentile = (values: readonly number[], share: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest rank: of 20 samples, the p95 is the 19th, not the slowest.
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
};

export interface StopTiming {
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

/**
 * `samples` goals, each aborted once under way, timed from the abort to the link's `stopped`, while the event loop
 * does `busyMs` of work every `everyMs`.
 */
export async function stopRoundTrip(
  motion: MotionUnderTest,
  socketPath: string,
  options: { readonly samples: number; readonly busyMs: number; readonly everyMs: number },
): Promise<StopTiming> {
  const controller = await motion.startSimulatedController({ socketPath });
  const link = motion.createMotionLink(socketPath);
  const unload = loadEventLoop(options.busyMs, options.everyMs);
  const times: number[] = [];
  try {
    await link.open();
    for (let sample = 0; sample < options.samples; sample += 1) {
      const abort = new AbortController();
      const ended = link.goal(
        { goal: "turn", degrees: sample % 2 === 0 ? 90 : -90, durationMs: 5_000 },
        { timeoutMs: 5_000, signal: abort.signal },
      );
      // Under way: the controller has it.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const from = performance.now();
      abort.abort();
      const outcome = await ended;
      if (outcome !== "stopped") throw new Error(`a stopped goal ended ${outcome}`);
      times.push(performance.now() - from);
    }
  } finally {
    unload();
    link.close();
    await controller.close();
  }
  const round = (ms: number) => Math.round(ms * 100) / 100;
  return {
    samples: times.length,
    p50Ms: round(percentile(times, 0.5)),
    p95Ms: round(percentile(times, 0.95)),
    maxMs: round(Math.max(...times)),
  };
}

/** A generator of the same bytes for the same seed, so a fuzzing run that fails can be run again. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}

/** One piece of garbage for a line: random bytes, a frame cut short, a line too long, a frame with a byte changed. */
export function garbageLine(random: () => number, validFrame: string): string {
  const pick = Math.floor(random() * 4);
  if (pick === 0) return String.fromCharCode(...Array.from({ length: 1 + Math.floor(random() * 64) }, () => Math.floor(random() * 256)));
  if (pick === 1) return validFrame.slice(0, Math.floor(random() * validFrame.length));
  if (pick === 2) return "9".repeat(513 + Math.floor(random() * 2_000));
  const at = Math.floor(random() * validFrame.length);
  return `${validFrame.slice(0, at)}${String.fromCharCode(33 + Math.floor(random() * 90))}${validFrame.slice(at + 1)}`;
}

export interface FuzzResult {
  readonly garbageLines: number;
  /** Of the garbage, the lines that reached the owner's link between the controller's own frames. */
  readonly garbageToOwner: number;
  readonly reboots: number;
  /** Goals sent through the storm, and how many settled (any outcome or a refusal) by their deadline. */
  readonly goals: number;
  readonly settled: number;
  /** A goal sent after it all ended `done`. */
  readonly recovered: boolean;
}

/** How long past a goal's own timeout it may take to settle before it counts as one that never did. */
const SETTLE_SLACK_MS = 2_000;
const FUZZ_GOAL_TIMEOUT_MS = 3_000;

/**
 * A line between the owner and the controller that passes the controller's frames through whole, so garbage can be
 * put between them: what the owner reads is the controller's own frames with garbage lines among them. When either
 * side closes, so does the other, as a USB line that drops does.
 */
async function startGarbageProxy(path: string, controllerPath: string) {
  let toOwner: Socket | undefined;
  const pairs = new Set<Socket>();
  const server: Server = createServer((owner) => {
    const controller = createConnection(controllerPath);
    pairs.add(owner).add(controller);
    let pending = "";
    const end = () => {
      if (toOwner === owner) toOwner = undefined;
      owner.destroy();
      controller.destroy();
      pairs.delete(owner);
      pairs.delete(controller);
    };
    owner.on("error", end).on("close", end);
    controller.on("error", end).on("close", end);
    owner.on("data", (data) => controller.write(data));
    controller.on("data", (data) => {
      // Whole lines only, so garbage written between them never splits one of the controller's frames.
      pending += data.toString("latin1");
      const cut = pending.lastIndexOf("\n");
      if (cut < 0) return;
      owner.write(Buffer.from(pending.slice(0, cut + 1), "latin1"));
      pending = pending.slice(cut + 1);
    });
    toOwner = owner;
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    /** Writes a garbage line to the owner, and says whether one was connected to take it. */
    inject(line: string): boolean {
      if (toOwner === undefined || toOwner.destroyed) return false;
      toOwner.write(Buffer.from(`${line}\n`, "latin1"));
      return true;
    },
    async close() {
      for (const socket of pairs) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Garbage both ways while the owner's link sends goals: into what the owner reads from the controller (through a
 * proxy, between the controller's own frames), and at the controller on a raw line of its own. Then a storm of
 * reboots. The link and the controller survive, every goal settles by its deadline, and the link works after.
 */
export async function fuzz(
  motion: MotionUnderTest,
  socketPath: string,
  options: { readonly seed: number; readonly garbageLines: number; readonly reboots: number; readonly validFrame: string },
): Promise<FuzzResult> {
  const random = seeded(options.seed);
  const controller = await motion.startSimulatedController({ socketPath });
  const proxy = await startGarbageProxy(join(dirname(socketPath), "p.sock"), socketPath);
  const link = motion.createMotionLink(join(dirname(socketPath), "p.sock"), { reconnectMs: 50 });
  let raw: Socket | undefined;
  const goals: Promise<void>[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let settled = 0;
  let garbageToOwner = 0;
  const send = () => {
    const goal = link
      .goal({ goal: "look_at", panDeg: Math.round(random() * 60 - 30), tiltDeg: 0 }, { timeoutMs: FUZZ_GOAL_TIMEOUT_MS })
      .then(
        () => true,
        () => true,
      );
    // Raced against a deadline, so a goal that never settles is counted, not waited on for ever.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), FUZZ_GOAL_TIMEOUT_MS + SETTLE_SLACK_MS);
      timers.add(timer);
    });
    goals.push(
      Promise.race([goal, deadline]).then((done) => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timers.delete(timer);
        }
        if (done) settled += 1;
      }),
    );
  };
  try {
    await link.open();
    // A line of its own beside the owner's, for the garbage at the controller.
    const garbage = createConnection(socketPath);
    raw = garbage;
    garbage.on("error", () => {});
    await new Promise<void>((resolve) => garbage.once("connect", () => resolve()));
    for (let index = 0; index < options.garbageLines; index += 1) {
      const line = garbageLine(random, options.validFrame);
      if (index % 2 === 0) {
        if (proxy.inject(line)) garbageToOwner += 1;
      } else garbage.write(`${line}${random() < 0.9 ? "\n" : ""}`);
      if (index % 25 === 0) send();
      if (index % 50 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    for (let reboot = 0; reboot < options.reboots; reboot += 1) {
      send();
      controller.restart();
      await new Promise((resolve) => setTimeout(resolve, Math.floor(random() * 30)));
    }
    await Promise.all(goals);
    const recovered =
      (await link.goal({ goal: "look_at", panDeg: 0, tiltDeg: 0 }, { timeoutMs: FUZZ_GOAL_TIMEOUT_MS }).catch(() => "refused")) === "done";
    return { garbageLines: options.garbageLines, garbageToOwner, reboots: options.reboots, goals: goals.length, settled, recovered };
  } finally {
    for (const timer of timers) clearTimeout(timer);
    raw?.destroy();
    link.close();
    await proxy.close();
    await controller.close();
  }
}

export interface MemoryResult {
  readonly simulatedSeconds: number;
  readonly outputs: number;
  readonly heapGrowthBytes: number;
}

/**
 * An hour of cues, in compressed time: each simulated second the voice's direction ten times, and every thirty
 * seconds a turn (an utterance, its reply, three speech tracks, its end), through the hub to a version 3 head. The
 * heap is measured after a collection, before and after; `gc` is the collector when one is exposed.
 */
export async function cuesForAnHour(
  motion: MotionUnderTest,
  socketPath: string,
  options: { readonly seconds: number; readonly gc?: () => void },
): Promise<MemoryResult> {
  const controller = await motion.startSimulatedController({ socketPath });
  const link = motion.createMotionLink(socketPath, {
    reflexesOf: async () => ({ faceVoice: false, stopOnPickup: true, expressive: true }),
  });
  const hub = motion.createEmbodimentHub();
  let outputs = 0;
  const detach = hub.attach((output) => {
    outputs += 1;
    if (output.kind === "attend") link.attend(output.gaze);
    else if (output.kind === "cue") link.cue(output.cue);
    else if (output.kind === "expressive") link.expressive(output.on);
    else if (output.kind === "speech") link.speech(output.track);
  });
  try {
    await link.open();
    const second = async (at: number) => {
      for (let tenth = 0; tenth < 10; tenth += 1)
        hub.dispatch({ kind: "voiceDirection", azimuthDeg: Math.round(Math.sin((at * 10 + tenth) / 50) * 60) });
      if (at % 30 === 0) {
        const atMs = at * 1_000;
        hub.dispatch({ kind: "partial" });
        hub.dispatch({ kind: "utterance", atMs });
        hub.dispatch({ kind: "replyStarted" });
        for (let chunk = 0; chunk < 3; chunk += 1) {
          hub.dispatch({ kind: "playbackStarted" });
          hub.dispatch({
            kind: "speechTrack",
            track: { chunkId: `t${String(at)}-${String(chunk)}`, frameMs: 50, levels: "2588520".repeat(20), ageMs: 0 },
          });
        }
        hub.dispatch({ kind: "spoken" });
      }
      await new Promise((resolve) => setImmediate(resolve));
    };
    // A warm-up minute, so what is made once (the line, the buffers) is not counted as growth.
    for (let at = 0; at < 60; at += 1) await second(at);
    options.gc?.();
    const before = process.memoryUsage().heapUsed;
    for (let at = 60; at < 60 + options.seconds; at += 1) await second(at);
    options.gc?.();
    return { simulatedSeconds: options.seconds, outputs, heapGrowthBytes: process.memoryUsage().heapUsed - before };
  } finally {
    detach();
    link.close();
    await controller.close();
  }
}

/** The targets the plan sets, against which `summarize` says pass or fail. */
export const MOTION_TARGETS = { stopP95Ms: 5, heapGrowthBytes: 2 * 1024 * 1024 } as const;

export interface MotionSummary {
  readonly turns: { readonly total: number; readonly matched: number; readonly mismatched: readonly TurnScore[] };
  readonly stop: StopTiming;
  readonly fuzz: FuzzResult;
  readonly memory: MemoryResult;
  readonly pass: boolean;
}

export function summarize(turns: readonly TurnScore[], stop: StopTiming, fuzzed: FuzzResult, memory: MemoryResult): MotionSummary {
  const mismatched = turns.filter((turn) => !turn.matched);
  return {
    turns: { total: turns.length, matched: turns.length - mismatched.length, mismatched },
    stop,
    fuzz: fuzzed,
    memory,
    pass:
      mismatched.length === 0 &&
      stop.p95Ms < MOTION_TARGETS.stopP95Ms &&
      fuzzed.settled === fuzzed.goals &&
      fuzzed.recovered &&
      memory.heapGrowthBytes < MOTION_TARGETS.heapGrowthBytes,
  };
}
