import { describe, expect, it } from "vitest";

import * as contracts from "../src/index.js";
import {
  LINK_CLASSES,
  linkClassRefusal,
  linkDevice,
  linkSlotsFor,
  LinkClientMessageSchema,
  LinkClientWireSchema,
  LinkServerMessageSchema,
  LinkServerWireSchema,
  plainOfClient,
  plainToClient,
  type LinkClientWire,
  type LinkServerWire,
} from "../src/index.js";
import { describedAs } from "./described.js";
import { linkEnds, linkMessageVectors, linkNamedRefusals } from "./fixtures/link-vectors.mjs";
import { BENCH, COACH, LEAST, SPEAKER, UNO } from "./fixtures/sample-manifests.mjs";

const CLAIM = { digest: "5e".repeat(32), bytes: 640 };
const deviceOf = (manifest: object) => linkDevice(CLAIM, describedAs(manifest));

describe("a message by the manifest of its client", () => {
  const { accept, pass, refuse } = linkMessageVectors(contracts);

  it("says on the other side what was said on this one, whether it goes by numbers or as it is", () => {
    const { server, client } = linkEnds(contracts, BENCH);
    for (const { name, from, message, means = message } of accept) {
      const read =
        from === "client"
          ? server.client.read(LinkClientWireSchema.parse(message))
          : client.server.read(LinkServerWireSchema.parse(message));
      expect(read, name).toEqual([means]);
      // What a call was of is known to whoever sent it, for its result.
      if (from === "client") expect(client.client.send(LinkClientMessageSchema.parse(means)), name).toBeDefined();
      else expect(server.server.send(LinkServerMessageSchema.parse(means)), name).toEqual(message);
    }
    expect(accept.filter(({ means }) => means !== undefined).length).toBeGreaterThan(60);
  });

  it("says nothing of an element that the manifest has not", () => {
    const { server, client } = linkEnds(contracts, BENCH);
    for (const { name, from, message } of pass)
      expect(
        from === "client" ? server.client.read(message as LinkClientWire) : client.server.read(message as LinkServerWire),
        name,
      ).toEqual([]);
  });

  it("is malformed where the manifest says that a value cannot be so", () => {
    const { server, client } = linkEnds(contracts, BENCH);
    for (const { name, from, message } of refuse.filter(({ by }) => by === "manifest"))
      expect(from === "client" ? server.client.read(message as LinkClientWire) : client.server.read(message as LinkServerWire), name).toBe(
        "malformed",
      );
  });

  it("is held to what each message is by its names, too", () => {
    for (const { name, from, message } of linkNamedRefusals())
      expect((from === "client" ? LinkClientMessageSchema : LinkServerMessageSchema).safeParse(message).success, name).toBe(false);
  });

  it("goes nowhere where the client has no element for it", () => {
    const { server, client } = deviceOf(LEAST);
    for (const message of [
      { type: "cue", cue: "thinking", confirm: false },
      { type: "look", camera: "cam0", look: 1 },
      { type: "set", id: "volume", value: 4, n: 1 },
      { type: "call", id: "c1", n: 1, tool: "pose", input: {}, ttlMs: 1 },
      { type: "clock", unix: 1, offsetMin: 0 },
    ] as const)
      expect(server.send(message), message.type).toBe("nowhere");
    for (const message of [
      { type: "reading", id: "soil", value: 4, ageMs: 0 },
      { type: "event", id: "sink", ageMs: 0, data: { on: true } },
      { type: "wake", turn: 1, ageMs: 0 },
      { type: "applied", id: "volume", value: 4, status: "applied" },
    ] as const)
      expect(client.send(message), message.type).toBe("nowhere");
  });

  it("goes to the camera it names, of two", () => {
    const two = deviceOf({
      ...LEAST,
      parts: ["front", "back"].map((id) => ({ id, types: ["Tavi.Camera"] })),
    });
    const sent = two.server.send({ type: "look", camera: "back", look: 7 });
    expect(sent).toMatchObject({ type: "call", p: expect.stringMatching(/^2\//) });
    expect(two.server.read(sent as LinkServerWire)).toEqual([{ type: "look", camera: "back", look: 7 }]);
    expect(two.server.send({ type: "look", camera: "side", look: 7 })).toBe("nowhere");
  });

  it("tells several values of one report, each as what it is", () => {
    const { client } = deviceOf(COACH);
    const v = { "1/1026/0": 2_140, "1/1029/0": 4_850, "1/1037/0": 640, "0/51/2": 90 };
    expect(client.read({ type: "report", v, ageMs: 12 })).toEqual([
      { type: "reading", id: "temperature", value: 21.4, ageMs: 12 },
      { type: "reading", id: "humidity", value: 48.5, ageMs: 12 },
      { type: "reading", id: "co2", value: 640, ageMs: 12 },
      { type: "health", uptime: 90 },
    ]);
    // One value that cannot be so and none of them is taken.
    expect(client.read({ type: "report", v: { ...v, "1/1029/0": 12_000 }, ageMs: 12 })).toBe("malformed");
  });

  it("answers a call by what its command answers, and one nobody made by its end alone", () => {
    const { client } = deviceOf(BENCH);
    expect(client.read({ type: "result", id: "x", outcome: "done", v: { 0: 41 } })).toEqual([{ type: "result", id: "x", outcome: "done" }]);
  });

  it("goes before the manifest is known only where it is the same by its names", () => {
    expect(plainOfClient({ type: "pong", n: 1 })).toEqual({ type: "pong", n: 1 });
    expect(plainOfClient({ type: "report", v: {}, ageMs: 0 })).toBeUndefined();
    expect(plainOfClient({ type: "event", p: "0/4294048769/0", ageMs: 0 })).toBeUndefined();
    expect(plainToClient({ type: "want", digest: CLAIM.digest })).toEqual({ type: "want", digest: CLAIM.digest });
    expect(plainToClient({ type: "hush" })).toBeUndefined();
  });
});

describe("a level of 254 steps, told in whole percent", () => {
  it("is within its own range on the wire, wherever its ends are", () => {
    for (let end = 1; end < 254; end += 1) {
      for (const range of [{ min: end }, { max: end, default: 1 }]) {
        const { settings } = describedAs({
          ...LEAST,
          parts: [{ id: "a", types: ["Speaker"], is: { "LevelControl.CurrentLevel": range } }],
        });
        const [volume] = settings;
        if (volume === undefined || typeof volume.default !== "number") throw new Error("no volume");
        const { server } = linkEnds(contracts, {
          ...LEAST,
          parts: [{ id: "a", types: ["Speaker"], is: { "LevelControl.CurrentLevel": range } }],
        });
        const { min, max } = volume as { readonly min: number; readonly max: number };
        for (const value of [min, max]) {
          const wire = server.server.send({ type: "set", id: volume.id, value, n: 1 }) as { readonly v: number };
          expect(wire.v, JSON.stringify({ range, value })).toBeGreaterThanOrEqual("min" in range ? range.min : 0);
          expect(wire.v, JSON.stringify({ range, value })).toBeLessThanOrEqual("max" in range ? range.max : 254);
        }
      }
    }
  });
});

describe("a device of several parts of a kind", () => {
  const moves = (id: string, kind: string, stopMs: number) => ({
    ...{ id, types: ["Tavi.Mover"] },
    is: { "Move.Kind": kind, "Move.StopMs": stopMs },
  });
  it("has each part that moves, whichever comes first", () => {
    const [arm, base] = [moves("arm", "arm", 100), moves("wheels", "base", 900)];
    for (const parts of [
      [arm, base],
      [base, arm],
    ])
      expect(
        new Set(describedAs({ ...LEAST, parts }).capabilities.moves?.map(({ id, kind, stopMs }) => `${id} ${kind} ${String(stopMs)}`)),
      ).toEqual(new Set(["arm arm 100", "wheels base 900"]));
  });
  it("runs on its battery where it has a cable too", () => {
    const cable = { id: "usb", types: ["PowerSource"], is: { "PowerSource.WiredCurrentType": "DC" } };
    const cell = { id: "cell", types: ["PowerSource"], has: ["PowerSource.BatPercentRemaining"] };
    for (const parts of [
      [cable, cell],
      [cell, cable],
    ])
      expect(describedAs({ ...LEAST, parts }).capabilities.power).toEqual({ source: "battery", gauge: true });
  });
});

describe("what a client has, by its manifest", () => {
  const kinds = (manifest: object) => deviceOf(manifest).slots.map(({ slot, capability }) => `${String(slot)} ${capability.cap}`);

  it("is under the number of the part it is of, and under 0 where it is the device's", () => {
    expect(kinds(LEAST)).toEqual([]);
    expect(kinds(SPEAKER)).toEqual(["4 camera", "1 audio.in", "2 audio.out", "0 battery"]);
    expect(kinds(BENCH)).toEqual([
      ...["3 camera", "1 audio.in", "1 wake", "2 audio.out", "4 sensor", "5 sensor", "6 input", "7 input", "1 input", "0 cue"],
      ...["0 gateway", "18 display", "16 motion", "0 battery", "0 text", "0 clock", "0 brief", "0 live", "0 remind", "0 card"],
      ...["0 home", "0 pages"],
    ]);
  });

  it("is what its class may have: every one but on a line too short for it", () => {
    const { slots } = deviceOf(BENCH);
    const all = new Set(slots.map(({ capability }) => capability.cap));
    expect(all.size).toBe(19);
    for (const cap of all)
      expect(LINK_CLASSES.filter((one) => one !== "S").map((one) => linkClassRefusal(one, cap))).toEqual([undefined, undefined]);
    const serial = linkSlotsFor("S", slots);
    expect(new Set(serial.slots.map(({ capability }) => capability.cap))).toEqual(new Set(["sensor", "input", "cue", "battery"]));
    expect(serial.refused).toHaveLength(slots.length - serial.slots.length);
    expect(serial.refused[0]).toEqual({ id: "cam0", reason: "class" });
    expect(linkSlotsFor("W", slots)).toEqual({ slots, refused: [] });
    expect(linkSlotsFor("S", deviceOf(UNO).slots).refused).toEqual([]);
  });
});
