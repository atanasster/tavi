import { spawn, spawnSync } from "node:child_process";

import { decodeLinkLine, encodeLinkLine, LinkServerMessageSchema, type LinkClientMessage, type LinkServerMessage } from "@tavi/contracts";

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

export async function ptyBoard(hello: readonly LinkClientMessage[]): Promise<PtyBoard> {
  const child = spawn("python3", ["-c", PTY]);
  child.stdout.setEncoding("utf8");
  const path = await new Promise<string>((resolve) => child.stderr.once("data", (chunk: Buffer) => resolve(String(chunk).trim())));
  const messages: LinkServerMessage[] = [];
  let seq = 0;
  const send = (message: LinkClientMessage): void => void child.stdin.write(`${encodeLinkLine(++seq, message)}\n`);
  const begin = (): void => {
    seq = 0;
    hello.forEach(send);
  };
  let rest = "";
  child.stdout.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const read = decodeLinkLine(line, LinkServerMessageSchema, 512);
      if (!read.ok) throw new Error(`the board was sent a line it cannot read: ${line}`);
      messages.push(read.message);
      if (read.message.type === "ping") send({ type: "pong", n: read.message.n });
      if (read.message.type === "error" && read.message.error === "order") begin();
    }
  });
  begin();
  return { path, messages, send, unplug: () => void child.kill() };
}
