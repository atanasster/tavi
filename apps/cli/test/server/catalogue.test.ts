import { MANIFEST_MODEL, MANIFEST_REVISION, MANIFEST_VERSION, canonicalJson, type Catalogue, type ThingsList } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { capture, fakeLamp, fakePlug, fakeThings, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import { main } from "../../src/main.js";
import { householdOf, SAM, withSam } from "../support/household.js";

/** All that a home has, asked of a real owner: a board that says what it is, and lights and plugs by a way in with no radio. */

const directories = temporaryDirectories({ prefix: "tavi-catalogue-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const ID = (n: number): string => `fake:home/${String(n)}`;
/** A board that measures the air, and has a cluster of its own that no code of Tavi's knows. */
const SHED = {
  ...{ manifest: MANIFEST_VERSION, model: MANIFEST_MODEL, revision: MANIFEST_REVISION },
  device: { model: "shed" },
  parts: [
    { id: "air", types: ["TemperatureSensor", "HumiditySensor"] },
    { id: "mist", title: "Mist", types: ["Own.Aroma"] },
  ],
  clusters: [
    {
      id: "Aroma",
      attributes: [
        { id: "Scent", title: "Scent", type: "enum", values: ["pine", "citrus"], default: "pine", level: "behaviour" },
        { id: "Strength", title: "Strength", type: "integer", min: 0, max: 10, default: 3, level: "preference" },
      ],
      commands: [{ id: "Puff", says: "One puff now.", does: "write" }],
    },
  ],
};

type Asked = { readonly ok: boolean; readonly result?: unknown; readonly error?: unknown };
const answered = async (asked: Promise<Asked>): Promise<unknown> => {
  const answer = await asked;
  if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  return answer.result;
};

describe("the catalogue of a home", () => {
  const home = async () => {
    const fake = fakeThings("fake:home", [fakeLamp(ID(1)), fakeLamp(ID(2)), fakePlug(ID(3)), fakeLamp(ID(4))]);
    const directory = directories.create();
    const mine = await householdOf(directory, running, { prepare: withSam, runtime: { thingProviders: [fake.provider] } });
    const [admin, sam] = [await mine.signIn("Laptop"), await mine.join("Sam")];
    const things = async (payload: object): Promise<unknown> => await answered(mine.bridge.ask("things", payload, admin.caller));
    await waitFor(async () => ((await things({ action: "list" })) as ThingsList).things.length === 4);
    for (const [id, more] of [
      [1, { room: "Kitchen", name: "ceiling" }],
      // Two bulbs of one ceiling light, which are one to say.
      [2, { room: "Kitchen", name: "ceiling", together: true }],
      [3, { room: "Kitchen", name: "radiator", holds: "heater" }],
      [4, { room: "Bedroom", name: "bedside" }],
    ] as const)
      await things({ action: "change", id: ID(id), ...more });
    const { devices } = mine.owner.handle.runtime;
    const described = canonicalJson(SHED);
    await devices.add("shed", "Shed", "operator");
    await devices.describe("shed", null, described);
    await devices.approve("shed", null, sha256Hex(described));
    await devices.place("shed", "Kitchen");
    const look = async (as: typeof admin, more: object = {}): Promise<Catalogue["entries"]> =>
      ((await answered(mine.bridge.ask("catalogue", { action: "look", ...more }, as.caller))) as Catalogue).entries;
    const types = async (...argv: string[]) => {
      const io = capture();
      const code = await main(["home", "look", ...argv, "--data-dir", directory], { io: io.io });
      return { code, out: io.out(), err: io.err() };
    };
    return { mine, admin, sam, things, look, types, fake };
  };

  it("is its boards, its things and its groups, each with what it can be read for, set to and told to do", async () => {
    const { admin, look } = await home();
    const entries = await look(admin);
    expect(entries.map(({ id, is }) => [id, is])).toEqual([
      ["device:shed", "device"],
      [ID(1), "thing"],
      [ID(2), "thing"],
      [ID(3), "thing"],
      [ID(4), "thing"],
      ["group:r1/light", "group"],
    ]);
    const [shed, lamp, , plug, , lights] = entries;
    expect(shed).toMatchObject({ name: "Shed", room: "Kitchen" });
    // The cluster that nobody wrote code for is there as any other.
    expect(shed?.capabilities.map(({ sort, name, part }) => [sort, name, part])).toEqual([
      ["read", "temperature", "air"],
      ["read", "humidity", "air"],
      // What every board says of itself.
      ...["rssi", "heap_free", "temp_c", "up_time"].map((name) => ["read", name, undefined]),
      ["set", "scent", "mist"],
      ["set", "strength", "mist"],
      ["do", "puff", "mist"],
    ]);
    expect(shed?.capabilities.find(({ name }) => name === "strength")).toMatchObject({
      type: "integer",
      min: 0,
      max: 10,
      default: 3,
      level: "preference",
    });
    expect(lamp).toMatchObject({ name: "ceiling", room: "Kitchen", types: ["light"], state: "there" });
    expect(lamp?.capabilities.map(({ sort, name, unit }) => [sort, name, unit])).toEqual([
      ["set", "onOff", undefined],
      ["set", "level", "%"],
      ["set", "colorTemp", "K"],
      ["set", "color", undefined],
    ]);
    expect(plug?.capabilities.map(({ sort, name, care, careOff }) => [sort, name, care, careOff])).toEqual([
      ["set", "onOff", "each", "free"],
      ["read", "power", undefined, undefined],
      ["read", "energy", undefined, undefined],
    ]);
    expect(lights).toMatchObject({ room: "Kitchen", members: [ID(1), ID(2)] });
    expect(lights?.capabilities.map(({ name }) => name)).toEqual(["onOff", "level", "colorTemp", "color"]);
  });

  it("is looked at by room, by entry and by capability", async () => {
    const { admin, look } = await home();
    expect((await look(admin, { room: "Bedroom" })).map(({ id }) => id)).toEqual([ID(4)]);
    expect((await look(admin, { entry: ID(3) })).map(({ id, capabilities }) => [id, capabilities.length])).toEqual([[ID(3), 3]]);
    const refs = [
      { entry: "device:shed", sort: "read", name: "temperature", part: "air" },
      { entry: ID(3), sort: "read", name: "power", part: "2" },
    ];
    expect((await look(admin, { refs })).map(({ id, capabilities }) => [id, capabilities.map(({ name }) => name)])).toEqual([
      ["device:shed", ["temperature"]],
      [ID(3), ["power"]],
    ]);
    expect(await look(admin, { entry: "device:nothing" })).toEqual([]);
  });

  it("has for a member what is theirs and everybody's: no room that is one person's, and no device of another's", async () => {
    const { mine, admin, sam, things, look } = await home();
    const { devices } = mine.owner.handle.runtime;
    const all = (await look(sam)).map(({ id }) => id);
    expect(all).toEqual((await look(admin)).map(({ id }) => id));
    // What the home draws is the admins', as in a member's list of things.
    expect((await look(sam, { entry: ID(3) })).map(({ capabilities }) => capabilities.map(({ name }) => name))).toEqual([["onOff"]]);
    const hardware = async (payload: object): Promise<unknown> => await answered(mine.bridge.ask("hardware", payload, admin.caller));
    await hardware({ action: "room", id: "shed", room: "Kitchen" });
    await hardware({ action: "room", id: "shed", reading: "temperature", room: "Bedroom" });
    const shedOf = async (as: typeof admin) => (await look(as)).find(({ id }) => id === "device:shed");
    const measures = async (as: typeof admin) =>
      (await shedOf(as))?.capabilities.flatMap(({ name, part }) => (part === "air" ? [name] : []));
    // What the home placed of a board is the board's, and no thing beside it.
    expect((await look(admin)).map(({ id }) => id)).toEqual(all);
    expect((await shedOf(admin))?.capabilities.find(({ name }) => name === "temperature")).toMatchObject({ room: "Bedroom" });
    expect(await measures(sam)).toEqual(["temperature", "humidity"]);

    await things({ action: "room", room: "Bedroom", whose: "operator" });
    const theirs = [ID(1), ID(2), ID(3), "group:r1/light"];
    // What a board elsewhere measures in a room that is one person's goes with the room.
    expect((await look(sam)).map(({ id }) => id)).toEqual(["device:shed", ...theirs]);
    expect(await measures(sam)).toEqual(["humidity"]);
    expect(await mine.bridge.ask("catalogue", { action: "look", room: "Bedroom" }, sam.caller)).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", i18n: { key: "error.home.notInRoom" } },
    });
    // So does a device that stands in it.
    await devices.place("shed", "Bedroom");
    expect((await look(sam)).map(({ id }) => id)).toEqual(theirs);
    expect((await look(admin)).map(({ id }) => id)).toEqual(all);
    await devices.place("shed", "Kitchen");

    // Of somebody else's device a member has nothing: not what the home placed of it either.
    await devices.belongs("shed", "operator");
    expect((await look(sam)).map(({ id }) => id)).toEqual(theirs);
    await devices.belongs("shed", SAM);
    expect((await look(sam)).map(({ id }) => id)).toContain("device:shed");
    expect((await look(admin)).map(({ id }) => id)).toEqual(all);
  });

  it("takes a room by any of its names, and says of one that the home has not", async () => {
    const { mine, admin, look } = await home();
    expect((await look(admin, { room: "the bedroom" })).map(({ id }) => id)).toEqual([ID(4)]);
    expect(await mine.bridge.ask("catalogue", { action: "look", room: "Cellar" }, admin.caller)).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", i18n: { key: "error.home.notInRoom" } },
    });
  });

  it("is read at the terminal, as a person reads it and as a program does", async () => {
    const { types, admin, look } = await home();
    const { code, out } = await types();
    expect(code).toBe(EXIT.ok);
    expect(out).toContain("Shed (a device of yours; TemperatureSensor, HumiditySensor, Own.Aroma; in Kitchen)  device:shed\n");
    expect(out).toContain("  reads  temperature (Cel) [air], humidity (%) [air], rssi -127 to 0 dBm, ");
    // Where a choice's words end is told apart from where the next one begins.
    expect(out).toContain("\n  sets   scent: pine | citrus [mist], strength 0 to 10 [mist]\n  does   puff [mist]\n");
    expect(out).toContain(`radiator (a thing; plug; in Kitchen)  ${ID(3)}\n  sets   onOff [1]\n  reads  power (W) [2], energy (kWh) [2]\n`);
    const bedroom = await types("--room", "bedroom", "--format", "json");
    expect(JSON.parse(bedroom.out)).toEqual({ entries: await look(admin, { room: "Bedroom" }) });
    expect(await types("--room", "cellar")).toMatchObject({ code: EXIT.usage });
  });

  it("refuses what it does not know how to read", async () => {
    const { mine, admin } = await home();
    for (const payload of [{ action: "look", refs: [] }, { action: "look", room: "" }, { action: "read" }, { action: "look", all: true }])
      expect(await mine.bridge.ask("catalogue", payload, admin.caller), JSON.stringify(payload)).toMatchObject({ ok: false });
  });
});
