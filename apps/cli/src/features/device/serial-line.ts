import { type ChildProcess, execFile, spawn } from "node:child_process";
import { close as closeDescriptor, closeSync, constants, openSync, writeSync } from "node:fs";
import { isatty } from "node:tty";
import { promisify } from "node:util";

import { TaviError } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { type DeviceTime, type DeviceTimer, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * A USB serial device opened as a raw byte line, the same way on Node and on
 * Bun, with no native add-on. A `tty.ReadStream` on the descriptor works on
 * Node but fails at once with `EAGAIN` on Bun, and a blocking read through
 * `fs` parks a thread that hangs shutdown; so the device is read by one `cat`
 * child, which is event-driven and ends when the board is unplugged, and
 * written on the descriptor this process holds.
 *
 * The descriptor is opened `O_NOCTTY` (the port never becomes the owner's
 * controlling terminal) and `O_NONBLOCK` (a full output buffer fails a write
 * rather than blocking the event loop), and `stty` sets the line raw while it
 * is held, since macOS forgets a port's settings at its last close. Hanging
 * up kills the child and closes the descriptor, so a connect leaves nothing
 * open behind it.
 */
export interface SerialLine {
  /**
   * Write `text` now. False when it could not be: the output buffer is full (the caller drops or retries) or the
   * line is gone. A frame the device took only part of is finished before anything else is written.
   */
  write(text: string): boolean;
  onData(listener: (chunk: string) => void): void;
  /** The line ended: unplugged, the reader died, or `destroy`. Called once. */
  onClose(listener: () => void): void;
  destroy(): void;
}

/** The rates `--motion-baud` accepts: the standard ones every UART bridge and `stty` know. */
export const SERIAL_BAUD_RATES = [9_600, 19_200, 38_400, 57_600, 115_200, 230_400, 460_800, 921_600] as const;

export interface SerialLineOptions {
  /** The line's rate, for a board behind a UART bridge; a microcontroller's native USB ignores it. */
  readonly baud?: number;
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
}

/** How long `stty` may take before the open is given up. */
const STTY_TIMEOUT_MS = 5_000;
/** How soon the rest of a frame the device took only part of is written again. */
const FLUSH_RETRY_MS = 10;

const run = promisify(execFile);

/** `stty`'s arguments that set `path` raw, at `baud` when given: BSD's `-f` names the device on macOS, GNU's `-F` elsewhere. */
export function sttyArguments(path: string, baud: number | undefined, platform: NodeJS.Platform = process.platform): string[] {
  return [
    platform === "darwin" || platform === "freebsd" || platform === "openbsd" ? "-f" : "-F",
    path,
    "raw",
    "-echo",
    "cs8",
    // Ignore the modem lines (no carrier to wait for), and leave DTR up on close: dropping it resets many boards.
    "clocal",
    "-hupcl",
    ...(baud === undefined ? [] : [String(baud)]),
  ];
}

export async function openSerialLine(path: string, options: SerialLineOptions = {}): Promise<SerialLine> {
  if (process.platform === "win32")
    throw new TaviError("INVALID_INPUT", `${path}: a serial port is not opened on Windows; point the owner at a controller's socket`);
  const fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
  if (!isatty(fd)) {
    closeSync(fd);
    throw new TaviError("INVALID_INPUT", `${path} is neither a serial device nor a socket`);
  }
  try {
    await run("stty", sttyArguments(path, options.baud), { timeout: STTY_TIMEOUT_MS });
  } catch (error) {
    closeSync(fd);
    throw new TaviError("UNAVAILABLE", `${path} could not be set up as a serial line: ${errorMessage(error)}`);
  }

  const time = options.time ?? REAL_DEVICE_TIME;
  const dataListeners: ((chunk: string) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  let closed = false;
  /** What is left of a frame the device took only part of. */
  let pending: Buffer | undefined;
  let flushTimer: DeviceTimer | undefined;
  let reader: ChildProcess | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    if (flushTimer !== undefined) time.clearTimeout(flushTimer);
    reader?.kill();
    // Off the event loop: closing a port whose far end is gone, or whose output never drained, can block for
    // as long as the driver waits (indefinitely for a pseudo-terminal on macOS, 30 s for a Linux serial port).
    closeDescriptor(fd, () => {});
    for (const listener of closeListeners) listener();
  };

  /** Write `bytes`, keeping what the device did not take. False when nothing could be written (`EAGAIN`). */
  const put = (bytes: Buffer): boolean => {
    let written: number;
    try {
      written = writeSync(fd, bytes);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") return false;
      // Unplugged, or the port went bad: that ends the line, never the owner.
      close();
      return false;
    }
    pending = written < bytes.length ? bytes.subarray(written) : undefined;
    if (pending !== undefined) scheduleFlush();
    return true;
  };

  const flush = (): boolean => {
    if (pending === undefined) return true;
    const rest = pending;
    pending = undefined;
    if (!put(rest)) {
      pending = rest;
      scheduleFlush();
      return false;
    }
    return pending === undefined;
  };

  function scheduleFlush() {
    if (flushTimer !== undefined || closed) return;
    flushTimer = time.setTimeout(() => {
      flushTimer = undefined;
      if (!closed) flush();
    }, FLUSH_RETRY_MS);
    flushTimer.unref?.();
  }

  // One reader for both runtimes: `cat` blocks in its own process, and its pipe is event-driven here.
  const child = spawn("cat", [path], { stdio: ["ignore", "pipe", "ignore"] });
  reader = child;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const listener of dataListeners) listener(chunk);
  });
  child.on("error", close);
  child.on("exit", close);

  return {
    write: (text) => {
      if (closed || !flush()) return false;
      return put(Buffer.from(text, "utf8"));
    },
    onData: (listener) => dataListeners.push(listener),
    onClose: (listener) => {
      if (closed) listener();
      else closeListeners.push(listener);
    },
    destroy: close,
  };
}
