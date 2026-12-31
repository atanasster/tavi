import { X509Certificate } from "node:crypto";
import type { TLSSocket } from "node:tls";

import { LINK_VERSION, type JoinTicket } from "@tavi/contracts";
import { matchCommit, matchNonce, matchOf } from "@tavi/joining";
import { NODE_JOIN } from "@tavi/joining/node";
import { freePort, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { JOIN_UNIT } from "../../../../packages/contracts/test/fixtures/join-vectors.mjs";
import { openBoards } from "../../src/features/door/boards.js";
import { openDoorListener } from "../../src/features/door/listener.js";
import { amongOthers } from "../../src/features/join/numbers.js";
import { createUnitJoiner } from "../../src/features/join/owner.js";
import { dialDoor, household } from "../support/link-client.js";
import { closeAll, CODE, onNetwork, simulatedUnit, type Unit } from "./unit.js";

const running: (() => unknown)[] = [];
afterEach(async () => {
  closeAll();
  for (const stop of running.splice(0).reverse()) await stop();
});

const MINUTE = 60_000;
const SERVER = "0123456789abcdef";
const TICKET: JoinTicket = {
  type: "ticket",
  server: SERVER,
  root: Buffer.alloc(420, 3).toString("base64"),
  client: "board-1",
  token: "7c".repeat(32),
};
const SHOWN = Buffer.from("the certificate it was shown");

/** An owner that a unit on the network asks, and that unit's half of the number. */
async function asking(unit: Unit = simulatedUnit()) {
  const { at } = await onNetwork(unit);
  const [address = "", port] = at.split(":");
  const place = { unit: JOIN_UNIT.unit, address, port: Number(port) };
  const clock = { ms: 0 };
  const made = { tickets: 0 };
  const joiner = createUnitJoiner({
    addresses: () => [],
    own: () => ["192.168.1.5"],
    now: () => clock.ms,
    warn: () => expect.fail("anybody could fill the log"),
    near: () => true,
  });
  /** A person has it ask with a value of its own, and it shows a number; `certificate` is the one it was shown. */
  const shows = async (certificate: Uint8Array = SHOWN) => {
    const nonce = matchNonce(NODE_JOIN);
    const commit = matchCommit(NODE_JOIN, place.unit, nonce);
    const { nonce: serverNonce = "" } = await joiner.asks({ ...place, commit });
    const { number, secret } = matchOf(NODE_JOIN, { unit: place.unit, server: SERVER, certificate, unitNonce: nonce, serverNonce });
    const said = { ...place, server: SERVER, nonce, certificate: SHOWN };
    return { commit, nonce, serverNonce, number, secret, said };
  };
  const which = { at, unit: JOIN_UNIT.unit };
  const pick = async (number: string) =>
    await joiner.join({ ...which, number }, async () => {
      made.tickets += 1;
      return TICKET;
    });
  return { unit, joiner, place, clock, made, shows, which, pick };
}

describe("the number of a unit that asks", () => {
  it("is found among two others, waits for the yes on the unit, and brings it in", async () => {
    const { unit, joiner, shows, which, pick, made } = await asking();
    const { number, secret, said } = await shows();
    expect(joiner.numbers(which)).toEqual([]);
    expect(joiner.reveals(said)).toBe(true);
    const among = joiner.numbers(which);
    expect(among).toHaveLength(3);
    expect(among).toContain(number);
    // The same ones in the same places, however often they are looked at.
    expect(joiner.numbers(which)).toEqual(among);
    unit.shut = true;
    for (let times = 0; times < 8; times += 1) expect(await pick(number)).toEqual({ state: "later" });
    expect([made.tickets, joiner.asking().length]).toEqual([0, 1]);
    await expect(joiner.join({ ...which, number, code: CODE }, async () => TICKET)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    unit.shut = false;
    unit.secret = secret;
    expect(await pick(number)).toEqual({ state: "joined", unit: JOIN_UNIT.unit });
    expect(unit.given).toMatchObject({ server: SERVER, token: TICKET.token });
    expect([joiner.asking(), joiner.numbers(which)]).toEqual([[], []]);
  });

  it("is over with a wrong one, which nobody is asked about at the unit, until another is asked for there", async () => {
    const { unit, joiner, place, shows, which, pick } = await asking();
    const first = await shows();
    joiner.reveals(first.said);
    const calls = unit.asked.length;
    const wrong = joiner.numbers(which).find((number) => number !== first.number) ?? "";
    expect(await pick(wrong)).toEqual({ state: "wrong", left: 0 });
    expect([unit.asked.length, joiner.asking(), joiner.numbers(which)]).toEqual([calls, [], []]);
    // Nor is the right one good any more.
    await expect(pick(first.number)).rejects.toMatchObject({ i18n: { key: "error.join.numberOver" } });
    expect(await joiner.asks({ ...place, commit: first.commit })).toEqual({ refused: "declined" });
    const second = await shows();
    expect(joiner.reveals(second.said)).toBe(true);
    expect(joiner.numbers(which)).toContain(second.number);
    joiner.noneOfThem(which);
    expect(joiner.asking()).toEqual([]);
    expect(await joiner.asks({ ...place, commit: second.commit })).toEqual({ refused: "declined" });
    // It shows its code instead.
    expect(await joiner.asks(place)).toEqual({});
    expect(joiner.asking()).toHaveLength(1);
    expect(joiner.numbers(which)).toEqual([]);
  });

  it("is another where somebody stands between the two, and theirs is no way in", async () => {
    const { unit, joiner, shows, which, pick, made } = await asking();
    const { number, secret, said } = await shows(Buffer.from("a certificate of somebody's own"));
    joiner.reveals(said);
    expect(joiner.numbers(which)).not.toContain(number);
    // Nor does whoever answers there pass for the unit without what the two of them made.
    unit.secret = secret;
    const [ours = ""] = joiner.numbers(which);
    expect(await pick(ours)).toEqual({ state: "wrong", left: 0 });
    expect([made.tickets, joiner.asking()]).toEqual([0, []]);
  });

  it("ends when whoever answers there has another secret, though the person picked the right one", async () => {
    const { unit, joiner, shows, pick, made } = await asking();
    const { number, said } = await shows();
    joiner.reveals(said);
    unit.secret = "5d".repeat(32);
    expect(await pick(number)).toEqual({ state: "wrong", left: 0 });
    expect([made.tickets, joiner.asking()]).toEqual([0, []]);
  });

  it("is not ended by a pick of the one before it, though that is sent again or still under way", async () => {
    const { unit, joiner, shows, which, pick, made } = await asking();
    const first = await shows();
    joiner.reveals(first.said);
    unit.shut = true;
    expect(await pick(first.number)).toEqual({ state: "later" });
    const second = await shows();
    joiner.reveals(second.said);
    await expect(pick(first.number)).rejects.toMatchObject({ i18n: { key: "error.join.numberOver" } });
    expect(joiner.numbers(which)).toContain(second.number);
    // The next is made while a session with this one's secret runs, which the unit does not know any more.
    unit.shut = false;
    unit.secret = "5d".repeat(32);
    const under = pick(second.number);
    const third = await shows();
    joiner.reveals(third.said);
    expect(await under).toEqual({ state: "wrong", left: 0 });
    expect(joiner.numbers(which)).toContain(third.number);
    unit.secret = third.secret;
    expect(await pick(third.number)).toEqual({ state: "joined", unit: JOIN_UNIT.unit });
    expect(made.tickets).toBe(1);
  });

  it.each(["noneOfThem", "turnAway"] as const)("brings nobody in when a person says no while the unit answers: %s", async (no) => {
    const { unit, joiner, place, shows, which, pick, made } = await asking();
    const { commit, number, secret, said } = await shows();
    joiner.reveals(said);
    unit.secret = secret;
    const under = pick(number);
    joiner[no](which);
    await expect(under).rejects.toMatchObject({ i18n: { key: "error.join.numberOver" } });
    expect([made.tickets, unit.given]).toEqual([0, undefined]);
    expect(await joiner.asks({ ...place, commit })).toEqual({ refused: "declined" });
  });

  it("is made of the value the unit was held to and of no other, and once", async () => {
    const { joiner, place, shows, which } = await asking();
    const { commit, serverNonce, said, number } = await shows();
    expect(joiner.reveals({ ...said, nonce: matchNonce(NODE_JOIN) })).toBe(false);
    // What it did not hear it is told again, until it said its own.
    expect(await joiner.asks({ ...place, commit })).toEqual({ nonce: serverNonce });
    expect(joiner.reveals(said)).toBe(true);
    expect(await joiner.asks({ ...place, commit })).toEqual({});
    expect(joiner.reveals({ ...said, certificate: Buffer.from("another") })).toBe(true);
    expect(joiner.numbers(which)).toContain(number);
    expect(joiner.reveals({ ...said, unit: "ab".repeat(16) })).toBe(false);
  });

  it("is good for ten minutes, and gone with a unit that turns to its code, or that a person turned away", async () => {
    const { joiner, place, shows, which, pick, clock } = await asking();
    const first = await shows();
    joiner.reveals(first.said);
    for (clock.ms = 0; clock.ms < 10 * MINUTE - 1; clock.ms += MINUTE) await joiner.asks({ ...place, commit: first.commit });
    clock.ms = 10 * MINUTE - 1;
    expect(joiner.numbers(which)).toHaveLength(3);
    clock.ms = 10 * MINUTE;
    expect(joiner.numbers(which)).toEqual([]);
    await expect(pick(first.number)).rejects.toMatchObject({ i18n: { key: "error.join.numberOver" } });
    expect(joiner.reveals(first.said)).toBe(false);
    // Asked with the same again, it is given another value: its number is over there too.
    expect((await joiner.asks({ ...place, commit: first.commit })).nonce).not.toBe(first.serverNonce);
    const second = await shows();
    joiner.reveals(second.said);
    expect(await joiner.asks(place)).toEqual({});
    expect(joiner.numbers(which)).toEqual([]);
    const third = await shows();
    joiner.reveals(third.said);
    joiner.turnAway(which);
    expect(joiner.numbers(which)).toEqual([]);
    expect(await joiner.asks({ ...place, commit: third.commit })).toEqual({ refused: "declined" });
  });

  it("is made ten times in ten minutes whoever asks, and past that the unit has its code", async () => {
    const { unit, joiner, place, shows, which, clock } = await asking();
    // Whether or not a number comes of it: whoever does not like what they would get asks again.
    for (let times = 0; times < 10; times += 1) expect((await shows()).serverNonce).toMatch(/^[0-9a-f]{64}$/);
    const { commit } = await shows();
    expect(await joiner.asks({ ...place, commit })).toEqual({});
    expect([joiner.asking().length, joiner.numbers(which)]).toEqual([1, []]);
    const by = async () => await joiner.join({ ...which, code: CODE }, async () => TICKET);
    expect(unit.secret).toBeUndefined();
    expect(await by()).toMatchObject({ state: "joined" });
    clock.ms = 10 * MINUTE;
    expect((await shows()).serverNonce).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stands among numbers that no glance takes for it, anywhere among them", () => {
    const places = new Set<number>();
    for (let times = 0; times < 200; times += 1) {
      const all = amongOthers("000622");
      expect(new Set(all).size).toBe(3);
      places.add(all.indexOf("000622"));
      for (const one of all) {
        expect(one).toMatch(/^[0-9]{6}$/);
        for (const other of all) if (one !== other) expect([...one].filter((digit, at) => digit !== other[at]).length).toBeGreaterThan(3);
      }
    }
    expect(places).toEqual(new Set([0, 1, 2]));
  });
});

describe("a unit that asks at the door, over TLS", () => {
  it("has the number of the certificate it was shown there, though the door shows another one since", async () => {
    const { joiner, place, which } = await asking();
    const boards = openBoards({
      ask: async () => expect.fail("nobody is let in here"),
      asked: async ({ commit }) => ({ server: SERVER, name: "Our home", ...(await joiner.asks({ ...place, commit })) }),
      reveals: async ({ nonce, certificate }) => ({
        numbered: joiner.reveals({ ...place, server: SERVER, nonce, certificate: Buffer.from(certificate, "base64") }),
      }),
      describe: async () => false,
      nextRoot: () => undefined,
      trusts: async () => undefined,
      left: async () => undefined,
      rooms: { join: () => expect.fail("nobody is let in here") },
      log: () => {},
    });
    const listener = openDoorListener({ onConnection: (connection) => boards.take(connection), log: () => {} });
    running.push(listener.stop);
    const port = await freePort();
    const { root, tls } = household();
    listener.present(tls);
    await listener.listen(port, ["127.0.0.1"]);
    const unitNonce = matchNonce(NODE_JOIN);
    const client = await dialDoor(port, root.certificate, { trustsAnyone: true });
    const shown = (client.socket as unknown as { _socket: TLSSocket })._socket.getPeerCertificate().raw;
    expect(shown).toEqual(new X509Certificate(tls.certificate).raw);
    // Renewed while the unit is on the line.
    listener.present(household().tls);
    client.send({
      type: "asks",
      link: LINK_VERSION,
      unit: place.unit,
      port: place.port,
      commit: matchCommit(NODE_JOIN, place.unit, unitNonce),
    });
    await waitFor(() => client.messages.length === 1);
    const serverNonce = String(client.messages[0]?.["nonce"]);
    client.send({ type: "reveal", nonce: unitNonce });
    await client.closed;
    expect(client.messages.at(-1)).toEqual({ type: "numbered" });
    const { number } = matchOf(NODE_JOIN, { unit: place.unit, server: SERVER, certificate: shown, unitNonce, serverNonce });
    expect(joiner.numbers(which)).toContain(number);
  });
});
