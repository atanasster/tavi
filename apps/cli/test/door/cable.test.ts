import { readFileSync } from "node:fs";

import {
  canonicalJson,
  decodeLinkLine,
  encodeLinkLine,
  LinkServerWireSchema,
  type DoorCable,
  type LinkClientMessage,
  type LinkErrorCode,
  type LinkServerMessage,
  type LinkServerWire,
} from "@tavi/contracts";
import { delay, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import type { SerialLine } from "../../src/features/device/serial-line.js";
import { speakOnCable } from "../../src/features/door/cable.js";
import { openDoorCables } from "../../src/features/door/cables.js";
import type { LinkConnection } from "../../src/features/door/connection.js";
import type { LinkTimes } from "../../src/features/door/pulse.js";
import { deviceOf } from "../support/link-board.js";

interface LineCase {
  readonly name: string;
  readonly line: string;
}
const cases = JSON.parse(readFileSync(new URL("../../../../docs/schemas/vectors/link-lines.json", import.meta.url), "utf8")) as {
  readonly manifest: object;
  readonly frames: readonly (LineCase & { readonly from: "client" | "hub"; readonly message: object; readonly means?: object })[];
  readonly refused: readonly (LineCase & { readonly error: LinkErrorCode; readonly seq: number | null })[];
  readonly dropped: readonly (LineCase & { readonly maxLine: number })[];
};

const DEVICE = deviceOf(canonicalJson(cases.manifest));
/** A serial port a test holds the far end of. `full` is a buffer nobody empties. */
function port() {
  const written: string[] = [];
  const state = { full: false, gone: false, pulled: false, tries: 0 };
  let hears = (_chunk: string): void => {};
  const ends: (() => void)[] = [];
  const line: SerialLine = {
    write: (text) => {
      state.tries += 1;
      if (state.pulled) line.destroy();
      if (state.full || state.gone) return false;
      written.push(text);
      return true;
    },
    onData: (listener) => (hears = listener),
    onClose: (listener) => ends.push(listener),
    destroy: () => {
      if (state.gone) return;
      state.gone = true;
      for (const end of ends) end();
    },
  };
  return { line, written, state, says: (...lines: string[]) => hears(lines.map((one) => `${one}\n`).join("")) };
}

/** A board's cable, and each conversation the door had on it. */
function cable(times?: LinkTimes) {
  const far = port();
  const talks: { readonly connection: LinkConnection; readonly heard: LinkClientMessage[]; readonly refused: string[]; closed: number }[] =
    [];
  speakOnCable({
    port: "/dev/ttyACM0",
    line: far.line,
    times,
    take: (connection) => {
      const talk = { connection, heard: [] as LinkClientMessage[], refused: [] as string[], closed: 0 };
      talks.push(talk);
      connection.read({
        message: (message) => talk.heard.push(message),
        frame: () => {},
        refused: (why) => {
          talk.refused.push(why);
          connection.send({ type: "error", error: why, fatal: false });
        },
        closed: () => void talk.closed++,
      });
    },
  });
  const talk = () => talks.at(-1) ?? expect.fail("nobody was taken");
  /** What the board was sent, as it reads it: each with the number of its line. */
  const sent = (): readonly (readonly [number, LinkServerWire])[] =>
    far.written.map((text) => {
      const read = decodeLinkLine(text.trimEnd(), LinkServerWireSchema, 4_096);
      return read.ok ? [read.seq, read.message] : expect.fail(read.error);
    });
  return { ...far, talks, talk, sent };
}

const HELLO = encodeLinkLine(1, { type: "hello", link: 2, client: "uno", class: "S", board: "uno-r3", maxLine: 128 });

describe("the link on a cable", () => {
  it("reads each published line as its message, and writes each of its own as published", () => {
    const { says, talk, sent, written } = cable();
    const fromBoard = cases.frames.filter(({ from }) => from === "client");
    for (const { line } of fromBoard) {
      says(line);
      // It has said what it is by then.
      talk().connection.goBy(DEVICE);
    }
    expect(talk().heard).toEqual(
      fromBoard.flatMap(({ message, means = message }) => ("type" in means && means.type === "pong" ? [] : [means])),
    );
    const fromDoor = cases.frames.filter(({ from }) => from === "hub");
    for (const { message, means = message } of fromDoor) talk().connection.send(means as LinkServerMessage);
    expect(written).toEqual(fromDoor.map(({ line }) => `${line}\n`));
    expect(sent().map(([seq]) => seq)).toEqual(fromDoor.map((_, index) => index + 1));
  });

  it("answers each line it refuses with why, and which it was; one too long it drops", () => {
    for (const { name, line, error, seq } of cases.refused) {
      const { says, sent } = cable();
      says(HELLO, line);
      expect(sent(), name).toEqual([[1, { type: "error", error, fatal: false, ...(seq === null ? {} : { seq }) }]]);
    }
    for (const { name, line } of cases.dropped) {
      const { says, talk, sent } = cable();
      says(HELLO, line, encodeLinkLine(2, { type: "trusts", root: "5e".repeat(32) }));
      expect(
        talk().heard.map(({ type }) => type),
        name,
      ).toEqual(["hello", "trusts"]);
      expect(sent(), name).toEqual([]);
    }
  });

  it("goes on over a board that was refused, or that restarted, as another conversation", () => {
    const { says, talks, talk, sent } = cable();
    // It takes itself to have been let in: the computer restarted, and not the board.
    says(encodeLinkLine(7, { type: "pong", n: 3 }));
    expect(sent()).toEqual([[1, { type: "error", error: "order", fatal: false, seq: 7 }]]);
    says(HELLO);
    const first = talk();
    first.connection.close("token");
    expect(sent().at(-1)).toEqual([1, { type: "error", error: "token", fatal: true }]);
    expect([first.closed, talks.length, first.connection.send({ type: "ping", n: 1 })]).toEqual([1, 2, false]);
    says(HELLO);
    says(HELLO);
    expect(talks.map(({ heard, closed }) => [heard.length, closed])).toEqual([
      [1, 1],
      [1, 1],
      [1, 0],
    ]);
    talk().connection.send({ type: "welcome", room: "hall", hub: 2 });
    // Counted from one again.
    expect(sent().at(-1)?.[0]).toBe(1);
  });

  it("sends no line longer than the board reads, and keeps the order of what the port did not take", async () => {
    const { says, talk, sent, state } = cable();
    says(HELLO);
    const { connection } = talk();
    expect(connection.send({ type: "refuse", id: "x".repeat(32), reason: "later" })).toBe(true);
    expect(connection.send({ type: "reply", id: 1, text: "y".repeat(120), last: true } as never)).toBe(false);
    const before = sent().length;
    state.full = true;
    for (const n of [1, 2, 3]) expect(connection.send({ type: "ping", n })).toBe(true);
    expect(sent()).toHaveLength(before);
    state.full = false;
    await waitFor(() => sent().length === before + 3);
    expect(
      sent()
        .slice(before)
        .map(([, message]) => message),
    ).toEqual([1, 2, 3].map((n) => ({ type: "ping", n })));
  });

  it("reads a hello longer than the last one took, since another sketch may be on the board", () => {
    const { says, talks } = cable();
    says(HELLO);
    const longer = { type: "hello", link: 2, client: "u".repeat(32), class: "S", board: "b".repeat(32), maxLine: 1_024 } as const;
    const line = encodeLinkLine(1, longer);
    expect(line.length).toBeGreaterThan(128);
    says(line);
    expect(talks.map(({ heard }) => heard.length)).toEqual([1, 1]);
  });

  it("does not go on answering a port that echoes", () => {
    const { says, written } = cable();
    says(HELLO, "junk");
    for (let at = 0; at < written.length && at < 100; at += 1) says((written[at] ?? "").trimEnd());
    expect(written).toHaveLength(5);
  });

  it("writes no more once a write found the board unplugged", async () => {
    const { says, state, talk } = cable();
    says(HELLO);
    state.pulled = true;
    talk().connection.send({ type: "ping", n: 1 });
    expect([state.gone, state.tries]).toEqual([true, 1]);
    await delay(60);
    expect(state.tries).toBe(1);
  });

  it("is given up when nobody reads it, or its board is silent", async () => {
    const stuck = cable();
    stuck.says(HELLO);
    stuck.state.full = true;
    for (let n = 1; n < 5_000 && !stuck.state.gone; n += 1) stuck.talk().connection.send({ type: "ping", n });
    expect([stuck.state.gone, stuck.talks.length, stuck.talk().closed]).toEqual([true, 1, 1]);
    const silent = cable({ pingMs: 5, silentMs: 20 });
    silent.says(HELLO);
    await waitFor(() => silent.state.gone);
    expect([silent.talks.length, silent.talk().closed]).toEqual([1, 1]);
    expect(silent.sent().map(([, { type }]) => type)).toContain("ping");
  });
});

describe("the ports boards are on", () => {
  const CABLE: DoorCable = { port: "/dev/ttyACM0", baud: 115_200, board: "hall/cable" };

  it("are opened again when a board is back, each once, and what goes wrong is said once", async () => {
    const opened: ReturnType<typeof port>[] = [];
    const log: string[] = [];
    const taken: number[] = [];
    let there = false;
    const cables = openDoorCables({
      take: (_connection, { baud }) => taken.push(baud),
      log: (line) => log.push(line),
      reopenMs: 2,
      open: async () => {
        if (!there) throw new Error("no such port");
        const far = port();
        opened.push(far);
        return far.line;
      },
    });
    let asked = 0;
    cables.follow([CABLE]);
    cables.follow([CABLE]);
    await waitFor(() => log.length === 1 && ++asked > 5);
    expect(log).toEqual(["door: /dev/ttyACM0: could not be opened: no such port"]);
    there = true;
    await waitFor(() => opened.length === 1);
    opened[0]?.says(HELLO);
    opened[0]?.line.destroy();
    await waitFor(() => opened.length === 2);
    expect(log.slice(1)).toEqual([
      "door: /dev/ttyACM0: open, for hall/cable",
      "door: /dev/ttyACM0: closed; it is opened again once its board is back",
      "door: /dev/ttyACM0: open, for hall/cable",
    ]);
    cables.follow([CABLE]);
    expect(opened).toHaveLength(2);
    // The board there is said to be another now: opening its port again would restart it.
    opened[1]?.says(HELLO);
    cables.follow([{ ...CABLE, board: "hall/other" }]);
    cables.follow([{ port: CABLE.port, baud: CABLE.baud }]);
    expect(log.slice(4)).toEqual([
      "door: /dev/ttyACM0: open, for hall/other",
      "door: /dev/ttyACM0: open, for a board nobody has said yet what it is to be",
    ]);
    expect([opened.length, opened[1]?.state.gone]).toEqual([2, false]);
    // At another rate it is.
    cables.follow([{ ...CABLE, baud: 9_600 }]);
    expect(opened[1]?.state.gone).toBe(true);
    await waitFor(() => opened.length === 3);
    expect(taken).toEqual([115_200, 115_200, 9_600]);
    cables.follow([]);
    expect(opened[2]?.state.gone).toBe(true);
  });

  it("are said to be silent once, however often they are opened again, until a board speaks", async () => {
    const opened: ReturnType<typeof port>[] = [];
    const log: string[] = [];
    const cables = openDoorCables({
      take: () => {},
      log: (line) => log.push(line),
      reopenMs: 1,
      open: async () => {
        const far = port();
        opened.push(far);
        return far.line;
      },
    });
    cables.follow([CABLE]);
    for (let n = 1; n <= 4; n += 1) {
      await waitFor(() => opened.length === n);
      if (n < 4) opened[n - 1]?.line.destroy();
    }
    const open = "door: /dev/ttyACM0: open, for hall/cable";
    const silent = expect.stringContaining("its board did not say who it is");
    expect(log).toEqual([open, silent]);
    opened[3]?.says(HELLO);
    expect(log).toEqual([open, silent, open]);
    cables.follow([]);
  });

  it("are let go when they open after nobody wants them", async () => {
    const far = port();
    let open = (_line: SerialLine): void => {};
    const cables = openDoorCables({
      take: () => expect.fail("taken"),
      log: () => {},
      open: async () => await new Promise((resolve) => (open = resolve)),
    });
    cables.follow([CABLE]);
    cables.follow([]);
    open(far.line);
    await waitFor(() => far.state.gone);
  });
});
