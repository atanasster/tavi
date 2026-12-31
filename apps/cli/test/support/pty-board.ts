import { spawn, spawnSync } from "node:child_process";

import {
  decodeLinkLine,
  encodeLinkLine,
  LinkServerWireSchema,
  type LinkClientMessage,
  type LinkClientWire,
  type LinkServerMessage,
} from "@tavi/contracts";

import { boardSide } from "./link-board.js";

/** The far end of a pseudo-terminal: what comes on stdin is what the board says, and what it is told goes to stdout. */
const PTY = String.raw`
import os, pty, select, sys, tty
master, slave = pty.openpty()
tty.setraw(slave)
sys.stderr.write(os.ttyname(slave) + "\n")
sys.stderr.flush()
while True:
    ready, _, _ = select.select([master, 0], [], [])
    if 0 in ready:
        said = os.read(0, 4096)
        if not said:
            break
        os.write(master, said)
    if master in ready:
        try:
            os.write(1, os.read(master, 4096))
        except OSError:
            continue
`;

export const hasPython = spawnSync("python3", ["--version"]).status === 0;

/** A board on a serial port of this computer that is a pseudo-terminal. It answers pings, and says who it is when it is told to. */
export interface PtyBoard {
  readonly path: string;
  readonly messages: LinkServerMessage[];
  readonly send: (message: LinkClientMessage) => void;
  readonly unplug: () => void;
}

/** One that is what the manifest `text` says, and sends that when it is asked. */
export async function ptyBoard(hello: object, text: string): Promise<PtyBoard> {
  const child = spawn("python3", ["-c", PTY]);
  child.stdout.setEncoding("utf8");
  const path = await new Promise<string>((resolve) => child.stderr.once("data", (chunk: Buffer) => resolve(String(chunk).trim())));
  const messages: LinkServerMessage[] = [];
  const side = boardSide(text);
  let seq = 0;
  const say = (message: object): void => void child.stdin.write(`${encodeLinkLine(++seq, message as LinkClientWire)}\n`);
  const begin = (): void => {
    seq = 0;
    side.opening(hello).forEach(say);
  };
  let rest = "";
  child.stdout.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const read = decodeLinkLine(line, LinkServerWireSchema, 512);
      if (!read.ok) throw new Error(`the board was sent a line it cannot read: ${line}`);
      const { message } = read;
      messages.push(...side.fromWire(message));
      if (message.type === "ping") say({ type: "pong", n: message.n });
      if (message.type === "want") side.pieces(48).forEach(say);
      if (message.type === "error" && message.error === "order") begin();
    }
  });
  begin();
  return { path, messages, send: (message) => say(side.toWire(message)), unplug: () => void child.kill() };
}
