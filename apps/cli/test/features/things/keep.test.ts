import { metersOf, NO_HOME, type HomeThing } from "@tavi/contracts";
import { fakeLamp, fakePlug } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { asDescribed, describedMoves, thingChanged, thingReplaced } from "../../../src/features/things/keep.js";

const keyOf = (does: () => unknown): string | undefined => {
  try {
    does();
    return undefined;
  } catch (error) {
    return (error as { toData: () => { i18n?: { key: string } } }).toData().i18n?.key;
  }
};

describe("what a person says of a thing", () => {
  it("brings it into the home, with a room that is new", () => {
    const home = thingChanged(undefined, "fake:home/1", fakeLamp("fake:home/1"), { room: "Kitchen", name: "Lamp" });
    expect(home.rooms.map(({ name }) => name)).toEqual(["Kitchen"]);
    expect(home.things).toMatchObject([{ id: "fake:home/1", kind: "light", room: "Kitchen", name: "Lamp" }]);
    expect(home.things[0]).not.toHaveProperty("foreign");
    // Into the same room, however it is written.
    expect(thingChanged(home, "fake:home/2", fakeLamp("fake:home/2"), { room: "kitchen" }).rooms).toHaveLength(1);
  });

  it("keeps a maker's name apart from one that a person typed", () => {
    const home = thingChanged(undefined, "fake:home/1", fakeLamp("fake:home/1", "Lumen  A19"), { room: "Kitchen" });
    expect(home.things[0]).toMatchObject({ name: "Lumen A19", foreign: true });
    expect(thingChanged(home, "fake:home/1", undefined, { name: "Lamp" }).things[0]).not.toHaveProperty("foreign");
    expect(thingChanged(home, "fake:home/1", undefined, { name: null }).things[0]).not.toHaveProperty("name");
  });

  it("refuses what makes no sense, in words with a key", () => {
    const home = thingChanged(undefined, "fake:home/1", fakeLamp("fake:home/1"), { room: "Kitchen", name: "Lamp" });
    expect(keyOf(() => thingChanged(home, "fake:home/9", undefined, { name: "x" }))).toBe("error.home.noThing");
    expect(keyOf(() => thingChanged(home, "fake:home/1", undefined, { name: null, room: null }))).toBe("error.home.placeFirst");
    expect(keyOf(() => thingChanged(home, "fake:home/1", undefined, { holds: "heater" }))).toBe("error.home.notPlug");
    expect(thingChanged(NO_HOME, "fake:home/3", fakePlug("fake:home/3"), { room: "Hall", holds: "heater" }).things[0]).toMatchObject({
      holds: "heater",
    });
  });

  it("learns what one can do after its maker's update, and is the very same without one", () => {
    const home = thingChanged(undefined, "fake:home/1", fakeLamp("fake:home/1"), { room: "Kitchen" });
    expect(asDescribed(home, () => fakeLamp("fake:home/1"))).toBe(home);
    expect(asDescribed(home, () => undefined)).toBe(home);
    const less = asDescribed(home, () => ({ ...fakeLamp("fake:home/1"), has: [{ part: "1", trait: "onOff" as const }] }));
    expect(less.things[0]?.has).toEqual([{ part: "1", is: "onOff" }]);
    expect(less.things[0]?.room).toBe("Kitchen");
  });

  it("keeps what is remembered of a meter through its maker's update, wherever that puts it", () => {
    const id = "fake:home/1";
    const { things, ...home } = thingChanged(undefined, id, fakePlug(id), { room: "Kitchen", remember: "year" });
    const before = { ...home, things };
    const described = (part: string | undefined) => () => ({
      ...fakePlug(id),
      has: [
        { part: "1", trait: "onOff" as const },
        ...(part === undefined ? [] : (["power", "energy"] as const).map((trait) => ({ part, trait }))),
      ],
    });
    const moved = asDescribed(before, described("3"));
    expect(describedMoves(before, moved)).toEqual(
      (["power", "energy"] as const).map((is) => ({ from: { sensor: `${id}/2`, is }, to: { sensor: `${id}/3`, is } })),
    );
    const without = asDescribed(before, described(undefined));
    expect(without.things[0]?.remember).toBe("year");
    expect(metersOf(without.things[0] as HomeThing)).toEqual(metersOf(things[0] as HomeThing));
    expect(describedMoves(before, without)).toEqual([]);
    expect(asDescribed(without, described(undefined))).toBe(without);
  });

  it("has the next one stand for the whole home and be remembered only where it measures", () => {
    const [old, by] = ["fake:home/1", "fake:home/2"];
    const home = thingChanged(undefined, old, fakePlug(old), { room: "Hall", name: "Main", remember: "year", whole: true });
    expect(thingReplaced(home, old, by, fakePlug(by)).things).toMatchObject([{ id: by, name: "Main", remember: "year", whole: true }]);
    const [plain] = thingReplaced(home, old, by, { ...fakePlug(by), has: [{ part: "1", trait: "onOff" }] }).things;
    expect(plain).toMatchObject({ id: by, name: "Main" });
    expect(plain).not.toHaveProperty("remember");
    expect(plain).not.toHaveProperty("whole");
  });
});
