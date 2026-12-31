import { describe, expect, it } from "vitest";

import {
  homeHistoryKept,
  HOME_ROOMS_MAX,
  HomeSchema,
  isKindWord,
  keptOf,
  metersMoved,
  movedRooms,
  newPlace,
  NO_HOME,
  placeCalled,
  placesOf,
  plainOf,
  SET_TRAITS,
  THING_VALUES,
  withPlaces,
  type Home,
} from "../src/index.js";

const HOME: Home = {
  rooms: [
    { id: "r1", name: "Kitchen", picture: "pot" },
    { id: "r2", name: "Living room", also: ["Хол", "the lounge"] },
  ],
  things: [
    { id: "ha:sensor.kitchen", kind: "sensor", room: "Kitchen", has: [{ is: "temperature" }] },
    {
      ...{ id: "matter:home/4", kind: "light", room: "Living room", name: "Floor lamp", foreign: true },
      has: [
        { part: "1", is: "onOff" },
        { part: "1", is: "level" },
        { part: "1", is: "colorTemp", mireds: [153, 500] },
        { part: "2", is: "temperature" },
      ],
    },
    { id: "matter:home/5", kind: "plug", room: "Kitchen", name: "Fridge", holds: "alwaysOn", has: [{ is: "onOff" }, { is: "power" }] },
    { id: "ha:binary_sensor.front", kind: "sensor", name: "Front door", has: [{ is: "door" }] },
  ],
};

describe("the one list of what is in a home", () => {
  it("is refused where it is no home", () => {
    const valid = (of: object): boolean => HomeSchema.safeParse({ ...HOME, ...of }).success;
    const thing = (of: object) => ({ things: [{ id: "matter:home/9", kind: "light", room: "Kitchen", has: [{ is: "onOff" }], ...of }] });
    expect(HomeSchema.parse(HOME)).toEqual(HOME);
    expect(valid(thing({}))).toBe(true);
    const wrong: Readonly<Record<string, object>> = {
      "a room twice": { rooms: [...HOME.rooms, { id: "r3", name: "kitchen" }] },
      "one's other name is another's": { rooms: [...HOME.rooms, { id: "r3", name: "ХОЛ" }] },
      "two rooms of one id": { rooms: [...HOME.rooms, { id: "r1", name: "Attic" }] },
      "a room that is not there": thing({ room: "Attic" }),
      "in no room and with no name": thing({ room: undefined }),
      "a thing twice": { things: [HOME.things[0], HOME.things[0]] },
      "a part twice": thing({ has: [{ is: "onOff" }, { is: "onOff" }] }),
      "a thermometer in no room": thing({ kind: "sensor", room: undefined, name: "Oven", has: [{ is: "temperature" }] }),
      "a light with something plugged in": thing({ holds: "lamp" }),
      "the white of a switch": thing({ has: [{ is: "onOff", mireds: [153, 500] }] }),
      "another kind with no unit": thing({ has: [{ is: "of:soilMoisture" }] }),
      "an id of nobody's": thing({ id: "other:4" }),
      "an endpoint of no server's": thing({ id: "matter:4/1" }),
      "a battery that is no sensor's": thing({ battery: "matter:home/9/0/1" }),
      "a server that is named as Tavi's own": { matter: { home: "ws://127.0.0.1:5580/ws" } },
      "a server at no address of one": { matter: { attic: "http://127.0.0.1:5580" } },
      "an entity that no home system has": thing({ id: "ha:Not An Entity" }),
      "a device's with no sensor": thing({ id: "device:pool" }),
      "a room with a space before its name": { rooms: [...HOME.rooms, { id: "r3", name: " Attic" }] },
    };
    for (const [why, of] of Object.entries(wrong)) expect(valid(of), why).toBe(false);
    // Two thermometers in a room, and more rooms than a screen shows.
    const rooms = Array.from({ length: HOME_ROOMS_MAX }, (_, at) => ({ id: `r${String(at + 1)}`, name: `Room ${String(at)}` }));
    const heat = { kind: "sensor", room: "Room 0", has: [{ is: "temperature" }] };
    expect(valid({ rooms, things: ["ha:sensor.a", "ha:sensor.b"].map((id) => ({ ...heat, id })) })).toBe(true);
    for (const battery of ["matter:home/9/0", "ha:sensor.battery"]) expect(valid(thing({ battery })), battery).toBe(true);
    expect(valid({ rooms: [...rooms, { id: "r99", name: "One more" }], things: [] })).toBe(false);
  });

  it("has each sensor by itself for what shows and remembers them, and takes them back with all else as it was", () => {
    const places = placesOf(HOME);
    expect(places.sensors).toEqual([
      { sensor: "ha:sensor.kitchen", is: "temperature", room: "Kitchen" },
      { sensor: "matter:home/4/2", is: "temperature", room: "Living room", name: "Floor lamp" },
      { sensor: "ha:binary_sensor.front", is: "door", name: "Front door" },
    ]);
    const { things: before } = HOME;
    const same = withPlaces(HOME, places);
    expect(same.things.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(same.things[1]).toMatchObject({ foreign: true, has: [{ is: "onOff" }, { is: "level" }, { is: "colorTemp" }, { part: "2" }] });
    expect(HomeSchema.safeParse(same).success).toBe(true);
    const matter = { attic: "ws://127.0.0.1:5580/ws" };
    const withServer = HomeSchema.parse({ ...HOME, matter });
    expect(withPlaces(withServer, placesOf(withServer)).matter).toEqual(matter);

    const [kitchen, lamp, front] = places.sensors;
    if (kitchen === undefined || lamp === undefined || front === undefined) throw new Error("not there");
    // Taken out, moved with the lamp that it is a part of, and new.
    const next = withPlaces(HOME, {
      ...places,
      sensors: [{ ...lamp, room: "Kitchen", name: "Lamp" }, front, { sensor: "ha:sensor.bed", is: "humidity", room: "Kitchen" }],
    });
    expect(next.things.map(({ id }) => id)).toEqual(["matter:home/4", "matter:home/5", "ha:binary_sensor.front", "ha:sensor.bed"]);
    expect(next.things[0]).toMatchObject({ room: "Kitchen", name: "Lamp", kind: "light" });
    expect(next.things[0], "a person named it").not.toHaveProperty("foreign");
    expect(next.things[1]).toEqual(before[2]);
    // A lamp whose thermometer goes stays a lamp.
    expect(withPlaces(HOME, { ...places, sensors: [] }).things.map(({ id }) => id)).toEqual(["matter:home/4", "matter:home/5"]);
  });

  it("has a thing of two kinds where that of them was put that was changed", () => {
    const both = withPlaces(NO_HOME, {
      rooms: HOME.rooms,
      sensors: (["temperature", "humidity"] as const).map((is) => ({ sensor: "mqtt:sensor.x", is, room: "Kitchen" })),
    });
    expect(both.things).toHaveLength(1);
    const { sensors, ...rest } = placesOf(both);
    const moved = sensors.map((one) => (one.is === "temperature" ? { ...one, room: "Living room" } : one));
    expect(withPlaces(both, { ...rest, sensors: moved }).things).toMatchObject([{ room: "Living room", has: [{}, {}] }]);
  });

  it("finds a room by any of its names, and says where one is now that was renamed or taken out", () => {
    const { rooms } = HOME;
    expect(placeCalled(rooms, "хол")?.id).toBe("r2");
    expect(placeCalled(rooms, "The Lounge")?.id).toBe("r2");
    expect(placeCalled(rooms, "Attic")).toBeUndefined();
    expect(newPlace(rooms, "Attic")).toEqual({ id: "r3", name: "Attic" });
    const [kitchen, living] = rooms;
    if (kitchen === undefined || living === undefined) throw new Error("not there");
    const trade = {
      ...HOME,
      rooms: [
        { ...kitchen, name: "Living room" },
        { ...living, name: "Kitchen" },
      ],
    };
    expect([...movedRooms(HOME, trade)]).toEqual([
      ["Kitchen", "Living room"],
      ["Living room", "Kitchen"],
    ]);
    expect([...movedRooms(HOME, { ...HOME, rooms: [living] })]).toEqual([["Kitchen", null]]);
    expect(movedRooms(HOME, HOME).size).toBe(0);
    // One that is written anew, under another id, is the room it was.
    expect(movedRooms(HOME, { ...HOME, rooms: HOME.rooms.map((room, at) => ({ ...room, id: `r${String(at + 90)}` })) }).size).toBe(0);
    expect(movedRooms(undefined, HOME).size).toBe(0);
  });
});

describe("what a thing can do, in the standard's numbers and in a person's", () => {
  it("is the same there and back", () => {
    expect(plainOf("level", 254)).toBe(100);
    expect(plainOf("level", 1), "the dimmest is on").toBe(1);
    expect(plainOf("colorTemp", 370)).toBe(2_700);
    expect(plainOf("color", { hue: 254, saturation: 127 })).toEqual({ hue: 360, saturation: 50 });
    expect(plainOf("power", 59_300)).toBe(59.3);
    expect(plainOf("energy", 1_234_000)).toBe(1.234);
    for (let percent = 1; percent <= 100; percent += 1) expect(plainOf("level", keptOf("level", percent))).toBe(percent);
    for (const kelvin of [2_000, 2_700, 4_000, 6_500]) {
      const said = plainOf("colorTemp", keptOf("colorTemp", kelvin));
      expect(Math.abs(said - kelvin)).toBeLessThanOrEqual(kelvin / 100);
    }
    expect(keptOf("color", { hue: 360, saturation: 100 })).toEqual({ hue: 254, saturation: 254 });
    const most = { onOff: true, level: 100, colorTemp: 1_000, color: { hue: 360, saturation: 100 } } as const;
    for (const trait of SET_TRAITS) expect(THING_VALUES[trait].safeParse(keptOf(trait, most[trait] as never)).success, trait).toBe(true);
  });

  it("goes by words that are poor names for a room", () => {
    expect(["Lamps", " осветление", "socket"].map(isKindWord)).toEqual([true, true, true]);
    expect(["Lampshade store", "Hall", "Хол"].map(isKindWord)).toEqual([false, false, false]);
  });
});

describe("what a home remembers of what it draws", () => {
  const meter = (id: string, more: object = {}) => ({
    ...{
      id,
      kind: "plug",
      name: id,
      has: [
        { part: "1", is: "onOff" },
        { part: "2", is: "power" },
        { part: "2", is: "energy" },
      ],
    },
    ...more,
  });
  const of = (...things: object[]) => HomeSchema.safeParse({ rooms: [], things });

  it("is asked for of what measures, and one of them at most is the whole home's", () => {
    expect(of(meter("fake:home/1", { remember: "year", whole: true }), meter("fake:home/2", { remember: "month" })).success).toBe(true);
    expect(of({ id: "fake:home/1", kind: "light", name: "x", has: [{ is: "onOff" }], remember: "year" }).success).toBe(false);
    expect(of({ id: "fake:home/1", kind: "light", name: "x", has: [{ is: "onOff" }], whole: true }).success).toBe(false);
    expect(of(meter("fake:home/1", { whole: true }), meter("fake:home/2", { whole: true })).success).toBe(false);
  });

  it("is kept by the part and the trait, beside its sensors' readings", () => {
    const home = HomeSchema.parse({ rooms: [], things: [meter("fake:home/1", { remember: "year" }), meter("fake:home/2")] });
    expect(homeHistoryKept(home)).toEqual([
      { sensor: "fake:home/1/2", is: "power", keep: "year" },
      { sensor: "fake:home/1/2", is: "energy", keep: "year" },
    ]);
    expect(homeHistoryKept(undefined)).toEqual([]);
  });

  it("goes on as another's, trait by trait, also where that has them on another part", () => {
    const old = HomeSchema.parse({ rooms: [], things: [meter("fake:home/1")] }).things[0];
    const came = HomeSchema.parse({
      rooms: [],
      things: [{ id: "fake:home/9", kind: "plug", name: "new", has: [{ part: "4", is: "power" }] }],
    }).things[0];
    if (old === undefined || came === undefined) throw new Error("not there");
    expect(metersMoved(old, came)).toEqual([
      { from: { sensor: "fake:home/1/2", is: "power" }, to: { sensor: "fake:home/9/4", is: "power" } },
    ]);
  });
});
