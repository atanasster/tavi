import {
  type PlugHolds,
  IPC_PASSWORD_NEEDED,
  type Home,
  type ThingsAdding,
  type ThingsConnecting,
  type ThingsList,
  type ThingsPayload,
} from "@tavi/contracts";
import { fakeLamp, fakePlug } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { heldSensors, withHomeAssistant } from "../../support/home-assistant.js";
import { BRIDGE, CODE, houses } from "../../support/house-of-things.js";

/** What a page and `tavi home` ask of the owner to add a thing, find out which one it is, and let go of it. */

const house = houses();
const refusedWith = (key: string) => ({ ok: false, error: { code: "INVALID_INPUT", i18n: { key: `error.${key}` } } });

describe("before a thing is added", () => {
  it("one thing is said that this computer lacks, and nothing is started for it", async () => {
    const { kept, own, result } = await house();
    kept.failed = "noIpv6";
    expect(await result({ action: "checks" })).toEqual({ failed: "noIpv6", hasBluetooth: false });
    expect(own).not.toHaveBeenCalled();
    delete kept.failed;
    kept.now = { name: "Home", password: "secret" };
    // The password stays here.
    expect(await result({ action: "checks" })).toEqual({ hasBluetooth: true, wifi: "Home" });
    expect(own).toHaveBeenCalled();
  });

  it("a quiet look starts nothing", async () => {
    const { own, result } = await house();
    expect(await result({ action: "find", quiet: true })).toEqual({ found: [] });
    expect(own).not.toHaveBeenCalled();
    await result({ action: "checks" });
    expect(await result({ action: "find", quiet: true })).toMatchObject({ found: [{ by: "network" }] });
  });

  it("the password is asked for again, of whoever signed in a while ago", async () => {
    const { ask, fake, kept } = await house();
    kept.asks = true;
    for (const payload of [
      { action: "add", code: CODE },
      { action: "checks", toAdd: true },
      { action: "remove", id: "fake:home/1" },
      { action: "replace", id: "fake:home/1", by: "fake:home/5" },
    ] as const)
      expect(await ask(payload)).toMatchObject({ ok: false, error: { code: IPC_PASSWORD_NEEDED } });
    expect(fake.removed).toEqual([]);
    expect(await ask({ action: "checks" })).toMatchObject({ ok: true });
    expect(await ask({ action: "checks", toAdd: true, password: "right" })).toMatchObject({ ok: true });
    expect(await ask({ action: "add", code: CODE, password: "right" })).toMatchObject({ ok: true });
  });
});

it("the room of the home's Tavi devices is where a new thing most likely is, as long as they all stand in one", async () => {
  const { kept, result } = await house({
    rooms: [
      { id: "r1", name: "Hall" },
      { id: "r2", name: "Study" },
    ],
    things: [],
  });
  const near = async (...standIn: readonly (string | null)[]) => {
    kept.standIn = standIn;
    return (await result<ThingsList>({ action: "list" })).near;
  };
  expect(await near()).toBeUndefined();
  expect(await near("Hall", null, "Hall")).toBe("Hall");
  expect(await near("Hall", "Study")).toBeUndefined();
  // A room that the home has no more.
  expect(await near("Attic")).toBeUndefined();
});

it("a room has other names, none of them another room's", async () => {
  const { ask, home, result } = await house({
    rooms: [
      { id: "r1", name: "Hall", picture: "sofa" },
      { id: "r2", name: "Study", also: ["Office"] },
    ],
    things: [],
  });
  await result({ action: "room-names", room: "hall", also: ["Хол", " the lounge ", "hall", "THE LOUNGE"] });
  expect(home.now.rooms[0]).toEqual({ id: "r1", name: "Hall", picture: "sofa", also: ["Хол", "THE LOUNGE"] });
  expect(await ask({ action: "room-names", room: "Hall", also: ["office"] })).toMatchObject({
    ok: false,
    error: { code: "CONFLICT", i18n: { key: "things.names.taken", params: { name: "office", room: "Study" } } },
  });
  // Its article makes no other name of it.
  expect(await ask({ action: "room-names", room: "Hall", also: ["The Study"] })).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
  expect(await ask({ action: "room-names", room: "Attic", also: [] })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  await result({ action: "room-names", room: "Hall", also: [] });
  expect(home.now.rooms[0]).toEqual({ id: "r1", name: "Hall", picture: "sofa" });
});

it("says which room a change added to the home", async () => {
  const { result } = await house({ rooms: [{ id: "r1", name: "Hall" }], things: [] });
  // A name that is new makes a room, by a slip of the hand too: the answer says which.
  expect(await result<ThingsList>({ action: "change", id: "fake:home/1", room: "Attic", name: "Lamp" })).toMatchObject({
    newRoom: "Attic",
  });
  expect(await result<ThingsList>({ action: "change", id: "fake:home/1", name: "Light" })).not.toHaveProperty("newRoom");
});

it("says what else has the name that one was given, also where that stands in no room", async () => {
  const { result } = await house({
    rooms: [{ id: "r1", name: "Hall" }],
    things: [{ id: "fake:home/2", kind: "light", room: "Hall", name: "Lamp", has: [{ part: "1", is: "onOff" }] }],
  });
  await result({ action: "change", id: "fake:home/1", name: "Kettle" });
  const second = { action: "change", id: "fake:home/2", room: "Hall", name: "kettle" } as const;
  expect(await result<ThingsList>(second)).toMatchObject({ sameName: { name: "Kettle" } });
  await result({ action: "change", id: "fake:home/1", room: "Attic" });
  expect(await result<ThingsList>(second)).toMatchObject({ sameName: { name: "Kettle", room: "Attic" } });
  expect(await result<ThingsList>({ action: "change", id: "fake:home/2", name: "Lamp" })).not.toHaveProperty("sameName");
});

describe("the Wi-Fi of a new thing", () => {
  const wifi = { name: "Home", password: "secret" };
  const added = async (of: Awaited<ReturnType<typeof house>>, payload: Partial<Extract<ThingsPayload, { action: "add" }>>) => {
    const { job } = await of.result<ThingsAdding>({ action: "add", code: CODE, ...payload });
    return await vi.waitFor(async () => {
      const now = await of.result<ThingsAdding>({ action: "adding", job });
      expect(now.how).not.toBe("going");
      return now;
    });
  };
  it("is kept for the next only where somebody says so, and only once one came in by it", async () => {
    const one = await house();
    await added(one, { wifi });
    expect(one.kept.now).toBeUndefined();
    await added(one, { code: "00000000000", wifi: { ...wifi, keep: true } });
    expect(one.kept.now).toBeUndefined();
    const other = await house();
    // It was on the network by itself: whether the password is right, nobody knows.
    const by = vi.spyOn(other.fake.provider, "add").mockResolvedValueOnce({ ok: true, things: [fakePlug("fake:home/5")] });
    await added(other, { wifi: { ...wifi, keep: true } });
    expect(other.kept.now).toBeUndefined();
    by.mockRestore();
    await added(other, { wifi: { ...wifi, keep: true } });
    expect(other.kept.now).toEqual(wifi);
    const add = vi.spyOn(other.fake.provider, "add");
    await added(other, { wifi: "kept" });
    expect(add.mock.calls[0]?.[0]).toEqual({ code: CODE, wifi });
    await other.result({ action: "forget-wifi" });
    expect(other.kept.now).toBeUndefined();
    expect(await other.ask({ action: "add", code: CODE, wifi: "kept" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("whoever left meanwhile finds how it goes with no number", async () => {
    const of = await house();
    expect(await of.ask({ action: "adding" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const { job } = await added(of, {});
    expect(await of.result({ action: "adding" })).toMatchObject({ job, how: "done", things: ["fake:home/5"] });
  });
});

describe("a new thing", () => {
  it("is found, and added in steps that anybody can ask after", async () => {
    const { result, things } = await house();
    expect(await result({ action: "find" })).toEqual({ found: [{ key: "fake:home/5", title: "Smart Plug", by: "network" }] });
    const { job, how } = await result<ThingsAdding>({ action: "add", code: CODE });
    expect(how).toBe("going");
    await vi.waitFor(async () => expect((await result<ThingsAdding>({ action: "adding", job })).how).toBe("done"));
    expect(await result({ action: "adding", job })).toEqual({ job, stage: "finishing", how: "done", things: ["fake:home/5"] });
    expect(things.state("fake:home/5")).toBe("there");
    expect((await result<ThingsList>({ action: "list" })).things.map(({ id }) => id)).toContain("fake:home/5");
  });

  it("is one at a time, and can be stopped", async () => {
    const { ask, result } = await house();
    const { job } = await result<ThingsAdding>({ action: "add", code: CODE });
    expect(await ask({ action: "add", code: CODE })).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(await result({ action: "stop", job })).toMatchObject({ how: "failed", why: "stopped" });
    expect(await ask({ action: "adding", job: "another" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect((await result<ThingsAdding>({ action: "add", code: CODE })).how).toBe("going");
  });

  it("that a phone put on the network is let in by where it is, on the home's own network alone", async () => {
    const { ask, fake, result } = await house();
    const add = vi.spyOn(fake.provider, "add");
    const code = { passcode: 20_202_021, address: "192.168.1.40" };
    expect(await ask({ action: "add", code: { ...code, address: "8.8.8.8" } })).toMatchObject(refusedWith("home.notAtHome"));
    expect(await ask({ action: "add", code, wifi: "kept" })).toMatchObject(refusedWith("home.hasNetwork"));
    expect(add).not.toHaveBeenCalled();
    expect((await result<ThingsAdding>({ action: "add", code })).how).toBe("going");
    expect(add.mock.calls[0]?.[0]).toEqual({ handed: code });
  });

  it("that is not there says where it stopped", async () => {
    const { result } = await house();
    const { job } = await result<ThingsAdding>({ action: "add", code: "0000" });
    await vi.waitFor(async () =>
      expect(await result({ action: "adding", job })).toEqual({ job, stage: "finding", how: "failed", why: "notFound" }),
    );
  });
});

describe("a thing", () => {
  it("shows which one it is, where what brings it is here", async () => {
    const { ask, result, fake } = await house();
    expect(await result({ action: "blink", id: "fake:home/1" })).toEqual({ blinks: true });
    expect(fake.blinked).toEqual(["fake:home/1"]);
    expect(await ask({ action: "blink", id: "other:home/1" })).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
  });

  it("is let go of where it came from, and is no more in the home", async () => {
    const placed: Home = {
      rooms: [{ id: "r1", name: "Hall" }],
      things: [{ id: "fake:home/1", kind: "light", room: "Hall", name: "Lamp", has: [{ part: "1", is: "onOff" }] }],
    };
    const { result, fake, home } = await house(placed);
    expect(await result({ action: "remove", id: "fake:home/1" })).toEqual({ isTold: true, names: ["Lamp"] });
    expect(fake.removed).toEqual(["fake:home/1"]);
    expect(home.now.things).toEqual([]);
  });

  it("goes with the others that one bridge brings, and only once somebody says so", async () => {
    const { ask, result, fake } = await house();
    const refused = await ask({ action: "remove", id: `${BRIDGE}-1` });
    expect(refused).toMatchObject({ ok: false, error: { code: "CONFLICT", message: expect.stringContaining("Bulb 2") as string } });
    expect(fake.removed).toEqual([]);
    expect(await result({ action: "remove", id: `${BRIDGE}-1`, withOthers: true })).toMatchObject({ names: ["Bulb 1", "Bulb 2"] });
    expect(fake.removed).toEqual([`${BRIDGE}-1`]);
  });

  it("that is a bridge itself goes with what it brings", async () => {
    const { ask, fake, things } = await house();
    fake.describes(fakeLamp(BRIDGE, "Bridge"));
    await vi.waitFor(() => expect(things.state(BRIDGE)).toBe("there"));
    expect(await ask({ action: "remove", id: BRIDGE })).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(fake.removed).toEqual([]);
  });

  it("is not forgotten while what brings it is away, which would hold it still", async () => {
    const { ask, fake } = await house();
    fake.down("no answer");
    expect(await ask({ action: "remove", id: "fake:home/1" })).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(await ask({ action: "remove", id: "fake:home/77" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("is not forgotten either where nothing was heard of it since the start", async () => {
    const { ask, fake, home } = await house({
      rooms: [{ id: "r1", name: "Hall" }],
      things: [{ id: "fake:home/88", kind: "light", room: "Hall", name: "Lamp", has: [{ part: "1", is: "onOff" }] }],
    });
    fake.down("no answer");
    expect(await ask({ action: "remove", id: "fake:home/88" })).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(home.now.things).toHaveLength(1);
  });

  it("that was taken out where it came from is only the home's to forget", async () => {
    const { result, fake, home } = await house({
      rooms: [{ id: "r1", name: "Hall" }],
      things: [{ id: "fake:home/1", kind: "light", room: "Hall", name: "Lamp", has: [{ part: "1", is: "onOff" }] }],
    });
    fake.gone("fake:home/1");
    expect(await result({ action: "remove", id: "fake:home/1" })).toEqual({ isTold: false, names: ["Lamp"] });
    expect(fake.removed).toEqual([]);
    expect(home.now.things).toEqual([]);
  });
});

describe("a Matter server that the home runs", () => {
  it("is named, given another address, and forgotten", async () => {
    const { ask, result, home } = await house();
    const url = "ws://127.0.0.1:5580/ws";
    await result({ action: "server", name: "attic", url });
    await result({ action: "server", name: "attic", url: "ws://127.0.0.1:5581/ws" });
    expect(home.now.matter).toEqual({ attic: "ws://127.0.0.1:5581/ws" });
    for (const name of ["home", "The Attic", ""])
      expect(await ask({ action: "server", name, url }), name).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await ask({ action: "server", name: "shed", url: "http://127.0.0.1" })).toMatchObject({ ok: false });
    for (const name of ["b", "c", "d"]) await result({ action: "server", name, url });
    expect(await ask({ action: "server", name: "e", url })).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    await result({ action: "server", name: "attic", url: null });
    expect(Object.keys(home.now.matter ?? {})).toEqual(["b", "c", "d"]);
    expect(await ask({ action: "server", name: "attic", url: null })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("a new bulb in the place of one that died", () => {
  const start: Home = {
    rooms: [{ id: "r1", name: "Hall" }],
    things: [
      { id: "fake:home/1", kind: "light", room: "Hall", name: "Hall lamp", has: [{ part: "1", is: "onOff" }] },
      { id: "ha:light.other", kind: "light", room: "Hall", name: "Shelf", has: [{ is: "onOff" }] },
    ],
  };
  it("gets its name, its room and its place in the list, and the old one is let go of", async () => {
    const { fake, home, result } = await house(start);
    await result({ action: "replace", id: "fake:home/1", by: `${BRIDGE}-1` });
    expect(home.now.things.map(({ id, name, room }) => [id, name, room])).toEqual([
      [`${BRIDGE}-1`, "Hall lamp", "Hall"],
      ["ha:light.other", "Shelf", "Hall"],
    ]);
    expect(fake.removed).toEqual(["fake:home/1"]);
  });

  it("also where the new one had a place already", async () => {
    const { home, result } = await house(start);
    await result({ action: "change", id: `${BRIDGE}-1`, room: "Attic", name: "new one" });
    await result({ action: "replace", id: "fake:home/1", by: `${BRIDGE}-1` });
    expect(home.now.things.map(({ id, name }) => [id, name])).toEqual([
      [`${BRIDGE}-1`, "Hall lamp"],
      ["ha:light.other", "Shelf"],
    ]);
  });

  it("is of its kind, or nothing is let go of", async () => {
    const { ask, fake, home, result } = await house(start);
    await result({ action: "add", code: CODE });
    await vi.waitFor(async () => expect(await result({ action: "adding" })).toMatchObject({ how: "done" }));
    for (const by of ["fake:home/5", "fake:home/1", "fake:home/77"])
      expect(await ask({ action: "replace", id: "fake:home/1", by }), by).toMatchObject({ ok: false });
    expect(fake.removed).toEqual([]);
    expect(home.now).toEqual(start);
  });

  it("is not of what a bridge brings, which would bring it again", async () => {
    const { ask, fake } = await house();
    expect(await ask({ action: "replace", id: `${BRIDGE}-1`, by: "fake:home/1" })).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", i18n: { key: "error.home.behindBridge" } },
    });
    expect(fake.removed).toEqual([]);
  });
});

describe("a name that is there already", () => {
  it("is of one light only where somebody says so", async () => {
    const { ask, home, result } = await house();
    const [one, other] = [`${BRIDGE}-1`, `${BRIDGE}-2`];
    await result({ action: "change", id: one, room: "Hall", name: "Ceiling light" });
    const second = { action: "change", id: other, room: "Hall", name: "ceiling light" } as const;
    expect(await ask(second)).toMatchObject({ ok: false, error: { code: "DUPLICATE", i18n: { key: "error.home.nameTwice" } } });
    await result({ ...second, together: true });
    expect(home.now.things).toHaveLength(2);
    // They are told together.
    const set = await result<{ ends: { id: string }[] }>({ action: "set", thing: "ceiling light", trait: "level", value: 40 });
    expect(set.ends.map(({ id }) => id).sort()).toEqual([one, other]);
    // In no room it is said without one.
    await result({ action: "change", id: one, room: null });
    expect(await ask({ ...second, room: null })).toMatchObject({ ok: false, error: { i18n: { key: "error.home.nameTwiceNoRoom" } } });
    // In another room it is another light, and what is plugged in stays to be said with nothing asked of the name.
    await result({ ...second, room: "Attic" });
    expect(await ask({ action: "set", thing: "ceiling light", trait: "level", value: 40 })).toMatchObject({ ok: false });
  });
});

describe("what a meter drew", () => {
  const meter = (id: string, more: Partial<Home["things"][number]> = {}): Home["things"][number] => ({
    ...{
      id,
      kind: "plug",
      name: id.slice(-1),
      room: "Hall",
      has: [
        { part: "2", is: "power" },
        { part: "2", is: "energy" },
      ],
    },
    ...more,
  });
  const homeOf = (...things: Home["things"]): Home => ({ rooms: [{ id: "r1", name: "Hall" }], things });

  it("is remembered once somebody says so, of what measures alone", async () => {
    const { ask, home, result } = await house(homeOf(meter("ha:home/a")));
    await result({ action: "change", id: "ha:home/a", remember: "year" });
    expect(home.now.things[0]).toMatchObject({ remember: "year", name: "a", room: "Hall" });
    await result({ action: "change", id: "ha:home/a", name: "washer" });
    expect(home.now.things[0]).toMatchObject({ remember: "year", name: "washer" });
    await result({ action: "change", id: "ha:home/a", remember: null });
    expect(home.now.things[0]).not.toHaveProperty("remember");
    for (const what of [{ remember: "month" }, { whole: true }] as const)
      expect(await ask({ action: "change", id: "fake:home/1", room: "Hall", ...what })).toMatchObject({
        ok: false,
        error: { i18n: { key: "error.home.noMeter" } },
      });
  });

  it("is of the whole home by one of them: the next that is said to be takes that from it", async () => {
    const { home, result } = await house(homeOf(meter("ha:home/a", { whole: true }), meter("ha:home/b")));
    await result({ action: "change", id: "ha:home/b", whole: true });
    expect(home.now.things.map(({ whole }) => whole)).toEqual([undefined, true]);
    await result({ action: "change", id: "ha:home/b", whole: null });
    expect(home.now.things.map(({ whole }) => whole)).toEqual([undefined, undefined]);
  });

  it("is put into words by a model that runs elsewhere only where that is said", async () => {
    const { kept, result } = await house();
    expect(await result<ThingsList>({ action: "list" })).not.toHaveProperty("wordedBy");
    kept.wordedBy = { is: "model", name: "a-model" };
    expect(await result<ThingsList>({ action: "list" })).toMatchObject({ wordedBy: { is: "model", name: "a-model" } });
  });

  it("goes on as that of the one that takes its place", async () => {
    const old = "fake:home/7";
    const { home, kept, moved, result } = await house(homeOf(meter(old, { remember: "year" })));
    await result({ action: "add", code: CODE });
    await vi.waitFor(async () => expect(await result({ action: "adding" })).toMatchObject({ how: "done" }));
    await result({ action: "replace", id: old, by: "fake:home/5" });
    expect(home.now.things).toMatchObject([{ id: "fake:home/5", name: "7", room: "Hall", remember: "year" }]);
    // What was heard of the old one so far was written down before it went.
    expect(kept.saved).toBe(0);
    expect(moved).toEqual(
      (["power", "energy"] as const).map((is) => ({ from: { sensor: `${old}/2`, is }, to: { sensor: "fake:home/5/2", is } })),
    );
  });
});

describe("the systems that a home runs already", () => {
  const ends: (() => unknown)[] = [];
  afterEach(async () => {
    for (const end of ends.splice(0)) await end();
  });
  const signedIn = async (start?: Home) => {
    const its = await house(start);
    const ha = await withHomeAssistant(
      heldSensors({ warm: ["sensor.warm", "21.5", "temperature", "°C"], sink: ["binary_sensor.sink", "off", "moisture"] }),
      ends,
    );
    const connect = async () => {
      const { page = "" } = await its.result<ThingsConnecting>({ action: "connect", url: ha.url, origin: "http://127.0.0.1:4000" });
      const said = new URL(ha.signIn(page)).searchParams;
      return await its.signIns.callback({ state: said.get("state") ?? "", code: said.get("code") ?? "" });
    };
    const list = async () => await its.result<ThingsList>({ action: "list" });
    return { ...its, ha, connect, list };
  };

  it("bring their things once a person signed in, which wait for a room", async () => {
    const { result, connect, list, home, ha } = await signedIn();
    expect(await result({ action: "connecting" })).toEqual({ how: "none" });
    expect(await connect()).toMatchObject({ ok: true });
    expect(await result({ action: "connecting" })).toEqual({ how: "done" });
    await vi.waitFor(async () => expect((await list()).homeAssistant).toEqual({ url: ha.url, how: "there" }));
    expect((await list()).things.filter(({ id }) => id.startsWith("ha:"))).toMatchObject([{ isNew: true }, { isNew: true }]);
    expect(home.now.things).toEqual([]);
    expect(JSON.stringify(home.now)).not.toMatch(/token/iu);
  });

  it("give the permission back where the home could not be told of them", async () => {
    const { result, connect, kept, stored, ha, warned } = await signedIn();
    kept.isShut = true;
    expect(await connect()).toMatchObject({ ok: false });
    expect(await result({ action: "connecting" })).toEqual({ how: "failed", why: "failed" });
    expect([stored.size, ha.signedIn()]).toEqual([0, 0]);
    expect(warned.join()).toContain("the disk is full");
  });

  it("go into their rooms all at once, or none does", async () => {
    const { ask, result, connect, list, home } = await signedIn();
    await connect();
    await vi.waitFor(async () => expect((await list()).things.filter(({ id }) => id.startsWith("ha:"))).toHaveLength(2));
    const both: ThingsPayload = {
      action: "change-all",
      things: [
        { id: "ha:home/warm", room: "Attic" },
        { id: "ha:home/nothing", room: "Attic" },
      ],
    };
    expect(await ask(both)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(home.now.rooms).toHaveLength(1);
    await result({
      action: "change-all",
      things: [
        { id: "ha:home/warm", room: "Attic" },
        { id: "ha:home/sink", name: "Sink", room: "attic" },
      ],
    });
    expect(home.now.rooms.map(({ name }) => name)).toEqual(["Hall", "Attic"]);
    expect(home.now.things).toMatchObject([
      { id: "ha:home/warm", room: "Attic", foreign: true },
      { id: "ha:home/sink", room: "Attic", name: "Sink" },
    ]);
    expect(home.now.things[1]).not.toHaveProperty("foreign");
    // What only senses is in the list too, where it can be renamed and taken out.
    expect((await list()).things.filter(({ id }) => id.startsWith("ha:"))).toMatchObject([
      { kind: "sensor", room: "Attic", foreign: true, state: "there", has: [] },
      { kind: "sensor", room: "Attic", name: "Sink", state: "there", has: [] },
    ]);
  });

  it("are listed without what a device of the home's own senses, which its page has", async () => {
    const own = { id: "device:cellar/sink", kind: "sensor", name: "Sink", has: [{ is: "water" }] } as const;
    const { list } = await signedIn({ rooms: [], things: [{ ...own, has: [...own.has] }] });
    expect((await list()).things.map(({ id }) => id)).not.toContain(own.id);
  });

  it("say that somebody has to sign in again once they let Tavi in no more", async () => {
    const { connect, list, ha, clock } = await signedIn();
    await connect();
    await vi.waitFor(async () => expect((await list()).homeAssistant?.how).toBe("there"));
    ha.forgets();
    clock.nowMs += 3_600_000;
    ha.drops();
    await vi.waitFor(async () => expect((await list()).homeAssistant?.how).toBe("signedOut"), 10_000);
    // It is let in again where it was, and its things are the same.
    await connect();
    await vi.waitFor(async () => expect((await list()).homeAssistant?.how).toBe("there"), 10_000);
  });

  it("go with all that came by them, and only with the password", async () => {
    const lamp = { id: "fake:home/1", kind: "light", name: "Lamp", has: [{ part: "1", is: "onOff" }] } as const;
    const { ask, result, connect, list, home, kept, ha } = await signedIn({ rooms: [], things: [{ ...lamp, has: [...lamp.has] }] });
    await connect();
    await vi.waitFor(async () => expect((await list()).things.filter(({ id }) => id.startsWith("ha:"))).toHaveLength(2));
    await result({ action: "change", id: "ha:home/warm", room: "Attic" });
    kept.asks = true;
    for (const payload of [
      { action: "disconnect" },
      { action: "broker", url: null },
      { action: "connect", url: ha.url, origin: "http://127.0.0.1:4000" },
    ] as const)
      expect(await ask(payload)).toMatchObject({ ok: false, error: { code: IPC_PASSWORD_NEEDED } });
    await result({ action: "disconnect", password: "right" });
    expect(home.now.things.map(({ id }) => id)).toEqual(["fake:home/1"]);
    expect(home.now).not.toHaveProperty("homeAssistant");
    expect(ha.signedIn()).toBe(0);
    expect(await ask({ action: "disconnect", password: "right" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await list()).not.toHaveProperty("homeAssistant");
  });

  it("send nobody to sign in where no Home Assistant is", async () => {
    const { ask, ha, home } = await signedIn();
    const connect = async (url: string) => await ask({ action: "connect", url, origin: "http://127.0.0.1:4000" });
    expect(await connect("ftp://10.0.0.2")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await connect("http://me:secret@10.0.0.2:8123")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    await ha.close();
    ends.length = 0;
    expect(await connect(ha.url)).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(home.now).not.toHaveProperty("homeAssistant");
  });

  it("may be a broker, whose password is kept apart and goes with it", async () => {
    const { ask, result, home, stored } = await house();
    for (const [url, prefix] of [["http://10.0.0.2"], ["mqtt://10.0.0.2", "home/#"]] as const)
      expect(await ask({ action: "broker", url, ...(prefix === undefined ? {} : { prefix }) })).toMatchObject({
        ...{ ok: false, error: { code: "INVALID_INPUT" } },
      });
    const list = await result<ThingsList>({ action: "broker", url: "mqtt://127.0.0.1:9", username: "tavi", secret: "its-password" });
    expect(list.mqtt).toEqual({ url: "mqtt://127.0.0.1:9", how: "down" });
    expect(home.now.mqtt).toEqual({ url: "mqtt://127.0.0.1:9", username: "tavi" });
    expect([...stored.values()]).toEqual(["its-password"]);
    await result({ action: "broker", url: null });
    expect([home.now.mqtt, stored.size]).toEqual([undefined, 0]);
    expect(await ask({ action: "broker", url: null })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("what a member has of the home", () => {
  const LAMP = "fake:home/1";
  const PLUG = "fake:home/5";
  const [SAM, KIM] = ["p-sam", "p-kim"];
  /** A lamp in the hall and one in the study, and a plug in the hall that holds `holds`. */
  const shared = async (holds?: PlugHolds) => {
    const its = await house({ rooms: [], things: [] });
    await its.result({ action: "add", code: CODE });
    await vi.waitFor(() => expect(its.things.state(PLUG)).toBe("there"));
    await its.result({ action: "change", id: LAMP, room: "Hall", name: "Lamp" });
    await its.result({ action: "change", id: `${BRIDGE}-1`, room: "Study", name: "Desk" });
    await its.result({ action: "change", id: PLUG, room: "Hall", name: "Plug", ...(holds === undefined ? {} : { holds }) });
    const namesOf = async (as?: string) => (await its.result<ThingsList>({ action: "list" }, as)).things.map(({ name }) => name);
    const sets = async (as: string, id: string, value: boolean) => await its.ask({ action: "set", id, trait: "onOff", value }, as);
    return { ...its, namesOf, sets };
  };

  it("is what is switched, with none of what it draws, what waits or what brings it", async () => {
    const { result } = await shared("lamp");
    const list = await result<ThingsList>({ action: "list" }, SAM);
    expect(Object.keys(list).toSorted()).toEqual(["down", "rooms", "things"]);
    expect(list.things.map(({ name, isNew }) => [name, isNew])).toEqual([
      ["Lamp", undefined],
      ["Desk", undefined],
      ["Plug", undefined],
    ]);
    expect(list.things.at(-1)).toEqual({
      ...{ id: PLUG, kind: "plug", state: "there", room: "Hall", name: "Plug", holds: "lamp" },
      has: [{ part: "1", trait: "onOff", value: true }],
    });
  });

  it.each([
    [undefined, false, false],
    ["lamp", false, true],
    ["heater", false, true],
    ["heater", true, false],
    ["alwaysOn", false, false],
    ["alwaysOn", true, true],
  ] as const)("of a plug that holds %s, turned to %s: %s", async (holds, value, isDone) => {
    const { fake, sets } = await shared(holds);
    expect(await sets(SAM, PLUG, value)).toMatchObject(
      isDone ? { ok: true } : { ok: false, error: { code: "NOT_AUTHORIZED", i18n: { key: "error.home.adminsThing" } } },
    );
    expect(fake.sent).toHaveLength(isDone ? 1 : 0);
  });

  it("is a room at a time", async () => {
    const { ask, fake } = await shared();
    const whole = { action: "set", room: "all", trait: "onOff", value: false } as const;
    expect(await ask(whole, SAM)).toMatchObject({ ok: false, error: { i18n: { key: "error.home.adminsWhole" } } });
    expect(fake.sent).toEqual([]);
    expect(await ask(whole)).toMatchObject({ ok: true });
  });

  it("puts back no more than it may change", async () => {
    const { ask, fake, sets } = await shared("alwaysOn");
    fake.says(PLUG, "1", "onOff", false);
    expect(await sets(SAM, PLUG, true)).toMatchObject({ ok: true });
    expect(await ask({ action: "undo" }, SAM)).toMatchObject({ ok: false, error: { i18n: { key: "error.home.adminsThing" } } });
    expect(await ask({ action: "undo" }, KIM)).toMatchObject({ ok: false, error: { i18n: { key: "error.home.nothingToUndo" } } });
  });

  it("puts nothing back in a room that is somebody else's by now", async () => {
    const { ask, fake, result, sets } = await shared();
    expect(await sets(SAM, `${BRIDGE}-1`, false)).toMatchObject({ ok: true });
    await result({ action: "room", room: "Study", whose: "kim" });
    const sent = fake.sent.length;
    expect(await ask({ action: "undo" }, SAM)).toMatchObject({ ok: false, error: { i18n: { key: "error.home.nothingToUndo" } } });
    expect(fake.sent).toHaveLength(sent);
  });

  it("has nothing of somebody else's room, which an admin gives and takes back", async () => {
    const { ask, home, namesOf, result, sets } = await shared("lamp");
    const list = await result<ThingsList>({ action: "room", room: "study", whose: "kim" });
    expect(list.rooms).toEqual([{ name: "Hall" }, { name: "Study", whose: { id: KIM, name: "Kim" } }]);
    expect([await namesOf(SAM), await namesOf(KIM)]).toEqual([
      ["Lamp", "Plug"],
      ["Lamp", "Desk", "Plug"],
    ]);
    // Kim is told that the room is theirs.
    expect((await result<ThingsList>({ action: "list" }, KIM)).rooms).toEqual(list.rooms);
    // Not even that it is there.
    // It is not found, as an id that the home has not is not; what is wrong with a request in any other way is its input.
    const missing = { ok: false, error: { code: "NOT_FOUND", i18n: { key: "error.home.noThing" } } };
    expect(await sets(SAM, `${BRIDGE}-1`, false)).toMatchObject(missing);
    expect(await sets(KIM, `${BRIDGE}-99`, false)).toMatchObject(missing);
    expect(await ask({ action: "set", room: "Study", trait: "onOff", value: false }, SAM)).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", i18n: { key: "error.home.notInRoom" } },
    });
    expect(await sets(KIM, `${BRIDGE}-1`, false)).toMatchObject({ ok: true });
    expect(await ask({ action: "room", room: "Study", whose: "nobody we know" })).toMatchObject({
      ok: false,
      error: { i18n: { key: "error.hardware.nobodyToGive" } },
    });
    expect(await ask({ action: "room", room: "Attic", whose: "kim" })).toMatchObject({ ok: false });
    // One of somebody who has no account any more is everybody's again.
    home.now = { ...home.now, rooms: home.now.rooms.map((room) => (room.name === "Study" ? { ...room, whose: "p-gone" } : room)) };
    expect(await namesOf(SAM)).toContain("Desk");
    await result({ action: "room", room: "Study", whose: "household" });
    expect(home.now.rooms.every((room) => !("whose" in room))).toBe(true);
  });
});
