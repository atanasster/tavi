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
