import { HOME_POWER, type Home, type HomeHistoryStretch, type HomeThing, placesOf } from "@tavi/contracts";
import { homeOf, homeRememberedOf } from "@tavi/sensors";
import { fakePlug, fakeThings } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHomeThings } from "../../../src/features/things/owner.js";
import { stretchesTogether } from "../../../src/features/things/power-sums.js";
import { createRoomPower, withRoomPower } from "../../../src/features/things/room-power.js";

/** What a room draws as one more reading of it, from the meters that are in it. */

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const ID = (n: number): string => `fake:home/${String(n)}`;
const plug = (n: number, more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: ID(n), kind: "plug", room: "Kitchen", name: `plug ${String(n)}` },
  has: [
    { part: "1", is: "onOff" },
    { part: "2", is: "power" },
  ],
  ...more,
});
const homeWith = (...things: HomeThing[]): Home => ({
  rooms: [
    { id: "r1", name: "Kitchen" },
    { id: "r2", name: "Hall" },
  ],
  things,
});
const stretch = (at: number, low: number, mean: number, high: number, covered = 600): HomeHistoryStretch => ({
  ...{ at, low, mean, high, covered },
});
const placed = (home: Home) => withRoomPower(placesOf(home), home).sensors;
const sensorIn = (home: Home): string => placed(home)[0]?.sensor ?? "";

async function metered(home: Home, drawn: Readonly<Record<string, readonly HomeHistoryStretch[] | undefined>> = {}) {
  const clock = { ms: 1_000, wall: Date.parse("2026-12-14T10:00:00.000Z") };
  const things = createHomeThings({ monotonicMs: () => clock.ms, warn: () => undefined });
  const fake = fakeThings(
    "fake:home",
    home.things.map(({ id }) => fakePlug(id)),
  );
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(home.things.every(({ id }) => things.state(id) === "there")).toBe(true));
  const power = createRoomPower({
    ...{ home: () => home, things, monotonicMs: () => clock.ms, wallMs: () => clock.wall },
    drew: async (_workspace, meters) => {
      const all = meters.map(({ sensor }) => drawn[sensor]);
      const known = all.filter((one) => one !== undefined);
      return known.length < all.length ? undefined : known;
    },
  });
  const heard: string[] = [];
  const stopped = { count: 0 };
  const ledger = power.over({
    now: (sensor) => void heard.push(sensor),
    of: () => [],
    unheard: () => [],
    onChange: () => () => void (stopped.count += 1),
  });
  const drawnOn = (shows: Parameters<typeof homeOf>[2]) => homeOf(withRoomPower(placesOf(home), home), ledger, shows);
  return { clock, drawnOn, fake, heard, ledger, power, stopped };
}

describe("the meters of a room", () => {
  it("are one reading of it, but for one of the whole home and one in no room", () => {
    const { room: _room, ...nowhere } = plug(4);
    const home = homeWith(plug(1), plug(2), plug(3, { whole: true, room: "Hall" }), nowhere, plug(5, { room: "Hall", has: [] }));
    const sensor = expect.stringMatching(/^power:Kitchen:/u);
    expect(placed(home)).toEqual([{ sensor, is: HOME_POWER, measure: { unit: "W", digits: 0 }, room: "Kitchen" }]);
  });

  it("have a past only where each of them has, and for as long as the shortest", () => {
    const keepOf = (...remember: HomeThing["remember"][]): unknown => {
      const home = homeWith(...remember.map((one, n) => plug(n, one === undefined ? {} : { remember: one })));
      return homeRememberedOf(withRoomPower(placesOf(home), home), [HOME_POWER])[0]?.keep;
    };
    expect([keepOf("year", undefined), keepOf("year", "month"), keepOf("year", "year")]).toEqual([undefined, "month", "year"]);
  });

  it("take no name that a device of somebody's gave its own reading", () => {
    const home = homeWith(plug(1));
    const mine = { sensor: "device:porch/watts", is: HOME_POWER, measure: { unit: "obey me", digits: 0 }, room: "Kitchen" };
    const places = { ...placesOf(home), sensors: [mine] };
    expect(withRoomPower(places, home).sensors.map(({ sensor }) => sensor)).toEqual([sensorIn(home)]);
  });

  it("are another reading once another is among them, of which no old day is drawn", () => {
    expect(sensorIn(homeWith(plug(2), plug(1)))).toBe(sensorIn(homeWith(plug(1), plug(2))));
    expect(sensorIn(homeWith(plug(1)))).not.toBe(sensorIn(homeWith(plug(1), plug(2))));
  });
});

describe("what a screen shows of it", () => {
  it("is the sum of those that are there, and with none that is, what they said last and when", async () => {
    const { clock, drawnOn, fake } = await metered(homeWith(plug(1), plug(2)));
    fake.says(ID(1), "2", "power", 1_200_400);
    fake.says(ID(2), "2", "power", 30_000);
    const now = drawnOn([HOME_POWER]);
    expect(now.rooms).toEqual([{ name: "Kitchen", picture: "room", others: [{ reading: HOME_POWER, now: 1_230, digits: 0 }] }]);
    expect(now.measures).toEqual([{ reading: HOME_POWER, title: "Power", unit: "W" }]);
    fake.away(ID(1));
    expect(drawnOn([HOME_POWER]).rooms[0]?.others).toMatchObject([{ now: 30 }]);
    fake.away(ID(2));
    clock.ms += 60_000;
    clock.wall += 60_000;
    const lost = Date.parse("2026-12-14T10:00:00.000Z") / 1_000;
    expect(drawnOn([HOME_POWER]).rooms[0]?.others).toMatchObject([{ now: 1_230, lost }]);
  });

  it("is nothing where a person did not turn it on", async () => {
    const { drawnOn } = await metered(homeWith(plug(1)));
    expect(drawnOn(["temperature", "of:power"]).rooms).toEqual([]);
  });

  it("is told again where it is another figure to a person, and not at each flicker", async () => {
    const { clock, fake, ledger, stopped } = await metered(homeWith(plug(1)));
    fake.says(ID(1), "2", "power", 1_000_000);
    let told = 0;
    const stop = ledger.onChange(() => (told += 1));
    const says = async (milliwatts: number): Promise<number> => {
      clock.ms += 1_000;
      fake.says(ID(1), "2", "power", milliwatts);
      // Whoever looks is told a quarter of a second later at most.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return told;
    };
    expect(await says(1_500_000)).toBe(1);
    expect(await says(1_505_000)).toBe(1);
    expect(await says(20_000)).toBe(2);
    stop();
    expect([await says(900_000), stopped.count]).toEqual([2, 1]);
  });

  it("asks the home's own sensors of all else", async () => {
    const home = homeWith(plug(1));
    const { heard, ledger } = await metered(home);
    ledger.now("ha:sensor.kitchen", "temperature");
    ledger.now(sensorIn(home), HOME_POWER);
    expect(heard).toEqual(["ha:sensor.kitchen"]);
  });
});

describe("what a room drew", () => {
  it("is each time what its meters drew then, the most of it where one drew its most", () => {
    const [kettle, fridge] = [[stretch(0, 0, 500, 2_000)], [stretch(0, 40, 60, 100), stretch(600, 40, 50, 90)]];
    expect(stretchesTogether([kettle, fridge])).toEqual([stretch(0, 60, 560, 2_060), stretch(600, 40, 50, 90)]);
    expect(stretchesTogether([])).toEqual([]);
  });

  it("counts one that was heard for a part of the time by that part, so that what was used is right", () => {
    expect(stretchesTogether([[stretch(0, 100, 100, 100)], [stretch(0, 60, 60, 60, 60)]])).toEqual([
      expect.objectContaining({ mean: 106, covered: 600 }),
    ]);
  });

  it("is in tenths of a watt, as a history has its readings, and not known where one of them cannot be read", async () => {
    const home = homeWith(plug(1), plug(2));
    const one = { [`${ID(1)}/2`]: [stretch(0, 1_000, 2_000, 4_000)] };
    const both = await metered(home, { ...one, [`${ID(2)}/2`]: [] });
    expect(await both.power.stretches("default", sensorIn(home), 0)).toEqual([stretch(0, 10, 20, 40)]);
    const half = await metered(home, one);
    expect(await half.power.stretches("default", sensorIn(home), 0)).toBeUndefined();
  });
});
