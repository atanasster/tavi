import { DeviceHomeSchema, HOME_POWER, type Home, type HomeThing } from "@tavi/contracts";
import { fakeLamp, fakePlug, fakeThings } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { kindsOfThings, lightsIn, lightSwitched, powerShown } from "../../../src/features/things/on-screens.js";
import { createHomeThings } from "../../../src/features/things/owner.js";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const LAMP = [
  { part: "1", is: "onOff" },
  { part: "1", is: "level" },
] as HomeThing["has"];
const PLUG = [
  { part: "1", is: "onOff" },
  { part: "2", is: "power" },
] as HomeThing["has"];
const lamp = (n: number, more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: `fake:home/${String(n)}`, kind: "light", room: "Hall", name: `Lamp ${String(n)}`, has: LAMP },
  ...more,
});
const plug = (n: number, more: Partial<HomeThing> = {}): HomeThing =>
  lamp(n, { kind: "plug", name: `Plug ${String(n)}`, has: PLUG, ...more });
const homeOf = (...things: HomeThing[]): Home => ({
  rooms: [
    { id: "r1", name: "Hall" },
    { id: "r2", name: "Kitchen" },
  ],
  things,
});

async function owned(home: Home) {
  const things = createHomeThings({ monotonicMs: () => 0, warn: () => undefined });
  const fake = fakeThings(
    "fake:home",
    home.things.map(({ id, kind }) => (kind === "plug" ? fakePlug(id) : fakeLamp(id))),
  );
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(home.things.every(({ id }) => things.state(id) === "there")).toBe(true));
  return { things, fake };
}

describe("the lights of a room on a screen", () => {
  it("are its lights and the plugs that hold a lamp, each as it says it is", async () => {
    const home = homeOf(
      lamp(1),
      lamp(2),
      lamp(3, { room: "Kitchen" }),
      plug(4, { holds: "lamp", name: "Reading corner" }),
      // Nobody may switch these with a finger alone: they are asked about, or nobody has said what they hold.
      plug(5, { holds: "heater" }),
      plug(6),
      plug(7, { holds: "alwaysOn" }),
    );
    const { things, fake } = await owned(home);
    fake.says("fake:home/1", "1", "onOff", true);
    fake.says("fake:home/1", "1", "level", 127);
    fake.says("fake:home/4", "1", "onOff", false);
    fake.away("fake:home/2");
    const shown = lightsIn(things, home, "Hall");
    expect(shown).toMatchObject({
      lightsIn: "Hall",
      lights: [{ name: "Lamp 1", on: true, level: 50 }, { name: "Lamp 2" }, { name: "Reading corner", on: false }],
    });
    expect(shown.lights?.[1]).not.toHaveProperty("on");
    expect(DeviceHomeSchema.safeParse({ rooms: [], doors: [], alarms: [], ...shown }).success).toBe(true);
    // Off at the wall: whatever it said last, nobody knows.
    const away = { said: things.said, state: () => "away" as const };
    expect(lightsIn(away, home, "Hall").lights?.[0]).toEqual({ id: shown.lights?.[0]?.id, name: "Lamp 1" });
    expect([lightsIn(things, home, undefined), lightsIn(things, home, "Attic")]).toEqual([{}, {}]);
  });

  it("keep their number whatever they are called, and are switched by it only in their own room", async () => {
    const home = homeOf(lamp(1), plug(2, { holds: "heater" }), lamp(3, { room: "Kitchen" }));
    const { things } = await owned(home);
    const [first] = lightsIn(things, home, "Hall").lights ?? [];
    if (first === undefined) throw new Error("no light");
    const renamed = homeOf(plug(2, { holds: "heater" }), lamp(1, { name: "Ceiling" }));
    expect(lightsIn(things, renamed, "Hall").lights).toMatchObject([{ id: first.id, name: "Ceiling" }]);
    expect(lightSwitched(home, "Hall", first.id, true)).toMatchObject({
      changes: [{ id: "fake:home/1", part: "1", trait: "onOff", value: true }],
      isWhole: false,
    });
    expect([lightSwitched(home, "Kitchen", first.id, true), lightSwitched(home, "Hall", first.id + 1, true)]).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("are as many as there is room for", async () => {
    const home = homeOf(...Array.from({ length: 14 }, (_, n) => lamp(n + 1)));
    const { things } = await owned(home);
    const { lights = [] } = lightsIn(things, home, "Hall");
    expect([lights.length, new Set(lights.map(({ id }) => id)).size]).toEqual([12, 12]);
  });
});

describe("what the home draws on a screen", () => {
  const drawing =
    (watts: Readonly<Record<string, number>>) =>
    ({ id }: HomeThing) =>
      watts[id.slice("fake:home/".length)];

  it("is all its meters together, with those that draw the most first and none that draws nothing", () => {
    const home = homeOf(lamp(9), ...Array.from({ length: 10 }, (_, n) => plug(n, { room: "Kitchen" })));
    const { power, draws = [] } = powerShown(home, drawing({ 0: 0.4, 1: 5, 2: 1_840.6, 3: 92, 4: 4, 5: 6, 6: 7, 7: 8, 8: 9, 9: 10 }), {
      today: 4.2134,
    });
    expect(power).toEqual({ watts: 1_982, today: 4.21 });
    expect(draws.slice(0, 2)).toEqual([
      { name: "Plug 2", watts: 1_841 },
      { name: "Plug 3", watts: 92 },
    ]);
    expect(draws).toHaveLength(8);
  });

  it("is by the meter of the whole home where it has one, of which the others are parts", () => {
    const home = homeOf(plug(1, { whole: true, name: "Main" }), plug(2));
    expect(powerShown(home, drawing({ 1: 900, 2: 60 }), {})).toEqual({ power: { watts: 900 }, draws: [{ name: "Plug 2", watts: 60 }] });
    // The meter does not say it now: the others are not all that the home draws.
    expect(powerShown(home, drawing({ 2: 60 }), { usual: 3 })).toEqual({
      power: { watts: null, usual: 3 },
      draws: [{ name: "Plug 2", watts: 60 }],
    });
  });

  it("is what goes back to the grid too, no more than a board can hold, and nothing with no meter", () => {
    const home = homeOf(plug(1, { whole: true }));
    expect(powerShown(home, drawing({ 1: -2_400 }), {})).toEqual({ power: { watts: -2_400 } });
    const broken = powerShown(home, drawing({ 1: 4e9 }), { today: 1e6 });
    expect(DeviceHomeSchema.safeParse({ rooms: [], doors: [], alarms: [], ...broken }).success).toBe(true);
    expect(powerShown(homeOf(lamp(1)), drawing({}), {})).toEqual({});
  });

  it("is a kind to choose for a screen where something measures, as the lights are where a room has one", () => {
    expect(kindsOfThings(undefined)).toEqual([]);
    expect(kindsOfThings(homeOf(plug(1, { holds: "heater" })))).toEqual([HOME_POWER]);
    expect(kindsOfThings(homeOf(lamp(1)))).toEqual(["lights"]);
  });
});
