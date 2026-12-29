import { createHash } from "node:crypto";

import type { BoardCable, DoorAdmission, DoorAsked, LinkErrorCode, LinkServerMessage } from "@tavi/contracts";
import { delay, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { openBoards, type AskAdmission, type BoardsOptions } from "../../src/features/door/boards.js";
import type { LinkConnection, LinkReader } from "../../src/features/door/connection.js";

/** The door's boards over an owner a test answers for. */
function door(options: { helloMs?: number } = {}) {
  const known = new Map<string, NonNullable<DoorAdmission["admitted"]>>();
  /** The units that wait, by their tokens' digests; and what each said it is. */
  const waiting = new Map<string, string>();
  /** The units that were let go, by their tokens' digests. */
  const released = new Set<string>();
  const left: string[] = [];
  const described: { unitId: string; digest: string; text?: string }[] = [];
  const asked: string[] = [];
  const log: string[] = [];
  const owner = {
    away: false,
    unplugged: false,
    /** A person said what the board on the cable is. */
    said: true,
    code: "123456",
    ticket: "7c".repeat(32),
    hold: Promise.resolve(),
    refusesText: false,
    /** It makes the number of a unit that said its value. */
    numbers: true,
    told: { server: "0123456789abcdef", name: "Tavi 0123" } as DoorAsked,
    next: undefined as string | undefined,
  };
  const trusted: (readonly [tokenSha256: string, root: string])[] = [];
  const ask: AskAdmission = async (payload) => {
    asked.push(payload.action);
    await owner.hold;
    if (owner.away) throw new Error("no owner answers");
    if (payload.action === "pair" && payload.code === owner.code) {
      for (const [digest, { part }] of known) if (part === payload.client) known.delete(digest);
      known.set(payload.tokenSha256, { deviceId: "greenhouse", part: payload.client, folder: "/devices/greenhouse" });
    }
    if (payload.action === "join" && payload.ticket === owner.ticket) {
      for (const [digest, unitId] of waiting) if (unitId === payload.unit.id) waiting.delete(digest);
      waiting.set(payload.tokenSha256, payload.unit.id);
    }
    if (payload.action === "plugged") {
      if (owner.unplugged) return {};
      return owner.said
        ? { admitted: { deviceId: "greenhouse", part: "cable", folder: "/devices/greenhouse" } }
        : { waits: { unitId: "5e".repeat(16) } };
    }
    const admitted = known.get(payload.tokenSha256);
    const unitId = waiting.get(payload.tokenSha256);
    if (released.has(payload.tokenSha256)) return { released: true };
    return admitted !== undefined ? { admitted } : unitId !== undefined ? { waits: { unitId } } : {};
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
  const describeUnit: BoardsOptions["describe"] = async (manifest) => {
    if (manifest.text !== undefined && owner.refusesText) throw new Error("the manifest is refused");
    described.push(manifest);
    return manifest.text === undefined && !described.some(({ text }) => text !== undefined);
  };
  const asking: Parameters<BoardsOptions["asked"]>[0][] = [];
  const revealed: Parameters<BoardsOptions["reveals"]>[0][] = [];
  const boards = openBoards({
    ask,
    asked: async (unit) => {
      asking.push(unit);
      await owner.hold;
      if (owner.away) throw new Error("the owner is away");
      return owner.told;
    },
    reveals: async (value) => {
      revealed.push(value);
      await owner.hold;
      if (owner.away) throw new Error("the owner is away");
      return { numbered: owner.numbers };
    },
    describe: describeUnit,
    nextRoot: () => owner.next,
    trusts: async (tokenSha256, root) => {
      if (owner.away) throw new Error("the owner is away");
      trusted.push([tokenSha256, root]);
    },
    left: async (tokenSha256) => {
      if (owner.away) throw new Error("the owner is away");
      left.push(tokenSha256);
    },
    rooms,
    log: (line) => log.push(line),
    ...options,
  });
  const dial = (cable?: BoardCable, from = "192.168.1.30", certificate?: Uint8Array) => {
    let reader: LinkReader | undefined;
    const got: LinkServerMessage[] = [];
    const board = { got, closed: undefined as LinkErrorCode | "silently" | undefined };
    const connection: LinkConnection = {
      from,
      certificate,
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
  /** A unit that joined with a ticket and waits, and its token's digest. */
  const joined = async (id = "0a".repeat(16), manifest?: { digest: string; bytes: number }) => {
    const board = dial();
    const unit = { id, kind: "bench", store: "open" };
    board.hello({ ticket: owner.ticket, unit }, "coach", manifest === undefined ? 0 : 1);
    if (manifest !== undefined) board.say({ type: "cap", cap: "manifest", ...manifest });
    await waitFor(() => board.got.some(({ type }) => type === "waiting"));
    const [first] = board.got;
    const token = first?.type === "paired" ? first.token : "";
    return { board, token, tokenSha256: createHash("sha256").update(token).digest("hex") };
  };
  return { boards, inside, owner, known, waiting, released, left, described, trusted, asked, asking, revealed, log, dial, paired, joined };
}

describe("a unit that joins with a ticket", () => {
  const bench = { deviceId: "coach", part: "coach", folder: "/devices/coach" };

  it("waits on the connection it came on, and is welcomed there once a person says what it is to be", async () => {
    const { boards, joined, known, waiting, inside, dial } = door({ helloMs: 20 });
    const { board, token, tokenSha256 } = await joined();
    expect(board.got.map(({ type }) => type)).toEqual(["paired", "waiting"]);
    // For as long as that takes.
    await delay(40);
    await boards.check();
    expect([board.closed, board.got.length, inside]).toEqual([undefined, 2, []]);
    // It is here already, and dials again: a board that restarted.
    const twin = dial();
    twin.hello({ token });
    await waitFor(() => twin.closed !== undefined);
    expect(twin.closed).toBe("busy");
    known.set(tokenSha256, bench);
    waiting.clear();
    await boards.check();
    expect(board.got.at(-1)).toEqual({ type: "welcome", room: "coach", hub: 1 });
    expect([board.closed, inside]).toEqual([undefined, ["coach"]]);
  });

  it("has the owner call back a unit that asks to be added, tells it what came of that and lets it go", async () => {
    const { dial, owner, asking, asked, log, inside } = door();
    const asks = { type: "asks", link: 1, unit: "0a".repeat(16), port: 80 };
    const board = dial(undefined, "fe80::1%en0");
    board.say(asks);
    await waitFor(() => board.closed !== undefined);
    // From where it dialled, whatever it says; and it is let in nowhere.
    expect(asking).toEqual([{ unit: asks.unit, address: "fe80::1", port: 80 }]);
    expect([board.closed, board.got]).toEqual(["silently", [{ type: "asked", server: "0123456789abcdef", name: "Tavi 0123" }]]);
    owner.told = { ...owner.told, refused: "full" };
    const second = dial();
    second.say(asks);
    await waitFor(() => second.closed !== undefined);
    expect(second.got).toMatchObject([{ type: "asked", refused: "full" }]);
    owner.away = true;
    const third = dial();
    third.say(asks);
    await waitFor(() => third.closed !== undefined);
    expect([third.closed, third.got]).toEqual(["busy", []]);
    // One that asks on a cable has no address to be called back at.
    const cabled = dial({ port: "/dev/ttyACM0" } as BoardCable);
    cabled.say(asks);
    expect(cabled.closed).toBe("order");
    expect([asked, log, inside, asking.length]).toEqual([[], [], [], 3]);
  });

  describe("and would show a number", () => {
    const asks = { type: "asks", link: 1, unit: "0a".repeat(16), port: 80, commit: "5c".repeat(32) };
    const reveal = { type: "reveal", nonce: "a1".repeat(32) };
    const from = { unit: asks.unit, address: "192.168.1.30", port: 80 };
    const SHOWN = Buffer.from("shown");
    const numbered = () => {
      const made = door();
      made.owner.told = { ...made.owner.told, nonce: "b2".repeat(32) };
      return { ...made, dial: () => made.dial(undefined, undefined, SHOWN) };
    };

    it("says its value once it has the server's, and is told that its number is shown", async () => {
      const { dial, asking, revealed } = numbered();
      const board = dial();
      board.say(asks);
      await waitFor(() => board.got.length === 1);
      expect([board.got, board.closed]).toEqual([
        [{ type: "asked", server: "0123456789abcdef", name: "Tavi 0123", nonce: "b2".repeat(32) }],
        undefined,
      ]);
      board.say(reveal);
      await waitFor(() => board.closed !== undefined);
      expect(asking).toEqual([{ ...from, commit: asks.commit }]);
      expect(revealed).toEqual([{ ...from, nonce: reveal.nonce, certificate: SHOWN.toString("base64") }]);
      expect([board.got.at(-1), board.closed]).toEqual([{ type: "numbered" }, "silently"]);
    });

    it("is let go for a value it was not held to, one that comes too early or twice, and for saying none", async () => {
      const { dial, owner, revealed } = numbered();
      const early = dial();
      early.say(asks);
      early.say(reveal);
      expect(early.closed).toBe("order");
      const twice = dial();
      twice.say(asks);
      await waitFor(() => twice.got.length === 1);
      twice.say(reveal);
      twice.say(reveal);
      expect(twice.closed).toBe("order");
      owner.numbers = false;
      const other = dial();
      other.say(asks);
      await waitFor(() => other.got.length === 1);
      other.say(reveal);
      await waitFor(() => other.closed !== undefined);
      expect([other.closed, other.got.length]).toEqual(["malformed", 1]);
      expect(revealed).toHaveLength(2);
      const slow = door({ helloMs: 20 });
      slow.owner.told = { ...slow.owner.told, nonce: "b2".repeat(32) };
      const silent = slow.dial(undefined, undefined, SHOWN);
      silent.say(asks);
      await waitFor(() => silent.closed !== undefined);
      expect([silent.closed, slow.revealed]).toEqual(["silently", []]);
    });

    it("is told that the owner is away, and nothing once it is gone itself", async () => {
      const { dial, owner, revealed } = numbered();
      const board = dial();
      board.say(asks);
      await waitFor(() => board.got.length === 1);
      owner.away = true;
      board.say(reveal);
      await waitFor(() => board.closed !== undefined);
      expect([board.closed, board.got.length]).toEqual(["busy", 1]);
      owner.away = false;
      const left = dial();
      left.say(asks);
      await waitFor(() => left.got.length === 1);
      let go = (): void => {};
      owner.hold = new Promise((resolve) => (go = resolve));
      left.say(reveal);
      await waitFor(() => revealed.length === 2);
      left.gone();
      go();
      await delay(20);
      expect(left.got).toHaveLength(1);
    });

    it("shows its code to a door that cannot say what certificate it showed", async () => {
      const { dial, asking, owner } = door();
      const board = dial();
      board.say(asks);
      await waitFor(() => board.closed !== undefined);
      expect(asking).toEqual([from]);
      expect(board.got).toEqual([{ type: "asked", ...owner.told }]);
    });
  });

  it("tells a unit that left while it was called back nothing, and one that says more that it is out of turn", async () => {
    const { dial, owner } = door();
    let answer = (): void => undefined;
    owner.hold = new Promise<void>((resolve) => (answer = resolve));
    const asks = { type: "asks", link: 1, unit: "0a".repeat(16), port: 80 };
    const [left, eager] = [dial(), dial()];
    left.say(asks);
    left.gone();
    eager.say(asks);
    eager.say(asks);
    answer();
    await delay(5);
    expect([left.got, eager.got, eager.closed]).toEqual([[], [], "order"]);
  });

  it("comes back to its place in the wait with its token, and gives it up when it joins again", async () => {
    const { joined, dial } = door();
    const first = await joined();
    first.board.gone();
    const again = dial();
    again.hello({ token: first.token }, "coach");
    await waitFor(() => again.got.length > 0);
    expect(again.got).toEqual([{ type: "waiting" }]);
    const second = await joined();
    expect([again.closed, second.board.closed]).toEqual(["token", undefined]);
  });

  it("is told when its ticket is no good, and when it was turned away", async () => {
    const { boards, joined, owner, waiting, dial } = door();
    const { board } = await joined();
    waiting.clear();
    await boards.check();
    expect(board.closed).toBe("token");
    owner.ticket = "0".repeat(64);
    const late = dial();
    late.hello({ ticket: "7c".repeat(32), unit: { id: "0a".repeat(16), kind: "bench", store: "open" } });
    await waitFor(() => late.closed !== undefined);
    expect([late.closed, late.got]).toEqual(["pair", []]);
  });

  it("takes the place it is given from whoever has it, and leaves it to itself", async () => {
    const { boards, joined, known, waiting, released, dial, asked } = door();
    // It was let in and dialled again before the door looked: the newer connection is the one.
    const first = await joined();
    known.set(first.tokenSha256, bench);
    waiting.clear();
    const again = dial();
    again.hello({ token: first.token }, "coach");
    await waitFor(() => again.got.some(({ type }) => type === "welcome"));
    await boards.check();
    expect([first.board.closed, again.closed]).toEqual(["busy", undefined]);
    // Another is given that place once the board there was asked about.
    const other = await joined("0b".repeat(16));
    const place = known.get(first.tokenSha256);
    const checked = asked.length;
    const checking = boards.check();
    await waitFor(() => asked.length > checked);
    known.delete(first.tokenSha256);
    released.add(first.tokenSha256);
    known.set(other.tokenSha256, place ?? bench);
    waiting.clear();
    await checking;
    expect([again.got.at(-1), again.closed]).toEqual([{ type: "released" }, "token"]);
    expect([other.board.closed, other.board.got.at(-1)?.type]).toEqual([undefined, "welcome"]);
  });

  it("is asked again what it is, when the owner could not be told", async () => {
    const { boards, joined, described, owner, log } = door();
    const text = '{"manifest":1}';
    const { board } = await joined(undefined, { digest: createHash("sha256").update(text).digest("hex"), bytes: text.length });
    const wants = () => board.got.filter(({ type }) => type === "want").length;
    await waitFor(() => wants() === 1);
    // It is under way: not asked for twice.
    await boards.check();
    expect(wants()).toBe(1);
    owner.refusesText = true;
    board.say({ type: "manifest", n: 0, text, last: true });
    await waitFor(() => log.length === 1);
    owner.refusesText = false;
    await boards.check();
    await waitFor(() => wants() === 2);
    board.say({ type: "manifest", n: 0, text, last: true });
    await waitFor(() => described.some((one) => one.text === text));
    await boards.check();
    await delay(5);
    expect(wants()).toBe(2);
  });

  it("says what it is while it waits, once, and nothing else", async () => {
    const { joined, described, owner, log } = door();
    const text = '{"manifest":1}';
    const manifest = { digest: createHash("sha256").update(text).digest("hex"), bytes: text.length };
    const piece = { type: "manifest", n: 0, text, last: true };
    const id = "0a".repeat(16);
    const { board } = await joined(id, manifest);
    await waitFor(() => board.got.some(({ type }) => type === "want"));
    owner.refusesText = true;
    board.say(piece);
    await waitFor(() => log.length === 1);
    expect(log).toEqual(["door: what unit 0a0a0a0a says it is was not taken: the manifest is refused"]);
    // Nobody asked for it a second time.
    board.say(piece);
    expect(board.got.at(-1)).toEqual({ type: "error", error: "malformed", fatal: false });
    owner.refusesText = false;
    const other = await joined("0b".repeat(16), manifest);
    await waitFor(() => other.board.got.some(({ type }) => type === "want"));
    other.board.say(piece);
    await waitFor(() => described.some((one) => one.text === text));
    // One like it is asked for nothing.
    const third = await joined("0c".repeat(16), manifest);
    await waitFor(() => described.length === 4);
    expect(third.board.got.map(({ type }) => type)).toEqual(["paired", "waiting"]);
    third.board.say({ type: "say", id: 1, text: "hello" });
    expect(third.board.closed).toBe("order");
  });
});

describe("a unit that leaves", () => {
  const unit = { id: "0a".repeat(16), kind: "bench", store: "open" };
  const end = (board: { got: object[]; closed: unknown }) => [board.got.at(-1), board.closed];

  it("is told so where it is connected, and in answer to its hello at any later time", async () => {
    const { boards, joined, known, waiting, released, dial } = door();
    const { board, token, tokenSha256 } = await joined();
    released.add(tokenSha256);
    await boards.check();
    expect(end(board)).toEqual([{ type: "released" }, "token"]);
    waiting.clear();
    known.set(tokenSha256, { deviceId: "hall", part: "coach", folder: "/devices/hall" });
    released.clear();
    const settled = dial();
    settled.hello({ token, unit }, "coach");
    await waitFor(() => settled.got.length > 0);
    released.add(tokenSha256);
    await boards.check();
    expect(end(settled)).toEqual([{ type: "released" }, "token"]);
    const later = dial();
    later.hello({ token, unit }, "coach");
    await waitFor(() => later.closed !== undefined);
    expect([later.got, later.closed]).toEqual([[{ type: "released" }], "token"]);
  });

  it("says that it is reset, waiting or let in; a board with no id of its own has nothing to leave with", async () => {
    const { joined, known, left, dial, paired, log, owner } = door();
    const { board, tokenSha256 } = await joined();
    board.say({ type: "leaving" });
    const token = "5b".repeat(32);
    const mine = createHash("sha256").update(token).digest("hex");
    known.set(mine, { deviceId: "hall", part: "coach", folder: "/devices/hall" });
    const settled = dial();
    settled.hello({ token, unit }, "coach");
    await waitFor(() => settled.got.length > 0);
    settled.say({ type: "leaving" });
    expect(left).toEqual([tokenSha256, mine]);
    owner.away = true;
    settled.say({ type: "leaving" });
    await waitFor(() => log.length === 1);
    expect(log[0]).toContain("hall/coach was reset was not noted");
    owner.away = false;
    const ear = await paired();
    ear.board.say({ type: "leaving" });
    expect(ear.board.got.at(-1)).toEqual({ type: "error", error: "malformed", fatal: false });
    expect(left).toHaveLength(2);
  });
});

describe("a new root", () => {
  it("is sent to each unit once on a connection, and is written down as the unit trusts it", async () => {
    const { boards, known, owner, trusted, dial } = door();
    const token = "5b".repeat(32);
    const tokenSha256 = createHash("sha256").update(token).digest("hex");
    known.set(tokenSha256, { deviceId: "hall", part: "coach", folder: "/devices/hall" });
    const unit = { id: "0a".repeat(16), kind: "bench", store: "open" };
    const board = dial();
    board.hello({ token, unit }, "coach");
    await waitFor(() => board.got.some(({ type }) => type === "welcome"));
    const root = Buffer.from("a root").toString("base64");
    owner.next = root;
    await boards.check();
    await boards.check();
    expect(board.got.filter(({ type }) => type === "root")).toEqual([{ type: "root", root }]);
    const digest = createHash("sha256").update("a root").digest("hex");
    for (const said of ["0".repeat(64), digest, digest]) board.say({ type: "trusts", root: said });
    expect(trusted).toEqual([[tokenSha256, digest]]);
    expect(board.got.filter(({ type }) => type === "error")).toHaveLength(2);
    // It is told with its welcome from then on; a board that says no id of its own is told nothing.
    board.gone();
    for (const [hello, type] of [
      [{ token, unit }, "root"],
      [{ token }, "welcome"],
    ] as const) {
      const again = dial();
      again.hello(hello, "coach");
      await waitFor(() => again.got.some((one) => one.type === "welcome"));
      expect(again.got.at(-1)?.type).toBe(type);
      // Once the new root is in force, a unit comes back under it; for the other nothing has changed.
      boards.redial();
      expect(again.closed).toBe(type === "root" ? "busy" : undefined);
      again.gone();
    }
  });

  it("is sent again to a unit whose answer the owner did not hear", async () => {
    const { boards, known, owner, trusted, dial, log } = door();
    const token = "5b".repeat(32);
    known.set(createHash("sha256").update(token).digest("hex"), { deviceId: "hall", part: "coach", folder: "/devices/hall" });
    owner.next = Buffer.from("a root").toString("base64");
    const board = dial();
    board.hello({ token, unit: { id: "0a".repeat(16), kind: "bench", store: "open" } }, "coach");
    const sent = () => board.got.filter(({ type }) => type === "root").length;
    await waitFor(() => sent() === 1);
    const root = createHash("sha256").update("a root").digest("hex");
    owner.away = true;
    board.say({ type: "trusts", root });
    await waitFor(() => log.length === 1);
    owner.away = false;
    await boards.check();
    expect(sent()).toBe(2);
    board.say({ type: "trusts", root });
    await waitFor(() => trusted.length === 1);
  });
});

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
    const cable: BoardCable = { port: "/dev/ttyACM0", baud: 115_200 };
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
    const proved = dial(cable);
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

  it("waits on a cable until a person says what it is, and is hung up on for nothing that it says meanwhile", async () => {
    const { boards, dial, owner, inside, described } = door();
    owner.said = false;
    const board = dial({ port: "/dev/ttyACM0", baud: 115_200 });
    board.say({ type: "hello", link: 1, client: "uno", class: "S", board: "uno-r3", caps: 1 });
    board.say({ type: "cap", cap: "manifest", digest: "ab".repeat(32), bytes: 90 });
    await waitFor(() => board.got.length === 2);
    expect(board.got.map(({ type }) => type)).toEqual(["waiting", "want"]);
    expect(described).toEqual([{ unitId: "5e".repeat(16), digest: "ab".repeat(32) }]);
    board.say({ type: "health", uptime: 1 });
    board.say({ type: "input", id: "b1", event: "press", ageMs: 0 });
    await boards.check();
    expect([board.closed, inside]).toEqual([undefined, []]);
    owner.said = true;
    await boards.check();
    expect([board.got.at(-1), inside]).toEqual([{ type: "welcome", room: "greenhouse", hub: 1 }, ["greenhouse"]]);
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
