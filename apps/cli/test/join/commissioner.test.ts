import { createServer, type RequestListener } from "node:http";

import { JOIN_USER, JOIN_WRONG_CODES_MAX, readSetupCode, type JoinEndpoint, type JoinTicket } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { JOIN_UNIT } from "../../../../packages/contracts/test/fixtures/join-vectors.mjs";
import type { SerialLine } from "../../src/features/device/serial-line.js";
import { openUnitJoin, type ProvedUnit, type UnitJoin } from "../../src/features/join/commissioner.js";
import { openConsoleCarrier } from "../../src/features/join/console-carrier.js";
import { openHttpCarrier } from "../../src/features/join/http-carrier.js";
import { giveNetwork, listNetworks } from "../../src/features/join/networks.js";
import { encodeMessage } from "../../src/features/join/protobuf.js";
import { openUnitSession, type UnitCarrier } from "../../src/features/join/session.js";
import { CODE, simulatedUnit } from "./unit.js";

type Unit = ReturnType<typeof simulatedUnit>;

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function served(listener: RequestListener, answerMs?: number): Promise<{ carrier: UnitCarrier }> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const carrier = openHttpCarrier("127.0.0.1", (server.address() as { port: number }).port, answerMs);
  closing.push(() => {
    carrier.close();
    server.closeAllConnections();
    server.close();
  });
  return { carrier };
}
/** The unit on the network, as Espressif's HTTP carrier serves one: a session is known by its cookie. */
async function onNetwork(unit: Unit, hold = false): Promise<{ carrier: UnitCarrier; cookies: (string | undefined)[] }> {
  const cookies: (string | undefined)[] = [];
  const { carrier } = await served(
    (request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        if (hold) return;
        cookies.push(request.headers.cookie);
        const answer = unit.answer((request.url ?? "").slice(1) as JoinEndpoint, Buffer.concat(parts));
        // It says no by hanging up.
        if (answer === "refused") return void request.socket.destroy();
        if (request.headers.cookie === undefined) response.setHeader("set-cookie", "session=4711; HttpOnly");
        response.end(answer);
      });
    },
    hold ? 50 : undefined,
  );
  return { carrier, cookies };
}

/** The unit on a cable: its console logs as it goes, and `misses` says how many lines it hears nothing of at first. */
function onCable(unit: Unit, misses = 0, answerMs = 3_000) {
  let say = (_text: string): void => undefined;
  let unplug = (): void => undefined;
  const lines: string[] = [];
  const line: SerialLine = {
    write: (text) => {
      lines.push(text);
      if (lines.length <= misses) return lines.length > 1;
      const [, number, endpoint, body] = /^join (\d+) (\S+) (\S+)\n$/.exec(text) ?? [];
      const answer = unit.answer(endpoint as JoinEndpoint, Buffer.from(body === "-" ? "" : (body ?? ""), "base64"));
      const said = answer === "refused" ? "no" : `ok ${answer.length === 0 ? "-" : answer.toString("base64")}`;
      // In pieces, with the log before it and an answer to nothing.
      queueMicrotask(() => {
        for (const part of [`I (12) wifi: up\r\njoin 999 ok AAAA\r\nI (13) hea`, `join ${String(number)} ${said}`, "\r", "\n"]) say(part);
      });
      return true;
    },
    onData: (listener) => (say = listener),
    onClose: (listener) => (unplug = listener),
    destroy: () => unplug(),
  };
  return { carrier: openConsoleCarrier(line, answerMs), lines, unplug: () => unplug() };
}

const WRONG = { code: "00000001" };
const TICKET: JoinTicket = {
  type: "ticket",
  server: "0123456789abcdef",
  hint: "192.168.1.20:9443",
  root: Buffer.alloc(420, 3).toString("base64"),
  client: "coach",
  token: "7c".repeat(32),
};

async function proved(join: UnitJoin): Promise<ProvedUnit> {
  const proof = await join.prove({ code: CODE });
  if (proof.state !== "proved") throw new Error(proof.state);
  return proof.unit;
}

describe("joining a unit", () => {
  it.each(["network", "cable"])("reads what it says it is, proves its code and hands it the household's ticket, over a %s", async (way) => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(way === "network" ? (await onNetwork(unit)).carrier : onCable(unit).carrier);
    expect(join.says).toEqual(JOIN_UNIT);
    expect(unit.asked).toEqual(["proto-ver"]);
    const held = await proved(join);
    expect(held.says).toEqual(JOIN_UNIT);
    expect(await held.give(TICKET)).toBeUndefined();
    expect(unit.given).toEqual(TICKET);
    unit.kept = { type: "kept", refused: "joined" };
    expect(await held.give(TICKET)).toBe("joined");
  });

  it("is the same session to the unit, whichever connection it comes on", async () => {
    const { carrier, cookies } = await onNetwork(simulatedUnit());
    await proved(await openUnitJoin(carrier));
    expect(cookies).toEqual([undefined, "session=4711", "session=4711", "session=4711"]);
  });

  it.each(["network", "cable"])("is ended by five wrong codes, and not by four and the right one, over a %s", async (way) => {
    const unit = simulatedUnit();
    const { carrier } = way === "network" ? await onNetwork(unit) : onCable(unit);
    const join = await openUnitJoin(carrier);
    for (let left = JOIN_WRONG_CODES_MAX - 1; left > 0; left -= 1) expect(await join.prove(WRONG)).toEqual({ state: "wrong", left });
    await proved(join);
    for (let left = JOIN_WRONG_CODES_MAX - 1; left >= 0; left -= 1) expect(await join.prove(WRONG)).toEqual({ state: "wrong", left });
    const asked = unit.asked.length;
    expect(await join.prove({ code: CODE })).toEqual({ state: "wrong", left: 0 });
    expect(unit.asked).toHaveLength(asked);
  });

  it("is tried one code after another, however many are given at once", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(onCable(unit).carrier);
    const both = await Promise.all([join.prove({ code: CODE }), join.prove({ code: CODE })]);
    expect(both.map(({ state }) => state)).toEqual(["proved", "proved"]);
    const lefts = await Promise.all(Array.from({ length: 7 }, async () => await join.prove(WRONG)));
    expect(lefts).toEqual([4, 3, 2, 1, 0, 0, 0].map((left) => ({ state: "wrong", left })));
  });

  it("counts a code from when it was tried, whatever the answer", async () => {
    const unit = simulatedUnit();
    const { carrier } = onCable(unit);
    let asked = 0;
    const join = await openUnitJoin({
      ...carrier,
      // Every second message of the exchange is the proof.
      ask: async (endpoint, body) =>
        endpoint === "prov-session" && ++asked % 2 === 0 ? Buffer.from("ff", "hex") : await carrier.ask(endpoint, body),
    });
    for (let tried = 0; tried < JOIN_WRONG_CODES_MAX; tried += 1)
      await expect(join.prove({ code: CODE })).rejects.toThrow("cannot be read");
    expect(await join.prove({ code: CODE })).toEqual({ state: "wrong", left: 0 });
    expect(asked).toBe(2 * JOIN_WRONG_CODES_MAX);
  });

  it("asks nothing with a code that is none, and takes the button for the code of a unit with no other alone", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(onCable(unit).carrier);
    for (const by of [{ code: "" }, { code: "4815162" }, { code: "00000000" }, { button: true }] as const)
      await expect(join.prove(by)).rejects.toMatchObject({ i18n: { key: "error.join.badCode" } });
    unit.about = { prov: { sec_ver: 2, sec_patch_ver: 1 }, tavi: { ...JOIN_UNIT, proof: "button" } };
    const pressed = await openUnitJoin(onCable(unit).carrier);
    await expect(pressed.prove({ code: CODE })).rejects.toMatchObject({ i18n: { key: "error.join.pressButton" } });
    expect(unit.asked).toEqual(["proto-ver", "proto-ver"]);
    expect(await pressed.prove({ button: true })).toEqual({ state: "wrong", left: JOIN_WRONG_CODES_MAX - 1 });
  });

  it("waits for a unit that begins no session just now, which costs no try", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(onCable(unit).carrier);
    unit.shut = true;
    expect(await join.prove({ code: CODE })).toEqual({ state: "later" });
    unit.shut = false;
    expect(await join.prove(WRONG)).toEqual({ state: "wrong", left: JOIN_WRONG_CODES_MAX - 1 });
  });

  it("begins with nothing but a unit it can join, whose session gives no key away", async () => {
    const unit = simulatedUnit();
    const prov = { ver: "v1.1", sec_ver: 2, sec_patch_ver: 1, cap: [] };
    for (const [about, key] of [
      [{ prov }, "notUnit"],
      [{ prov, tavi: { ...JOIN_UNIT, unit: "me" } }, "notUnit"],
      [{ prov, tavi: { ...JOIN_UNIT, join: 2 } }, "newer"],
      [{ prov: { ...prov, sec_ver: 1 }, tavi: JOIN_UNIT }, "noSession"],
      [{ prov: { ...prov, sec_patch_ver: 0 }, tavi: JOIN_UNIT }, "noSession"],
    ] as const) {
      unit.about = about;
      await expect(openUnitJoin(onCable(unit).carrier), key).rejects.toMatchObject({ i18n: { key: `error.join.${key}` } });
    }
  });

  it("gives nothing to another unit than the one that was asked", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(onCable(unit).carrier);
    unit.inside = { ...JOIN_UNIT, unit: "ff".repeat(16) };
    await expect(join.prove({ code: CODE })).rejects.toMatchObject({ i18n: { key: "error.join.otherUnit" } });
  });
});

describe("a unit's network", () => {
  const joined = async (unit: Unit) => await proved(await openUnitJoin(onCable(unit).carrier));

  it("is one of those it hears, the strongest first and each once", async () => {
    expect(await (await joined(simulatedUnit())).networks()).toEqual([
      { name: "Кафе", strength: -48, open: true },
      { name: "Home", strength: -52, open: false },
    ]);
  });

  it("is left out when its name is not text", async () => {
    const heard = (name: string | Buffer) =>
      encodeMessage([
        [1, name],
        [3, 40],
      ]);
    const page = encodeMessage([
      [1, heard(Buffer.from([0xff, 0xfe]))],
      [1, heard("Home")],
    ]);
    const answers = [
      encodeMessage([
        [1, 1],
        [11, ""],
      ]),
      encodeMessage([
        [1, 3],
        [13, encodeMessage([[2, 2]])],
      ]),
      encodeMessage([
        [1, 5],
        [15, page],
      ]),
    ];
    expect(await listNetworks({ ask: async () => answers.shift() as Buffer })).toEqual([{ name: "Home", strength: 40, open: true }]);
  });

  const HOME = { name: "Home", password: "open sesame" };
  /** Its session itself, to be asked as often as a test likes. */
  const sessionWith = async (unit: Unit) => {
    const session = await openUnitSession(onCable(unit).carrier, JOIN_USER, CODE);
    if (typeof session === "string") throw new Error(session);
    return session;
  };

  it("is given to it, and it says whether it got on", async () => {
    const unit = simulatedUnit();
    unit.network = ["connected"];
    expect(await (await joined(unit)).giveNetwork(HOME)).toEqual({ state: "connected", address: "192.168.1.40" });
    expect(unit.heard).toEqual(["given", "applied", "connecting"]);
  });

  it("is asked for again after one it did not get on", async () => {
    const unit = simulatedUnit();
    unit.network = ["wrongPassword", "notFound", "connecting", "connected"];
    const session = await sessionWith(unit);
    const outcomes = [];
    for (let tried = 0; tried < 3; tried += 1) outcomes.push(await giveNetwork(session, HOME, { everyMs: 1 }));
    expect(outcomes).toEqual([
      { state: "refused", why: "password" },
      { state: "refused", why: "not-found" },
      { state: "connected", address: "192.168.1.40" },
    ]);
  });

  it("is not known to be taken until the unit says so", async () => {
    const answered = (status: Parameters<typeof encodeMessage>[0]) =>
      encodeMessage([
        [1, 1],
        [11, encodeMessage(status)],
      ]);
    // As Espressif's answers when it does not know, with nothing; one with an error; and one that never gets on.
    for (const odd of [answered([]), encodeMessage([[1, 1]]), answered([[1, 5]]), undefined]) {
      const unit = simulatedUnit();
      unit.network = [];
      unit.odd = odd;
      expect(await giveNetwork(await sessionWith(unit), HOME, { everyMs: 1, forMs: 40 })).toEqual({ state: "unknown" });
    }
  });

  it("is not known to have been taken by a unit that is gone meanwhile", async () => {
    const unit = simulatedUnit();
    const { carrier, unplug } = onCable(unit);
    const held = await proved(await openUnitJoin(carrier));
    const outcome = held.giveNetwork({ name: "Home", password: "open sesame" });
    await expect.poll(() => unit.heard).toContain("applied");
    unplug();
    expect(await outcome).toEqual({ state: "unknown" });
    await expect(held.networks()).rejects.toThrow("is over");
  });
});

describe("what carries it", () => {
  it("lets go of what it was asked when it is closed", async () => {
    const cable = onCable(simulatedUnit(), 100).carrier;
    const network = (await served(() => undefined)).carrier;
    for (const carrier of [cable, network]) {
      const asked = carrier.ask("proto-ver", Buffer.alloc(0));
      const ended = expect(asked).rejects.toMatchObject({ code: "UNAVAILABLE" });
      carrier.close();
      await ended;
    }
  });

  it("takes one question at a time to a console, and gives up on one that says nothing", async () => {
    const { carrier } = onCable(simulatedUnit(), 100, 60);
    const first = expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("the unit did not answer");
    await expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("still at the question before");
    await first;
  });

  it("takes any status but 200 for a no, and no answer that is cut off or too long", async () => {
    const ask = async (listener: RequestListener) => await (await served(listener)).carrier.ask("proto-ver", Buffer.alloc(0));
    expect(await ask((_request, response) => void response.writeHead(503).end("busy"))).toBe("refused");
    await expect(ask((_request, response) => void response.end(Buffer.alloc(20_000)))).rejects.toThrow("too long");
    await expect(
      ask((_request, response) => {
        response.writeHead(200, { "content-length": "100" });
        response.write("half", () => response.destroy());
      }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("asks a board that is restarting again, and says so when it is unplugged", async () => {
    const { carrier, lines, unplug } = onCable(simulatedUnit(), 2);
    await openUnitJoin(carrier);
    // The first was not taken by the port, the second was heard by nobody.
    expect(lines).toHaveLength(3);
    expect(new Set(lines).size).toBe(1);
    unplug();
    await expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("unplugged");
    await expect(onCable(simulatedUnit()).carrier.ask("tavi-join", Buffer.alloc(4_096))).rejects.toThrow("too much for one line");
  });

  it("gives up on a unit that does not answer", async () => {
    const { carrier } = await onNetwork(simulatedUnit(), true);
    await expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("the unit at 127.0.0.1 did not answer");
  });

  it("takes a code as it is printed or read out", () => {
    expect([readSetupCode("4815-1623"), readSetupCode(" 4815 1623 "), readSetupCode("4815162"), readSetupCode("4815162a")]).toEqual([
      CODE,
      CODE,
      undefined,
      undefined,
    ]);
  });
});
