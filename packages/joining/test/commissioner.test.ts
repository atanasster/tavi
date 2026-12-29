import { JOIN_USER, JOIN_WRONG_CODES_MAX, readSetupCode, unitLabel } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { JOIN_UNIT } from "../../contracts/test/fixtures/join-vectors.mjs";
import { openUnitJoin } from "../src/index.js";
import { giveNetwork, listNetworks } from "../src/networks.js";
import { NODE_JOIN } from "../src/node.js";
import { encodeMessage } from "../src/protobuf.js";
import { openUnitSession } from "../src/session.js";
import { CODE, directly, proved, simulatedUnit, TICKET, WRONG, type Unit } from "./unit.js";

describe("joining a unit", () => {
  it("reads what it says it is, proves its code and hands it the household's ticket", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    expect(join.says).toEqual(JOIN_UNIT);
    expect(unit.asked).toEqual(["proto-ver"]);
    const held = await proved(join);
    expect(held.says).toEqual(JOIN_UNIT);
    expect(await held.give(TICKET)).toBeUndefined();
    expect(unit.given).toEqual(TICKET);
    unit.kept = { type: "kept", refused: "joined" };
    expect(await held.give(TICKET)).toBe("joined");
  });

  it("is ended by five wrong codes, and not by four and the right one", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    for (let left = JOIN_WRONG_CODES_MAX - 1; left > 0; left -= 1) expect(await join.prove(WRONG)).toEqual({ state: "wrong", left });
    await proved(join);
    for (let left = JOIN_WRONG_CODES_MAX - 1; left >= 0; left -= 1) expect(await join.prove(WRONG)).toEqual({ state: "wrong", left });
    const asked = unit.asked.length;
    expect(await join.prove({ code: CODE })).toEqual({ state: "wrong", left: 0 });
    expect(unit.asked).toHaveLength(asked);
  });

  it("is tried one code after another, however many are given at once", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    const both = await Promise.all([join.prove({ code: CODE }), join.prove({ code: CODE })]);
    expect(both.map(({ state }) => state)).toEqual(["proved", "proved"]);
    const lefts = await Promise.all(Array.from({ length: 7 }, async () => await join.prove(WRONG)));
    expect(lefts).toEqual([4, 3, 2, 1, 0, 0, 0].map((left) => ({ state: "wrong", left })));
  });

  it("counts a code from when it was tried, whatever the answer", async () => {
    const unit = simulatedUnit();
    const carrier = directly(unit);
    let asked = 0;
    const join = await openUnitJoin(
      {
        ...carrier,
        // Every second message of the exchange is the proof.
        ask: async (endpoint, body) =>
          endpoint === "prov-session" && ++asked % 2 === 0 ? Buffer.from("ff", "hex") : await carrier.ask(endpoint, body),
      },
      NODE_JOIN,
    );
    for (let tried = 0; tried < JOIN_WRONG_CODES_MAX; tried += 1)
      await expect(join.prove({ code: CODE })).rejects.toThrow("cannot be read");
    expect(await join.prove({ code: CODE })).toEqual({ state: "wrong", left: 0 });
    expect(asked).toBe(2 * JOIN_WRONG_CODES_MAX);
  });

  it("asks nothing with a code that is none, and takes the button for the code of a unit with no other alone", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    for (const by of [{ code: "" }, { code: "4815162" }, { code: "00000000" }, { button: true }] as const)
      await expect(join.prove(by)).rejects.toMatchObject({ i18n: { key: "error.join.badCode" } });
    unit.about = { prov: { sec_ver: 2, sec_patch_ver: 1 }, tavi: { ...JOIN_UNIT, proof: "button" } };
    const pressed = await openUnitJoin(directly(unit), NODE_JOIN);
    await expect(pressed.prove({ code: CODE })).rejects.toMatchObject({ i18n: { key: "error.join.pressButton" } });
    expect(unit.asked).toEqual(["proto-ver", "proto-ver"]);
    expect(await pressed.prove({ button: true })).toEqual({ state: "wrong", left: JOIN_WRONG_CODES_MAX - 1 });
  });

  it("is proved by what came of a number too, and by that alone while it stands", async () => {
    const unit = simulatedUnit();
    unit.secret = "5c".repeat(32);
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    expect(await join.prove({ code: CODE })).toEqual({ state: "wrong", left: JOIN_WRONG_CODES_MAX - 1 });
    expect(await join.prove({ secret: "5d".repeat(32) })).toEqual({ state: "wrong", left: JOIN_WRONG_CODES_MAX - 2 });
    expect(await join.prove({ secret: unit.secret })).toMatchObject({ state: "proved", unit: { says: JOIN_UNIT } });
    unit.shut = true;
    expect(await join.prove({ secret: unit.secret })).toEqual({ state: "later" });
    // One with no code but its button's shows a number as well.
    unit.shut = false;
    unit.about = { prov: { sec_ver: 2, sec_patch_ver: 1 }, tavi: { ...JOIN_UNIT, proof: "button" } };
    expect(await (await openUnitJoin(directly(unit), NODE_JOIN)).prove({ secret: unit.secret })).toMatchObject({ state: "proved" });
  });

  it("begins to count anew at a new code, and takes none that is no code", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    for (let left = JOIN_WRONG_CODES_MAX - 1; left > 0; left -= 1) await join.prove(WRONG);
    for (const label of [{ type: "kept" }, { type: "label", unit: JOIN_UNIT.unit, code: "00000000" }]) {
      unit.label = label;
      await expect(join.newCode()).rejects.toThrow("did not say its new code");
    }
    unit.label = { type: "label", unit: JOIN_UNIT.unit, code: CODE };
    expect(await join.newCode()).toBe(CODE);
    expect(await join.prove(WRONG)).toEqual({ state: "wrong", left: JOIN_WRONG_CODES_MAX - 1 });
  });

  it("waits for a unit that begins no session just now, which costs no try", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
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
      await expect(openUnitJoin(directly(unit), NODE_JOIN), key).rejects.toMatchObject({ i18n: { key: `error.join.${key}` } });
    }
  });

  it("gives nothing to another unit than the one that was asked", async () => {
    const unit = simulatedUnit();
    const join = await openUnitJoin(directly(unit), NODE_JOIN);
    unit.inside = { ...JOIN_UNIT, unit: "ff".repeat(16) };
    await expect(join.prove({ code: CODE })).rejects.toMatchObject({ i18n: { key: "error.join.otherUnit" } });
  });
});

describe("a unit's network", () => {
  const joined = async (unit: Unit) => await proved(await openUnitJoin(directly(unit), NODE_JOIN));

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
    const session = await openUnitSession(directly(unit), JOIN_USER, CODE, NODE_JOIN);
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
    for (let tried = 0; tried < 3; tried += 1) outcomes.push(await giveNetwork(session, HOME, NODE_JOIN, { everyMs: 1 }));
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
      expect(await giveNetwork(await sessionWith(unit), HOME, NODE_JOIN, { everyMs: 1, forMs: 40 })).toEqual({ state: "unknown" });
    }
  });
});

describe("a setup code", () => {
  it("takes a code as it is printed, read out or scanned off a label", () => {
    const unit = "5f".repeat(16);
    expect(["4815-1623", " 4815 1623 ", unitLabel(unit, CODE), `TAVI-UNIT:${unit.toUpperCase()}:${CODE}`].map(readSetupCode)).toEqual([
      { code: CODE },
      { code: CODE },
      { code: CODE, unit },
      { code: CODE, unit },
    ]);
    for (const other of ["4815162", "4815162a", "tavi-unit:me:48151623", `tavi-unit:${unit}:4815`, "https://example.com/48151623"])
      expect(readSetupCode(other), other).toBeUndefined();
  });
});
