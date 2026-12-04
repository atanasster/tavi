import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { encodeMotionFrame } from "@tavi/contracts";
import { needsPosix, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createMotionLink } from "../../../src/features/device/motion.js";
import { SIMULATED_LIMITS } from "../../../src/features/device/motion-sim.js";
import { openSerialLine, sttyArguments } from "../../../src/features/device/serial-line.js";
import { parseServe } from "../../../src/server/parse.js";

/**
 * A pseudo-terminal stands in for the USB serial device: Node cannot make one
 * without an add-on, so a `python3` child opens it, prints its path, writes
 * each line it reads to stderr, and answers each line that says hello with
 * `reply` (a system binary, so a first run is never held by the OS's check of
 * a new executable). `pause` on its stdin stops it reading, so the port's
 * buffer fills as a stalled board's does; `resume` reads again. When it exits
 * the pseudo-terminal closes, as a board does when it is unplugged.
 */
const PTY_CONTROLLER = String.raw`
import os, pty, select, sys
master, slave = pty.openpty()
print(os.ttyname(slave), flush=True)
reply = sys.argv[1].encode() + b"\n"
heard = b""
paused = False
while True:
    ready, _, _ = select.select([0] if paused else [master, 0], [], [])
    if 0 in ready:
        command = os.read(0, 64)
        if not command:
            break
        paused = b"pause" in command and b"resume" not in command
    if master in ready:
        try:
            heard += os.read(master, 4096)
        except OSError:
            continue
        while b"\n" in heard:
            line, heard = heard.split(b"\n", 1)
            sys.stderr.write(line.decode(errors="replace") + "\n")
            sys.stderr.flush()
            if b" hello " in line:
                os.write(master, reply)
`;

const hasPython = spawnSync("python3", ["--version"]).status === 0;
const openDescriptors = (): number => readdirSync("/dev/fd").length;

interface PtyController {
  readonly path: string;
  /** Each line it read, in order. */
  readonly heard: string[];
  readonly process: ChildProcessWithoutNullStreams;
}

async function startPtyController(): Promise<PtyController> {
  const hello = encodeMotionFrame(1, { type: "hello", version: 2, limits: SIMULATED_LIMITS }, 1);
  const child = spawn("python3", ["-c", PTY_CONTROLLER, hello]);
  const heard: string[] = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => heard.push(...chunk.split("\n").filter((line) => line !== "")));
  const path = await new Promise<string>((resolve) => child.stdout.once("data", (chunk: Buffer) => resolve(String(chunk).trim())));
  return { path, heard, process: child };
}

function stopPtyController(controller: PtyController) {
  controller.process.stdin.end();
  controller.process.kill();
}

/** The sequence numbers of the owner's own frames the controller read (`2 <seq> <type> …`), in order. */
const ownerSequence = (heard: readonly string[]): number[] =>
  heard.flatMap((line) => {
    const match = /^\d+ (\d+) (?:hello|beat|goal|stop|reflex) /.exec(line);
    return match === null ? [] : [Number(match[1])];
  });

describe.skipIf(needsPosix(import.meta.url) || !hasPython)("a serial controller on a pseudo-terminal", () => {
  let controller: PtyController;
  const cleanups: (() => void)[] = [];

  beforeAll(async () => {
    controller = await startPtyController();
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  afterAll(() => stopPtyController(controller));

  it("says hello and is answered, with nothing echoed back", async () => {
    const motion = createMotionLink(controller.path);
    cleanups.push(() => motion.close());
    await motion.open();
    expect(motion.version).toBe(2);
    expect(motion.limits).toEqual(SIMULATED_LIMITS);
    expect(motion.stop()).toBe(true);
    await waitFor(() => controller.heard.some((line) => line.includes(" stop ")));
  });

  it("leaves the open descriptors where they were after 100 connects", async () => {
    const before = openDescriptors();
    for (let connect = 0; connect < 100; connect += 1) {
      const motion = createMotionLink(controller.path);
      await motion.open();
      motion.close();
    }
    // Each reader's pipe closes as its `cat` exits, a moment after the hang-up.
    await waitFor(() => openDescriptors() <= before, 10_000);
    expect(openDescriptors()).toBeLessThanOrEqual(before);
  }, 60_000);

  it("ends the line on destroy, and writes nothing after it", async () => {
    const line = await openSerialLine(controller.path);
    let ended = false;
    line.onClose(() => {
      ended = true;
    });
    expect(line.write("ping\n")).toBe(true);
    line.destroy();
    expect(ended).toBe(true);
    expect(line.write("after\n")).toBe(false);
  });

  it("fails a goal on a full port, writes the stop once the port drains, and leaves no gap in the numbers", async () => {
    const motion = createMotionLink(controller.path);
    cleanups.push(() => motion.close());
    const heardFromThisLink = controller.heard.length;
    await motion.open();
    controller.process.stdin.write("pause\n");
    // A second writer on the same port fills its output buffer, as a board that stopped reading does.
    const filler = await openSerialLine(controller.path);
    cleanups.push(() => filler.destroy());
    const junk = `${"x".repeat(100)}\n`;
    for (let written = 0; filler.write(junk); written += 1) if (written > 100_000) throw new Error("the port never filled");
    await expect(motion.goal({ goal: "turn", degrees: 10 }, { timeoutMs: 5000 })).rejects.toThrow("line is busy");
    const heardBefore = controller.heard.length;
    expect(motion.stop()).toBe(true);
    controller.process.stdin.write("resume\n");
    await waitFor(() => controller.heard.slice(heardBefore).some((line) => / stop /.test(line)), 10_000);
    const numbers = ownerSequence(controller.heard.slice(heardFromThisLink));
    expect(numbers).toEqual(numbers.map((_, index) => (numbers[0] as number) + index));
  }, 30_000);
});

describe.skipIf(needsPosix(import.meta.url) || !hasPython)("a serial line whose reader dies", () => {
  it("ends the line, as an unplugged board's does, and writes nothing after it", async () => {
    // A pseudo-terminal cannot stand in for the unplug itself (on macOS its reader never sees the end), so the
    // reader is ended as an unplug ends it.
    const controller = await startPtyController();
    try {
      const line = await openSerialLine(controller.path);
      let ended = false;
      line.onClose(() => {
        ended = true;
      });
      const reader = spawnSync("pgrep", ["-P", String(process.pid), "-f", `cat ${controller.path}`], { encoding: "utf8" });
      const pid = Number(reader.stdout.trim().split("\n")[0]);
      expect(pid).toBeGreaterThan(0);
      process.kill(pid);
      await waitFor(() => ended, 10_000);
      expect(line.write("after\n")).toBe(false);
    } finally {
      stopPtyController(controller);
    }
  });
});

// A link needs a privilege on Windows that CI does not have.
describe.skipIf(needsPosix(import.meta.url))("a controller's port named by a link", () => {
  const directories = temporaryDirectories({ prefix: "tavi-ports-" });
  afterEach(() => directories.cleanup());

  it("is that port: the motion and the display controller cannot share it", () => {
    const directory = directories.create();
    const port = join(directory, "ttyACM0");
    const byId = join(directory, "usb-Espressif_board-if00");
    writeFileSync(port, "");
    symlinkSync(port, byId);
    expect(() => parseServe(["--motion-controller", port, "--display-controller", byId])).toThrow(/named once/);
  });
});

describe("stty's arguments", () => {
  it("name the device with -f on macOS and -F on Linux, and set the rate only when given", () => {
    expect(sttyArguments("/dev/cu.usbmodem1", undefined, "darwin")).toEqual([
      "-f",
      "/dev/cu.usbmodem1",
      "raw",
      "-echo",
      "cs8",
      "clocal",
      "-hupcl",
    ]);
    expect(sttyArguments("/dev/ttyUSB0", 115_200, "linux")).toEqual([
      "-F",
      "/dev/ttyUSB0",
      "raw",
      "-echo",
      "cs8",
      "clocal",
      "-hupcl",
      "115200",
    ]);
  });
});
