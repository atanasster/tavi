import { catalogueOf, isMembers, TOOL_SHOWS_KEY, type CatalogueEntry, type Home, type HomeThing } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { shownThings, type ShownOf } from "../../../src/features/things/shown.js";

/** Which capabilities stand for the things an answer told of, beside the answer. */

const ROOMS: Home["rooms"] = [
  { id: "r1", name: "Kitchen" },
  { id: "r2", name: "Hall" },
];
const thing = (n: number, kind: HomeThing["kind"], room: string, has: readonly string[], more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: `fake:home/${String(n)}`, kind, room },
  has: has.map((is) => ({ is }) as HomeThing["has"][number]),
  ...more,
});
const ID = (n: number): string => `fake:home/${String(n)}`;
const HOME: Home = {
  rooms: ROOMS,
  things: [
    thing(1, "light", "Kitchen", ["onOff", "level", "color"]),
    thing(2, "light", "Kitchen", ["onOff"]),
    thing(3, "plug", "Kitchen", ["onOff", "power", "energy", "voltage"], { remember: "month" }),
    thing(4, "light", "Hall", ["onOff", "level"]),
  ],
};
const entries = catalogueOf({ home: HOME, devices: [] });
const shown = (
  of: readonly ShownOf[],
  more: { readonly tellsPower?: boolean; readonly isDay?: boolean; readonly onlyNamed?: boolean } = {},
  from = entries,
) =>
  (shownThings(from, of, { tellsPower: true, ...more })[TOOL_SHOWS_KEY] ?? []).map(({ ref, day }) =>
    [ref.entry, ref.sort, ref.name, ...(day === true ? ["day"] : [])].join(" "),
  );

describe("what is shown of the things an answer told of", () => {
  it("is all that was told of one thing alone, and of what it draws only where that is told", () => {
    expect(shown([{ id: ID(3) }])).toEqual([`${ID(3)} set onOff`, `${ID(3)} read power`, `${ID(3)} read energy`]);
    expect(shown([{ id: ID(3) }], { tellsPower: false })).toEqual([`${ID(3)} set onOff`]);
    expect(shown([{ id: ID(1) }])).toEqual([`${ID(1)} set onOff`, `${ID(1)} set level`, `${ID(1)} set color`]);
  });

  it("is the one capability that was asked of it, or the thing as it is where it has none such", () => {
    expect(shown([{ id: ID(1), capability: "color", part: "" }])).toEqual([`${ID(1)} set color`]);
    expect(shown([{ id: ID(2), capability: "level", part: "" }])).toEqual([`${ID(2)} set onOff`]);
  });

  it("is how bright a lamp is with what it is switched by before it: an amount alone does not say whether it is on", () => {
    expect(shown([{ id: ID(1), capability: "level", part: "" }])).toEqual([`${ID(1)} set onOff`, `${ID(1)} set level`]);
    // Where the switch was asked about too it is there once, as the thing lists them.
    const both = [
      { id: ID(1), capability: "level", part: "" },
      { id: ID(1), capability: "onOff", part: "" },
    ];
    expect(shown(both)).toEqual([`${ID(1)} set onOff`, `${ID(1)} set level`]);
    // Of several, each.
    const dimmed = [
      { id: ID(1), capability: "level", part: "" },
      { id: ID(4), capability: "level", part: "" },
    ];
    expect(shown(dimmed)).toEqual([`${ID(1)} set onOff`, `${ID(1)} set level`, `${ID(4)} set onOff`, `${ID(4)} set level`]);
    // All of a room's lights as one: the group's switch before the group's amount, and then each.
    const hall = catalogueOf({
      home: { rooms: ROOMS, things: [4, 5].map((n) => thing(n, "light", "Hall", ["onOff", "level"])) },
      devices: [],
    });
    const each = [4, 5].map((n) => ({ id: ID(n), capability: "level", part: "" }));
    expect(shown(each, {}, hall)).toEqual([
      "group:r2/light set onOff",
      "group:r2/light set level",
      `${ID(4)} set onOff`,
      `${ID(4)} set level`,
      `${ID(5)} set onOff`,
      `${ID(5)} set level`,
    ]);
  });

  it("is each channel of a dimmer with that channel's own switch before it", () => {
    const [lamp] = catalogueOf({ home: { rooms: ROOMS, things: [thing(6, "light", "Hall", ["onOff", "level"])] }, devices: [] });
    if (lamp === undefined) throw new Error("no lamp");
    // Two channels, each switched and dimmed by itself.
    const dimmer = { ...lamp, capabilities: ["1", "2"].flatMap((part) => lamp.capabilities.map((one) => ({ ...one, part }))) };
    const parts = (of: readonly ShownOf[]) =>
      (shownThings([dimmer], of, { tellsPower: true })[TOOL_SHOWS_KEY] ?? []).map(({ ref }) => `${ref.name} ${ref.part ?? ""}`);
    expect(parts([{ id: ID(6), capability: "level", part: "1" }])).toEqual(["onOff 1", "level 1"]);
    expect(parts([{ id: ID(6), capability: "level" }])).toEqual(["onOff 1", "level 1", "onOff 2", "level 2"]);
  });

  it("is a room's group first, by its switch, and then each by what it is switched by", () => {
    expect(shown([{ id: ID(1) }, { id: ID(2) }])).toEqual(["group:r1/light set onOff", `${ID(1)} set onOff`, `${ID(2)} set onOff`]);
    // Not all of a group is no group; and each room has its own.
    expect(shown([{ id: ID(1) }, { id: ID(4) }])).toEqual([`${ID(1)} set onOff`, `${ID(4)} set onOff`]);
    expect(shown(HOME.things.map(({ id }) => ({ id })))).toEqual([
      "group:r1/light set onOff",
      `${ID(1)} set onOff`,
      `${ID(2)} set onOff`,
      `${ID(3)} set onOff`,
      `${ID(4)} set onOff`,
    ]);
  });

  it("is of a group only what was asked of all of it and the group can be set to", () => {
    const on = [1, 2].map((n) => ({ id: ID(n), capability: "onOff", part: "" }));
    expect(shown(on)).toEqual(["group:r1/light set onOff", `${ID(1)} set onOff`, `${ID(2)} set onOff`]);
    // One of the two cannot be dimmed, so there is no group to dim: it is shown as it is, after the one that was.
    expect(shown([{ id: ID(1), capability: "level", part: "" }, { id: ID(2) }])).toEqual([
      `${ID(1)} set onOff`,
      `${ID(1)} set level`,
      `${ID(2)} set onOff`,
    ]);
  });

  it("has the day of what a meter draws where that is remembered, and is once whatever was told twice", () => {
    const drawn = [{ id: ID(3), capability: "power" }];
    expect(shown(drawn, { isDay: true })).toEqual([`${ID(3)} read power day`]);
    expect(shown(drawn)).toEqual([`${ID(3)} read power`]);
    expect(shown([...drawn, ...drawn])).toHaveLength(1);
  });

  it("is nothing that the catalogue of whoever asked does not have", () => {
    // A member has of a thing what it can be set to, and a room that is one person's is not there at all.
    const members: readonly CatalogueEntry[] = entries
      .filter(({ room }) => room !== "Hall")
      .map((entry) => ({ ...entry, capabilities: entry.capabilities.filter((one) => isMembers(entry, one)) }));
    expect(shown([{ id: ID(3) }], {}, members)).toEqual([`${ID(3)} set onOff`]);
    expect(shown([{ id: ID(3), capability: "power" }], {}, members)).toEqual([`${ID(3)} set onOff`]);
    // Asked what it draws, its switch is no answer.
    expect(shown([{ id: ID(3), capability: "power" }], { onlyNamed: true }, members)).toEqual([]);
    expect(
      shown(
        [
          { id: ID(3), capability: "power" },
          { id: ID(1), capability: "power" },
        ],
        { onlyNamed: true },
      ),
    ).toEqual([`${ID(3)} read power`]);
    expect(shown([{ id: ID(4) }], {}, members)).toEqual([]);
    expect(shownThings(members, [{ id: ID(4) }], { tellsPower: true })).toEqual({});
  });
});
