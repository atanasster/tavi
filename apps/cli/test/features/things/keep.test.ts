import { NO_HOME } from "@tavi/contracts";
import { fakeLamp, fakePlug } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { asDescribed, thingChanged } from "../../../src/features/things/keep.js";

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
});
