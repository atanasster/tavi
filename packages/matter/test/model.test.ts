import { describe, expect, it } from "vitest";

import { batteryOf, blinks, factsOf, hueOf, thingsOf, valueOf, xyOf, type MatterNode } from "../src/model.js";

const idOf = (local: string): string => `matter:home/${local}`;
/** A node with these endpoints: the types of each, its parts and its attributes by `cluster/attribute`. */
type Endpoint = { readonly types: readonly number[]; readonly parts?: readonly number[]; readonly has?: Readonly<Record<string, unknown>> };
const nodeOf = (endpoints: Readonly<Record<number, Endpoint>>, isThere = true): MatterNode => ({
  id: "4",
  isThere,
  attributes: new Map(
    Object.entries(endpoints).flatMap(([endpoint, { types, parts = [], has = {} }]) => [
      [`${endpoint}/29/0`, types.map((type) => ({ 0: type, 1: 1 }))] as const,
      [`${endpoint}/29/3`, parts] as const,
      ...Object.entries(has).map(([path, value]) => [`${endpoint}/${path}`, value] as const),
    ]),
  ),
});
const ROOT = { types: [22], parts: [1], has: { "40/1": "Lumen", "40/3": "Bulb A19", "40/5": " " } };

describe("what a node of a Matter server is to Tavi", () => {
  it("is a lamp with what it can do, under its maker's name", () => {
    const node = nodeOf({
      0: ROOT,
      1: { types: [269], has: { "6/0": true, "8/0": 127, "768/16394": 31, "768/16395": 153, "768/16396": 500, "3/0": 0 } },
    });
    expect(thingsOf(node, idOf).map(({ description }) => description)).toEqual([
      {
        ...{ id: "matter:home/4", kind: "light", title: "Bulb A19", maker: "Lumen", there: true },
        has: [
          { part: "1", trait: "onOff" },
          { part: "1", trait: "level" },
          { part: "1", trait: "colorTemp", mireds: [153, 500] },
          { part: "1", trait: "color" },
        ],
      },
    ]);
    expect(blinks(node.attributes, [0, 1])).toBe(1);
    // A level it does not know is none.
    expect(valueOf(nodeOf({ 1: { types: [257], has: { "8/0": null } } }).attributes, 1, "level")).toBeUndefined();
  });

  it("is a plug whose meter is a part of its own", () => {
    const node = nodeOf({
      0: { ...ROOT, parts: [1, 2] },
      1: { types: [266], has: { "6/0": true } },
      2: { types: [1296], has: { "144/8": 41_500, "144/4": 231_000, "144/5": null, "145/1": { 0: 12_000_000 } } },
    });
    const [plug] = thingsOf(node, idOf);
    expect(plug?.description).toMatchObject({ kind: "plug", has: [{ trait: "onOff" }, { part: "2", trait: "power" }, {}, {}, {}] });
    expect((["power", "energy", "voltage", "current"] as const).map((trait) => valueOf(node.attributes, 2, trait))).toEqual([
      ...[41_500, 12_000_000, 231_000, undefined],
    ]);
  });

  it("is each thing that a bridge brings, and the bridge itself is none", () => {
    const node = nodeOf({
      0: { ...ROOT, parts: [1, 2, 3, 4] },
      1: { types: [14], parts: [2, 3, 4] },
      2: { types: [19, 256], has: { "57/5": "Hall", "57/17": true, "6/0": false } },
      3: { types: [19, 770], parts: [5], has: { "57/3": "Meter", "57/17": false, "1026/0": 2_149, "47/12": 151 } },
      4: { types: [19] },
      5: { types: [775], has: { "1029/0": 4_520 } },
    });
    expect(thingsOf(node, idOf).map(({ description }) => description)).toEqual([
      {
        ...{ id: "matter:home/4-2", kind: "light", title: "Hall", behind: "matter:home/4", there: true },
        has: [{ part: "2", trait: "onOff" }],
      },
      {
        ...{ id: "matter:home/4-3", kind: "sensor", title: "Meter", has: [], battery: "3" },
        ...{ behind: "matter:home/4", there: false },
        reads: [
          { part: "3", is: "temperature" },
          { part: "5", is: "humidity" },
        ],
      },
    ]);
    expect(factsOf(node.attributes, 3)).toEqual([{ is: "temperature", value: 21.5 }]);
    expect(batteryOf(node.attributes, 3)).toBe(76);
    expect(thingsOf(nodeOf({ 0: { types: [22] } }), idOf)).toEqual([]);
  });

  it("is a button, which is there for its press alone", () => {
    const node = nodeOf({ 0: { ...ROOT, parts: [1, 2] }, 1: { types: [15], has: { "59/1": 0 } }, 2: { types: [15], has: { "59/1": 1 } } });
    expect(thingsOf(node, idOf).map(({ description }) => description)).toMatchObject([
      {
        kind: "switch",
        has: [
          { part: "1", trait: "press" },
          { part: "2", trait: "press" },
        ],
      },
    ]);
    expect(valueOf(node.attributes, 2, "press")).toBe(1);
  });

  it("senses what a home's sensors do", () => {
    const facts = (types: readonly number[], has: Readonly<Record<string, unknown>>) =>
      factsOf(nodeOf({ 1: { types, has } }).attributes, 1);
    // A contact is closed where it is true; of a leak that is water, and of a rain sensor nothing here.
    expect(facts([21], { "69/0": true })).toEqual([{ is: "contact", open: false }]);
    expect(facts([67], { "69/0": true })).toEqual([{ is: "water", on: true }]);
    expect(facts([68], { "69/0": true })).toEqual([]);
    expect(facts([263], { "1030/0": 1 })).toEqual([{ is: "presence", there: true }]);
    expect(facts([118], { "92/1": 2, "92/2": 0 })).toEqual([
      { is: "smoke", on: true },
      { is: "co", on: false },
    ]);
    // 10000 × log10(lux) + 1.
    expect(facts([262], { "1024/0": 20_001 })).toMatchObject([{ value: 100 }]);
    expect(facts([770], { "1026/0": null })).toEqual([]);
    // Tenths of a kilopascal.
    expect(facts([773], { "1027/0": 1_013 })).toEqual([{ is: "of:pressureHpa", value: 1_013 }]);
    // Three bar are water's.
    expect(facts([773], { "1027/0": 3_000 })).toEqual([]);
  });

  it("has a colour from a light that knows only its place in the standard's space", () => {
    for (const hue of [0, 40, 85, 127, 170, 212])
      for (const saturation of [100, 200, 254]) {
        const back = hueOf(xyOf({ hue, saturation }));
        const apart = Math.abs(back.hue - hue);
        expect(Math.min(apart, 254 - apart), `${String(hue)} ${String(saturation)}`).toBeLessThanOrEqual(2);
        expect(Math.abs(back.saturation - saturation), `${String(hue)} ${String(saturation)}`).toBeLessThanOrEqual(2);
      }
    const { x, y } = xyOf({ hue: 85, saturation: 254 });
    const has = { "768/16394": 8, "768/3": Math.round(x * 65_536), "768/4": Math.round(y * 65_536) };
    const shown = (more: object) => valueOf(nodeOf({ 1: { types: [269], has: { ...has, ...more } } }).attributes, 1, "color");
    expect(shown({ "768/8": 1 })?.hue).toBeCloseTo(85, -1);
    // Lit in a white, it still holds the colour that it had.
    expect(shown({ "768/8": 2 })).toEqual({ hue: 0, saturation: 0 });
  });
});
