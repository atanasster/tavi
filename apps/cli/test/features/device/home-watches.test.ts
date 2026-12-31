import { manifestText } from "@tavi/test-support";
import { HOME_ROOMS_MAX, type DeviceRecord, type HardwarePayload, type HomePlaces } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { homeWatches } from "../../../src/features/device/home-watches.js";
import type { StateNow } from "../../../src/features/sensor/states.js";

const AT = Date.parse("2026-12-28T10:00:00.000Z");
const HATCH = manifestText({
  device: { model: "made-up" },
  events: [
    { id: "floor", kind: "safety.water" },
    { id: "hatch", kind: "contact.door" },
    { id: "who", kind: "presence.room" },
  ],
});
type Place = Omit<Extract<HardwarePayload, { action: "place" }>, "action" | "id">;

/** A device of `boards`, each the same, in a home that is held by hand. */
function cellar({
  boards = [null],
  home = { rooms: [], sensors: [] },
  states = [],
}: {
  readonly boards?: readonly (string | null)[];
  readonly home?: HomePlaces;
  readonly states?: readonly StateNow[];
} = {}) {
  const device = { id: "cellar", parts: boards.flatMap((part) => (part === null ? [] : [{ part }])) } as unknown as DeviceRecord;
  let now = home;
  const watches = homeWatches({
    registry: { manifests: async () => boards.map((part) => ({ part, approved: HATCH, waiting: null })) as never },
    home: async () => ({ home: now, reads: true, gives: [] }),
    changeHome: async (edit) => void (now = edit(now)),
    states: async () => states,
    now: () => new Date(AT).toISOString(),
  });
  return {
    look: async () => await watches(device, { action: "watches", id: "cellar" }),
    place: async (asked: Place) => await watches(device, { action: "place", id: "cellar", ...asked }),
    home: () => now,
  };
}
const refusedWith = (key: string) => ({ i18n: { key } });

describe("the doors, alarms and presence of a device, from a page", () => {
  it("are those its manifest names, each as its sensor said last, and nothing of who is there", async () => {
    const said = { on: true, sinceMs: 120_000, heardMs: 60_000, lost: true };
    const its = { board: null, silentMs: 1 };
    const { look } = cellar({
      states: [
        { ...its, id: "floor", sensor: "device:cellar/floor", is: "water", said },
        { ...its, id: "who", sensor: "device:cellar/who", is: "presence", said: { ...said, lost: false } },
      ],
    });
    expect(await look()).toEqual({
      watches: [
        {
          ...{ board: null, id: "floor", is: "water" },
          said: { on: true, since: "2026-12-28T09:58:00.000Z", heard: "2026-12-28T09:59:00.000Z", lost: true },
        },
        { board: null, id: "hatch", is: "door" },
        { board: null, id: "who", is: "presence" },
      ],
      rooms: [],
      reads: true,
    });
  });

  it("have a room, a name, both or none, and what is not asked of one stays", async () => {
    const { place, home } = cellar({
      home: { rooms: [{ id: "r1", name: "Kitchen" }], sensors: [{ sensor: "ha:x.y", is: "water", room: "Kitchen" }] },
    });
    await place({ sensor: "floor", room: "kitchen" });
    const answer = await place({ sensor: "floor", name: " Under the sink " });
    expect(answer.watches[0]).toMatchObject({ room: "Kitchen", name: "Under the sink" });
    await place({ sensor: "hatch", name: "Hatch" });
    expect((await place({ sensor: "hatch", is: "window" })).watches[1]).toMatchObject({ is: "window", name: "Hatch" });
    await place({ sensor: "who", room: "Cellar" });
    expect(home()).toEqual({
      rooms: [
        { id: "r1", name: "Kitchen" },
        { id: "r2", name: "Cellar" },
      ],
      sensors: [
        { sensor: "ha:x.y", is: "water", room: "Kitchen" },
        { sensor: "device:cellar/floor", is: "water", room: "Kitchen", name: "Under the sink" },
        { sensor: "device:cellar/hatch", is: "window", name: "Hatch" },
        { sensor: "device:cellar/who", is: "presence", room: "Cellar" },
      ],
    });
    await place({ sensor: "floor", room: null });
    expect(home().sensors[1]).toEqual({ sensor: "device:cellar/floor", is: "water", name: "Under the sink" });
    await place({ sensor: "floor", name: null });
    await place({ sensor: "hatch", name: "" });
    await place({ sensor: "who", room: null });
    expect(home().sensors).toEqual([{ sensor: "ha:x.y", is: "water", room: "Kitchen" }]);
    expect(home().rooms).toHaveLength(2);
  });

  it("are told apart by their boards, and what other firmware had under a name gives way", async () => {
    const { place, home } = cellar({
      boards: ["near", "far"],
      home: { rooms: [{ id: "r1", name: "Shed" }], sensors: [{ sensor: "device:cellar/far/floor", is: "temperature", room: "Shed" }] },
    });
    await expect(place({ sensor: "floor", room: "Shed" })).rejects.toMatchObject(refusedWith("error.home.whichSensor"));
    await place({ board: "far", sensor: "floor", room: "Shed" });
    expect(home().sensors).toEqual([{ sensor: "device:cellar/far/floor", is: "water", room: "Shed" }]);
  });

  it("go into a room by any name of it, and what new firmware has none of goes", async () => {
    const rooms = Array.from({ length: 4 }, (_, at) => ({
      id: `r${String(at + 1)}`,
      name: `Room ${String(at)}`,
      also: [`Стая ${String(at)}`],
    }));
    const others = rooms.slice(1).map(({ name }, at) => ({ sensor: `ha:home/t${String(at)}`, is: "temperature" as const, room: name }));
    const { place, home } = cellar({
      home: {
        rooms,
        sensors: [
          { sensor: "device:cellar/old", is: "door", room: "Room 1" },
          { sensor: "device:cellar/hatch", is: "door", room: "Room 0" },
          { sensor: "device:cellar/warm", is: "temperature", room: "Room 2" },
          { sensor: "device:shed/old", is: "door", room: "Room 1" },
          ...others,
        ],
      },
    });
    await place({ sensor: "hatch", room: "стая 3" });
    expect(home().rooms).toEqual(rooms);
    expect(home().sensors.slice(0, 3)).toEqual([
      { sensor: "device:cellar/hatch", is: "door", room: "Room 3" },
      { sensor: "device:cellar/warm", is: "temperature", room: "Room 2" },
      { sensor: "device:shed/old", is: "door", room: "Room 1" },
    ]);
  });

  it("are refused where that would be no home, and say why", async () => {
    const rooms = Array.from({ length: HOME_ROOMS_MAX }, (_, at) => ({ id: `r${String(at + 1)}`, name: `Room ${String(at)}` }));
    const before: HomePlaces = { rooms, sensors: [{ sensor: "ha:home/pir", is: "presence", room: "Room 0" }] };
    const { place, home } = cellar({ home: before });
    for (const [asked, key] of [
      [{ sensor: "attic", room: "Room 0" }, "error.home.noSensor"],
      [{ sensor: "hatch", room: "Room 99" }, "error.home.full"],
      [{ sensor: "hatch", room: " " }, "error.home.badRoom"],
      [{ sensor: "hatch", name: "a\nb" }, "error.home.badName"],
      [{ sensor: "hatch", is: "window" }, "error.home.nameFirst"],
      [{ sensor: "who", name: "Radar" }, "error.home.roomOnly"],
      [{ sensor: "floor", is: "door" }, "error.home.notADoor"],
    ] as const)
      await expect(place(asked), key).rejects.toMatchObject(refusedWith(key));
    expect(home()).toEqual(before);
  });
});
