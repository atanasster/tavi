import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";

import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { cli } from "../../../scripts/docs/session.mjs";
import { LOCAL_STAND_IN, said as saidIn } from "../support/device.js";
import { restartOwner } from "../support/steps.js";
import { showFolderAs, walkGuide } from "../support/walk.js";

/** Where the reader's files are: a temporary folder, shown as theirs. */
const directories = temporaryDirectories();
const voice = directories.create("tavi-docs-move-");
showFolderAs(voice, "~/voice");
const socket = join(voice, "motion.sock");
const speech = join(voice, "speech");

/** The simulated controller in its own terminal, and what it has said. */
let controller: ChildProcess | undefined;
const controllerSaid: string[] = [];
afterAll(() => {
  controller?.kill("SIGINT");
  directories.cleanup();
});

/** `tavi device simulate-controller --listen <socket>` in a terminal of its own, its lines kept as it says them. */
function startController(flags: readonly string[]): void {
  controller = spawn(process.execPath, [cli, "device", "simulate-controller", "--listen", socket, ...flags], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  controller.stdout?.setEncoding("utf8");
  controller.stdout?.on("data", (chunk: string) => controllerSaid.push(...chunk.split("\n").filter((line) => line !== "")));
}

/** A WAV the reader would record, in their folder. */
const said = (name: string, words: string): string => saidIn(voice, name, words);

walkGuide("run-and-maintain/let-tavi-move", {
  configured: true,
  model: true,
  steps: {
    "ask-it-to-turn": async (walk) => {
      startController([]);
      await waitFor(() => controllerSaid.length > 0, 20_000);
      expect(controllerSaid[0]).toContain("pan ±90°, tilt ±30°, turn ±180°, move ±100 cm");
      walk.unwalked(
        "the picture of the controller's terminal: it runs until Ctrl-C, so the walk reads what it says rather than drawing it",
      );

      walk.tavi(...LOCAL_STAND_IN);
      await restartOwner(walk.dataDir, ["--profile", "device", "--motion-controller", socket]);
      walk.tavi(
        "config",
        "set",
        "tools.voiceCore",
        "reminders.spoken,reminders.list,reminders.cancel,memory.search,motion.look_at,motion.turn,motion.move,motion.stop",
      );
      const screen = await walk.terminal({
        title: "tavi device simulate turn.wav --approve button",
        args: ["device", "simulate", said("turn", "Turn to your left"), "--out", speech, "--approve", "button"],
        cols: 120,
        lines: 8,
      });
      const text = screen.join("\n");
      expect(text).toMatch(/01 heard "Turn to your left": a turn that completed/);
      expect(text).toContain("motion.turn: approved by the button");
      // Which way is the model's: the controller turned, and finished. Its terminal is read once the walk's command has ended.
      await waitFor(() => controllerSaid.some((line) => /^turn -?\d+°: (done|limit)$/.test(line)), 10_000);
    },
    "check-that-a-spoken-yes-moves-nothing": async (walk) => {
      const before = controllerSaid.length;
      const screen = await walk.terminal({
        title: "tavi device simulate turn.wav --approve voice",
        args: ["device", "simulate", said("turn", "Turn to your left"), "--out", speech, "--approve", "voice"],
        cols: 120,
        lines: 8,
      });
      expect(screen.join("\n")).toContain("motion.turn: declined by voice");
      // Its terminal has said all it will once the owner has said hello again, or after a moment.
      await delay(500);
      expect(controllerSaid.slice(before).filter((line) => line.startsWith("turn"))).toEqual([]);
    },
    "drive-it-into-something": async (walk) => {
      // Ctrl-C in the controller's terminal, then the controller again with --block-after-cm 20.
      controller?.kill("SIGINT");
      await new Promise((resolve) => controller?.once("exit", resolve));
      controllerSaid.length = 0;
      startController(["--block-after-cm", "20"]);
      await waitFor(() => controllerSaid.length > 0, 20_000);
      const screen = await walk.terminal({
        title: "tavi device simulate forward.wav --approve button",
        args: ["device", "simulate", said("forward", "Drive forward half a metre"), "--out", speech, "--approve", "button"],
        cols: 120,
        lines: 8,
      });
      expect(screen.join("\n")).toContain("motion.move: approved by the button");
      await waitFor(() => controllerSaid.some((line) => /^move \d+ cm: blocked$/.test(line)), 10_000);
    },
    "let-it-look-around-without-asking": async (walk) => {
      walk.tavi("permissions", "add", "--tool", "motion.look_at", "--decision", "allow", "--note", "Look around without asking");
      const screen = await walk.terminal({
        title: "tavi device simulate up.wav",
        args: ["device", "simulate", said("up", "Look up at the ceiling"), "--out", speech],
        cols: 120,
        lines: 7,
      });
      const text = screen.join("\n");
      expect(text).toMatch(/01 heard "Look up at the ceiling": a turn that completed/);
      expect(text).not.toContain("approved");
      await waitFor(() => controllerSaid.some((line) => /^look at -?\d+°, -?\d+°: (done|limit)$/.test(line)), 10_000);
    },
  },
});
