import type { JoinTicket } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { JOIN_UNIT } from "../../../../packages/contracts/test/fixtures/join-vectors.mjs";
import { createUnitJoiner, readUnitPlace, type UnitJoinerOptions } from "../../src/features/join/owner.js";
import { unitPorts, unitQuestion } from "../../src/features/join/nearby.js";
import { closeAll, CODE, onNetwork, simulatedUnit, type Unit } from "./unit.js";

afterEach(closeAll);

const TICKET: JoinTicket = {
  type: "ticket",
  server: "0123456789abcdef",
  root: Buffer.alloc(420, 3).toString("base64"),
  client: "board-1",
  token: "7c".repeat(32),
};
const MINUTE = 60_000;

async function joining(unit: Unit, over: Partial<UnitJoinerOptions> = {}) {
  const { at } = await onNetwork(unit);
  const [address = "", port] = at.split(":");
  const warned: string[] = [];
  const clock = { ms: 0 };
  const made = { tickets: 0 };
  const joiner = createUnitJoiner({
    addresses: () => ["192.168.1.5"],
    own: () => ["192.168.1.5", "fd00::5"],
    now: () => clock.ms,
    warn: (what) => void warned.push(what),
    near: () => true,
    find: async () => [{ address, port: Number(port) }],
    ...over,
  });
  const join = async (code?: string, id = JOIN_UNIT.unit) =>
    await joiner.join({ at, unit: id, code }, async () => {
      made.tickets += 1;
      return TICKET;
    });
  return { at, joiner, join, warned, clock, made };
}

describe("the owner, joining a unit on the home network", () => {
  it("finds it, proves its code and hands it a ticket under its model's name", async () => {
    const unit = simulatedUnit();
    const { at, joiner, join } = await joining(unit);
    expect(await joiner.nearby()).toEqual([{ at, says: JOIN_UNIT }]);
    expect(await joiner.nearby(at)).toEqual([{ at, says: JOIN_UNIT }]);
    expect(await join("4815 1623")).toEqual({ state: "joined", unit: JOIN_UNIT.unit });
    expect(unit.given).toEqual({ ...TICKET, client: (JOIN_UNIT["device"] as { model: string }).model });
    unit.kept = { type: "kept", refused: "store" };
    expect(await join(`tavi-unit:${JOIN_UNIT.unit}:${CODE}`)).toEqual({ state: "refused", why: "store" });
  });

  it("counts wrong codes together, however often it is asked, and makes no ticket for one", async () => {
    const unit = simulatedUnit();
    const { join, clock, made } = await joining(unit);
    for (const left of [4, 3, 2, 1, 0, 0]) expect(await join("00000001")).toEqual({ state: "wrong", left });
    expect(await join(CODE)).toEqual({ state: "wrong", left: 0 });
    expect(made.tickets).toBe(0);
    clock.ms = 10 * MINUTE;
    expect(await join(CODE)).toMatchObject({ state: "joined" });
    expect(made.tickets).toBe(1);
  });

  it("tries no code that is none, another unit's, or one of a unit that cannot come here", async () => {
    const unit = simulatedUnit();
    const { join } = await joining(unit);
    const key = (name: string) => ({ i18n: { key: `error.join.${name}` } });
    await expect(join("4815")).rejects.toMatchObject(key("badCode"));
    await expect(join(`tavi-unit:${"ab".repeat(16)}:${CODE}`)).rejects.toMatchObject(key("otherLabel"));
    await expect(join()).rejects.toMatchObject(key("badCode"));
    await expect(join(CODE, "ab".repeat(16))).rejects.toMatchObject(key("otherUnit"));
    for (const [says, name] of [
      [{ state: "joined" }, "hasHome"],
      [{ network: false }, "noNetwork"],
    ] as const) {
      unit.about = { ...unit.about, tavi: { ...JOIN_UNIT, ...says } };
      const other = await joining(unit);
      await expect(other.join(CODE)).rejects.toMatchObject(key(name));
    }
    expect(unit.asked).not.toContain("prov-session");
  });

  it("asks a unit afresh once it was reset or got a network, and tells whoever asks at once the same", async () => {
    const unit = simulatedUnit();
    const { join } = await joining(unit);
    for (const [says, name] of [
      [{ state: "joined" }, "hasHome"],
      [{ network: false }, "noNetwork"],
    ] as const) {
      unit.about = { ...unit.about, tavi: { ...JOIN_UNIT, ...says } };
      await expect(join(CODE)).rejects.toMatchObject({ i18n: { key: `error.join.${name}` } });
    }
    const both = await Promise.allSettled([join(CODE, "ab".repeat(16)), join(CODE, "ab".repeat(16))]);
    for (const one of both) expect(one).toMatchObject({ reason: { i18n: { key: "error.join.otherUnit" } } });
    unit.about = { ...unit.about, tavi: JOIN_UNIT };
    expect(await join(CODE)).toMatchObject({ state: "joined" });
  });

  it("lists a unit with two addresses once, and says when nothing answers at one", async () => {
    const unit = simulatedUnit();
    const places = await Promise.all([onNetwork(unit), onNetwork(unit)]);
    const ats = places.map(({ at }) => at);
    const { joiner } = await joining(unit, {
      find: async () => ats.map((at) => ({ address: "127.0.0.1", port: Number(at.split(":")[1]) })),
    });
    expect(await joiner.nearby()).toEqual([{ at: ats[0], says: JOIN_UNIT }]);
    closeAll();
    await expect(joiner.nearby(ats[0])).rejects.toMatchObject({ i18n: { key: "error.join.noAnswer", params: { at: ats[0] } } });
  });

  it("asks nobody but what is on the home's network", async () => {
    const unit = simulatedUnit();
    const { joiner, join, at } = await joining(unit, { near: undefined as never });
    for (const place of [at, "8.8.8.8", "[::1]:80", "192.168.1.5:8080", "[fd00:0::5]:80", "[fd7a:115c:a1e0::1]:80", "100.64.0.1"])
      await expect(joiner.nearby(place)).rejects.toMatchObject({ i18n: { key: "error.join.farAway" } });
    await expect(joiner.nearby("tavi.example")).rejects.toMatchObject({ i18n: { key: "error.join.badPlace" } });
    await expect(join(CODE)).rejects.toMatchObject({ i18n: { key: "error.join.farAway" } });
    expect(await joiner.nearby()).toEqual([]);
    expect(unit.asked).toEqual([]);
  });

  it("says when it could not look, and passes over what is no unit", async () => {
    const lost = await joining(simulatedUnit(), { find: async () => await Promise.reject(new Error("no route")) });
    await expect(lost.joiner.nearby()).rejects.toMatchObject({ i18n: { key: "error.join.cannotLook" } });
    const unit = simulatedUnit();
    unit.about = { hello: "printer" };
    const odd = await joining(unit);
    expect(await odd.joiner.nearby()).toEqual([]);
    expect(odd.warned).toHaveLength(1);
  });

  it("reads an address as a person writes one", () => {
    expect(["192.168.1.40", " 192.168.1.40:8080 ", "fd00::7", "[fd00::7]:81"].map(readUnitPlace)).toEqual([
      { address: "192.168.1.40", port: 80 },
      { address: "192.168.1.40", port: 8080 },
      { address: "fd00::7", port: 80 },
      { address: "fd00::7", port: 81 },
    ]);
    expect(["", "unit.local", "192.168.1.40:0", "192.168.1.40:99999", "http://192.168.1.40"].map(readUnitPlace)).toEqual(
      Array.from({ length: 5 }, () => undefined),
    );
  });
});

describe("a unit whose person picked this server on its screen", () => {
  const OTHER = "ab".repeat(16);
  /** A joiner that calls `answers` in place of the network: by place, who is there. */
  function asked(over: Partial<UnitJoinerOptions> = {}) {
    const clock = { ms: 0 };
    const joiner = createUnitJoiner({
      addresses: () => [],
      own: () => ["192.168.1.5"],
      now: () => clock.ms,
      warn: () => expect.fail("anybody could fill the log"),
      near: () => true,
      ...over,
    });
    return { joiner, clock };
  }
  const placed = (at: string) => ({ address: "127.0.0.1", port: Number(at.split(":")[1]) });

  it("is listed once it answered where it asked from, and brought in with its code", async () => {
    const unit = simulatedUnit();
    const { at, joiner, join, clock } = await joining(unit);
    clock.ms = MINUTE;
    const asks = { unit: JOIN_UNIT.unit, ...placed(at) };
    expect(await joiner.asks(asks)).toEqual({});
    expect(joiner.asking()).toEqual([{ at, says: JOIN_UNIT, sinceMs: MINUTE }]);
    // It says so again as long as its code is shown, and is called back the once.
    const calls = unit.asked.length;
    for (let times = 0; times < 5; times += 1) {
      clock.ms += 30_000;
      expect(await joiner.asks(asks)).toEqual({});
    }
    expect([unit.asked.length, joiner.asking().length]).toEqual([calls, 1]);
    expect(await join("00000001")).toMatchObject({ state: "wrong" });
    expect(joiner.asking()).toHaveLength(1);
    expect(await join(CODE)).toMatchObject({ state: "joined" });
    expect(joiner.asking()).toEqual([]);
  });

  it("is forgotten when it says no more", async () => {
    const { at, joiner, clock } = await joining(simulatedUnit());
    await joiner.asks({ unit: JOIN_UNIT.unit, ...placed(at) });
    clock.ms = 74_999;
    expect(joiner.asking()).toHaveLength(1);
    clock.ms = 75_000;
    expect(joiner.asking()).toEqual([]);
  });

  it("is not listed when another answers there, one that has a home, or nobody", async () => {
    const unit = simulatedUnit();
    const { at } = await onNetwork(unit);
    const { joiner } = asked();
    expect(await joiner.asks({ unit: OTHER, ...placed(at) })).toEqual({ refused: "unreachable" });
    unit.about = { ...unit.about, tavi: { ...JOIN_UNIT, state: "joined" } };
    expect(await joiner.asks({ unit: JOIN_UNIT.unit, ...placed(at) })).toEqual({ refused: "unreachable" });
    closeAll();
    const { joiner: later } = asked();
    expect(await later.asks({ unit: JOIN_UNIT.unit, ...placed(at) })).toEqual({ refused: "unreachable" });
    expect([joiner.asking(), later.asking()]).toEqual([[], []]);
  });

  it("has nobody called who is not on the home's network, nor this computer", async () => {
    const unit = simulatedUnit();
    const { at } = await onNetwork(unit);
    const { joiner } = asked({ near: undefined as never });
    for (const address of ["127.0.0.1", "::1", "8.8.8.8", "169.254.169.254", "100.64.0.1", "192.168.1.5"])
      expect(await joiner.asks({ unit: JOIN_UNIT.unit, address, port: placed(at).port })).toEqual({ refused: "unreachable" });
    expect(unit.asked).toEqual([]);
  });

  it("is called once however often it asks at once, and not again at once when it did not answer", async () => {
    const unit = simulatedUnit();
    const { at } = await onNetwork(unit);
    const { joiner, clock } = asked();
    const asks = { unit: OTHER, ...placed(at) };
    const all = await Promise.all(Array.from({ length: 20 }, async () => await joiner.asks(asks)));
    expect(new Set(all.map(({ refused }) => refused))).toEqual(new Set(["unreachable"]));
    const calls = unit.asked.length;
    clock.ms = 4_999;
    await joiner.asks(asks);
    expect(unit.asked.length).toBe(calls);
    clock.ms = 5_000;
    await joiner.asks(asks);
    expect(unit.asked.length).toBe(2 * calls);
  });

  it("waits with three others at most, and one more at its own address, those being called among them", async () => {
    const places = await Promise.all([onNetwork(simulatedUnit(), true), onNetwork(simulatedUnit(), true)]);
    const ports = places.map(({ at }) => placed(at).port);
    const { joiner } = asked();
    const from = (address: string, port: number | undefined) => joiner.asks({ unit: JOIN_UNIT.unit, address, port: port ?? 0 });
    // Nobody there answers yet, and each has its place already.
    const held = [from("127.0.0.1", ports[0]), from("127.0.0.1", ports[1])];
    expect(await from("127.0.0.1", 9)).toEqual({ refused: "full" });
    held.push(from("127.0.0.2", ports[0]), from("127.0.0.3", ports[0]));
    expect(await from("127.0.0.4", ports[0])).toEqual({ refused: "full" });
    closeAll();
    await Promise.all(held);
  });

  it("keeps two that say they are the same one apart, and a code given to the one says nothing of the other", async () => {
    const [real, copy] = [simulatedUnit(), simulatedUnit()];
    const { at, joiner, join } = await joining(real);
    const { at: other } = await onNetwork(copy);
    for (const place of [other, at]) expect(await joiner.asks({ unit: JOIN_UNIT.unit, ...placed(place) })).toEqual({});
    expect(joiner.asking().map((one) => one.at)).toEqual([other, at]);
    expect(await join(CODE)).toMatchObject({ state: "joined" });
    expect(copy.given).toBeUndefined();
    expect(joiner.asking().map((one) => one.at)).toEqual([other]);
  });

  it("is told that it was turned away for ten minutes, unless a person brings it in after all", async () => {
    const { at, joiner, join, clock } = await joining(simulatedUnit());
    const asks = { unit: JOIN_UNIT.unit, ...placed(at) };
    await joiner.asks(asks);
    joiner.turnAway({ at, unit: JOIN_UNIT.unit });
    expect(joiner.asking()).toEqual([]);
    clock.ms = 10 * MINUTE - 1;
    expect(await joiner.asks(asks)).toEqual({ refused: "declined" });
    clock.ms = 10 * MINUTE;
    expect(await joiner.asks(asks)).toEqual({});
    joiner.turnAway({ at, unit: JOIN_UNIT.unit });
    expect(await join(CODE)).toMatchObject({ state: "joined" });
    expect(await joiner.asks(asks)).toEqual({});
  });

  it("is listed no more once its code was guessed at five times, and brought in with the next one it shows", async () => {
    const unit = simulatedUnit();
    const { at, joiner, join } = await joining(unit);
    const asks = { unit: JOIN_UNIT.unit, ...placed(at) };
    await joiner.asks(asks);
    for (const left of [4, 3, 2, 1, 0]) expect(await join("00000001")).toEqual({ state: "wrong", left });
    expect(joiner.asking()).toEqual([]);
    // A person has it show another: the five tries were at the code before.
    expect(await joiner.asks(asks)).toEqual({});
    expect(joiner.asking()).toHaveLength(1);
    expect(await join(CODE)).toMatchObject({ state: "joined" });
  });

  it("turned away while it is being called is told so", async () => {
    const { at, joiner } = await joining(simulatedUnit());
    const asking = joiner.asks({ unit: JOIN_UNIT.unit, ...placed(at) });
    joiner.turnAway({ at, unit: JOIN_UNIT.unit });
    expect(await asking).toEqual({ refused: "declined" });
    expect(joiner.asking()).toEqual([]);
  });
});

describe("the answer to who can be joined", () => {
  const label = (text: string) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)]);
  const record = (name: Buffer, type: number, data: Buffer) => {
    const head = Buffer.alloc(10);
    head.writeUInt16BE(type, 0);
    head.writeUInt16BE(1, 2);
    head.writeUInt16BE(data.length, 8);
    return Buffer.concat([name, head, data]);
  };
  const SERVICE_AT = Buffer.from([0xc0, 12]);
  /** The answer to our own question, which it repeats, with these records. */
  const answer = (...records: Buffer[]) => {
    const packet = Buffer.concat([unitQuestion(7), ...records]);
    packet.writeUInt16BE(0x8400, 2);
    packet.writeUInt16BE(records.length, 6);
    return packet;
  };
  const instance = (name: string) => Buffer.concat([label(name), SERVICE_AT]);
  const srv = (name: string, port: number) =>
    record(instance(name), 33, Buffer.concat([Buffer.from([0, 0, 0, 0, port >> 8, port & 255]), label("unit"), Buffer.from([0])]));

  it("is the port each unit names, or the usual one", () => {
    expect(unitPorts(answer(record(SERVICE_AT, 12, instance("5f0c")), srv("5F0C", 8088)), 7)).toEqual([8088]);
    expect(unitPorts(answer(record(SERVICE_AT, 12, instance("5f0c"))), 7)).toEqual([80]);
    // Another service's port is not a unit's.
    expect(unitPorts(answer(srv("printer", 631)), 7)).toEqual([]);
  });

  it("is read in an answer to everybody too, which is to no question", () => {
    const packet = answer(record(SERVICE_AT, 12, instance("5f0c")), srv("5f0c", 8088));
    packet.writeUInt16BE(0, 0);
    expect(unitPorts(packet)).toEqual([8088]);
    expect(unitPorts(packet, 7)).toEqual([]);
    // Our own question comes back to us.
    expect(unitPorts(unitQuestion(0))).toEqual([]);
  });

  it("is not taken for another question, past the limits of a packet and a name, or for more than two units", () => {
    const one = answer(record(SERVICE_AT, 12, instance("5f0c")), srv("5f0c", 8088));
    expect(unitPorts(one, 8)).toEqual([]);
    expect(unitPorts(Buffer.concat([one, Buffer.alloc(9_000)]), 7)).toEqual([]);
    const many = answer(...["a", "b", "c"].map((name) => record(SERVICE_AT, 12, instance(name))));
    expect(unitPorts(many, 7)).toEqual([80, 80]);
    // Names that all lead back to one long run of labels.
    const run = Buffer.concat([...Array.from({ length: 120 }, () => label("x".repeat(63))), Buffer.from([0])]);
    const at = unitQuestion(7).length;
    const long = answer(record(run, 16, Buffer.alloc(0)), record(SERVICE_AT, 12, Buffer.from([0xc0 | (at >> 8), at & 255])));
    expect(unitPorts(long, 7)).toEqual([]);
  });

  it("is nothing when it is a question, cut short or never ends", () => {
    expect(unitPorts(unitQuestion(7), 7)).toEqual([]);
    const whole = answer(record(SERVICE_AT, 12, instance("5f0c")), srv("5f0c", 8088));
    for (let length = 0; length < whole.length; length += 1) expect(unitPorts(whole.subarray(0, length), 7).length).toBeLessThan(2);
    const ring = answer(record(Buffer.from([0xc0, unitQuestion(7).length]), 12, SERVICE_AT));
    expect(unitPorts(ring, 7)).toEqual([]);
  });
});
