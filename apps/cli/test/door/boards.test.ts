import { createHash } from "node:crypto";

import type { DoorAdmission, DoorCable, LinkErrorCode, LinkServerMessage } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { openBoards, type AskAdmission, type BoardsOptions } from "../../src/features/door/boards.js";
import type { LinkConnection, LinkReader } from "../../src/features/door/connection.js";

/** The door's boards over an owner a test answers for. */
function door(options: { helloMs?: number } = {}) {
  const known = new Map<string, NonNullable<DoorAdmission["admitted"]>>();
  const asked: string[] = [];
  const log: string[] = [];
  const owner = { away: false, unplugged: false, code: "123456", hold: Promise.resolve() };
  const ask: AskAdmission = async (payload) => {
    asked.push(payload.action);
    await owner.hold;
    if (owner.away) throw new Error("no owner answers");
    if (payload.action === "pair" && payload.code === owner.code) {
      for (const [digest, { part }] of known) if (part === payload.client) known.delete(digest);
      known.set(payload.tokenSha256, { deviceId: "greenhouse", part: payload.client, folder: "/devices/greenhouse" });
    }
    if (payload.action === "plugged") return owner.unplugged ? {} : { admitted: { ...payload, folder: "/devices/greenhouse" } };
    const admitted = known.get(payload.tokenSha256);
    return admitted === undefined ? {} : { admitted };
  };
  const inside: string[] = [];
  const rooms: BoardsOptions["rooms"] = {
    join: ({ deviceId }, { slots }) => {
      inside.push(deviceId);
      return {
        refused: slots.flatMap(({ capability }) => (capability.cap === "wake" ? [{ id: "wake", reason: "later" as const }] : [])),
        welcomed: () => {},
        reader: { message: () => {}, frame: () => {}, refused: () => {}, closed: () => void inside.splice(inside.indexOf(deviceId), 1) },
      };
    },
  };
  const boards = openBoards({ ask, rooms, log: (line) => log.push(line), ...options });
  const dial = (cable?: DoorCable) => {
    let reader: LinkReader | undefined;
    const got: LinkServerMessage[] = [];
    const board = { got, closed: undefined as LinkErrorCode | "silently" | undefined };
    const connection: LinkConnection = {
      from: "192.168.1.30",
      send: (message) => got.push(message) > 0,
      sendFrame: () => true,
      read: (next) => (reader = next),
      halfTripMs: () => 0,
      close: (error) => {
        if (board.closed !== undefined) return;
        board.closed = error ?? "silently";
        reader?.closed();
      },
    };
    boards.take(connection, cable);
    const say = (message: object): void => reader?.message(message as Parameters<LinkReader["message"]>[0]);
    const hello = (proof: object, client = "ear", caps = 0): void =>
      say({ type: "hello", link: 1, client, class: "W", board: "test", caps, ...proof });
    return Object.assign(board, { say, hello, gone: () => reader?.closed(), garbled: () => reader?.refused("malformed") });
  };
  /** Pairs a board, and answers with its token. */
  const paired = async (client = "ear") => {
    const board = dial();
    board.hello({ pair: owner.code }, client);
    await waitFor(() => board.got.length === 2);
    const [first] = board.got;
    return { board, token: first?.type === "paired" ? first.token : "" };
  };
  return { boards, inside, owner, known, asked, log, dial, paired };
}

describe("a board at the door", () => {
  it("pairs once with a code, and comes back with the token it was given", async () => {
    const { dial, paired, known } = door();
    const { board, token } = await paired();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(board.got[1]).toEqual({ type: "welcome", room: "greenhouse", hub: 1 });
    expect([...known.keys()]).toEqual([createHash("sha256").update(token).digest("hex")]);
    board.gone();
    const again = dial();
    again.hello({ token });
    await waitFor(() => again.got.length > 0);
    expect(again.got).toEqual([{ type: "welcome", room: "greenhouse", hub: 1 }]);
  });

  it("is told that a code or a token is not good", async () => {
    const { dial } = door();
    for (const [proof, error] of [
      [{ pair: "000000" }, "pair"],
      [{ token: "0".repeat(64) }, "token"],
    ] as const) {
      const board = dial();
      board.hello(proof);
      await waitFor(() => board.closed !== undefined);
      expect([board.closed, board.got]).toEqual([error, []]);
    }
  });

  it("is told what of it is not taken, by name, before it is welcomed", async () => {
    const { dial, owner } = door();
    const board = dial();
    board.hello({ pair: owner.code }, "ear", 4);
    board.say({ type: "cap", cap: "input", id: "top", control: "button" });
    board.say({ type: "cap", cap: "input", id: "top", control: "mute" });
    board.garbled();
    board.say({ type: "cap", cap: "wake", word: "tavi" });
    await waitFor(() => board.got.length === 5);
    expect(board.got.slice(1)).toEqual([
      { type: "refuse", id: "top", reason: "duplicate" },
      { type: "refuse", id: "cap-2", reason: "malformed" },
      { type: "refuse", id: "wake", reason: "later" },
      { type: "welcome", room: "greenhouse", hub: 1 },
    ]);
  });

  it("is asked to dial again, and never to forget its token, while no owner can say", async () => {
    const { dial, paired, owner, log } = door();
    const { board, token } = await paired();
    board.gone();
    owner.away = true;
    const again = dial();
    again.hello({ token });
    await waitFor(() => again.closed !== undefined);
    expect(again.closed).toBe("busy");
    expect(log).toEqual(["door: ear at 192.168.1.30 was not let in: no owner answers"]);
  });

  it("is let go once it is not known, and told that it is connected already", async () => {
    const { boards, dial, paired, known, owner } = door();
    const { board, token } = await paired();
    const other = await paired("eye");
    const twin = dial();
    twin.hello({ token });
    await waitFor(() => twin.closed !== undefined);
    expect(twin.closed).toBe("busy");
    owner.away = true;
    await expect(boards.check()).rejects.toThrow("no owner answers");
    owner.away = false;
    expect(board.closed).toBeUndefined();
    known.delete(createHash("sha256").update(token).digest("hex"));
    await boards.check();
    expect([board.closed, other.board.closed]).toEqual(["token", undefined]);
  });

  it("gives its place to the board that is paired in its name", async () => {
    const { paired, inside } = door();
    const first = await paired();
    const second = await paired();
    expect([first.board.closed, second.board.closed]).toEqual(["token", undefined]);
    // The first one's end does not take the second one's place away.
    first.board.gone();
    const third = await paired();
    expect([second.board.closed, third.board.closed]).toEqual(["token", undefined]);
    // To its device there is one of them.
    expect(inside).toEqual(["greenhouse"]);
  });

  it("is let go when it says something else first, or goes on before it is welcomed", async () => {
    const { dial, asked } = door();
    const early = dial();
    early.say({ type: "say", id: 1, text: "hello" });
    expect(early.closed).toBe("order");
    const hasty = dial();
    hasty.hello({ token: "0".repeat(64) });
    hasty.say({ type: "say", id: 1, text: "hello" });
    expect(hasty.closed).toBe("order");
    expect(asked).toEqual(["credential"]);
  });

  it("is known on a cable by its port, whatever it calls itself, and by nothing it could show", async () => {
    const { boards, dial, owner, asked, inside } = door();
    const cable: DoorCable = { deviceId: "greenhouse", part: "cable", port: "/dev/ttyACM0", baud: 115_200 };
    const hello = { type: "hello", link: 1, client: "uno", class: "S", board: "uno-r3", caps: 1 };
    const board = dial(cable);
    // It was running before anybody listened: told so, it begins again.
    board.garbled();
    expect([board.got, board.closed]).toEqual([[{ type: "error", error: "malformed", fatal: false }], undefined]);
    board.say(hello);
    board.say({ type: "cap", cap: "input", id: "b1", control: "button" });
    // It reads its welcome when it comes to it.
    board.say({ type: "health", uptime: 1 });
    await waitFor(() => board.got.length === 2);
    expect(board.got[1]).toEqual({ type: "welcome", room: "greenhouse", hub: 1 });
    expect([board.closed, inside]).toEqual([undefined, ["greenhouse"]]);
    const proved = dial({ ...cable, part: "other" });
    proved.say({ ...hello, token: "0".repeat(64) });
    expect(proved.closed).toBeDefined();
    owner.unplugged = true;
    await boards.check();
    expect(board.closed).toBe("token");
    expect(asked).toEqual(["plugged", "plugged"]);
    // One of the network is no serial board.
    const networked = dial();
    networked.say(hello);
    expect(networked.closed).toBeDefined();
  });

  it("is let go when it takes too long, whoever it waits for", async () => {
    const { dial, owner, log } = door({ helloMs: 20 });
    let answer = (): void => undefined;
    owner.hold = new Promise((resolve) => (answer = resolve));
    const [silent, waiting] = [dial(), dial()];
    waiting.hello({ pair: owner.code });
    await waitFor(() => silent.closed !== undefined && waiting.closed !== undefined);
    answer();
    await owner.hold;
    await new Promise((resolve) => setImmediate(resolve));
    expect([silent.closed, waiting.closed, waiting.got]).toEqual(["silently", "silently", []]);
    await waitFor(() => log.length === 1);
    expect(log[0]).toContain("was gone before it got its token: run `tavi device pair greenhouse` again");
  });
});
