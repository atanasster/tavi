import { IPC_PASSWORD_NEEDED, type Home, type ThingsAdding, type ThingsList, type ThingsPayload } from "@tavi/contracts";
import { fakeLamp, fakePlug } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { BRIDGE, CODE, houses } from "../../support/house-of-things.js";

/** What a page and `tavi home` ask of the owner to add a thing, find out which one it is, and let go of it. */

const house = houses();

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
      { action: "remove", id: "fake:home/1" },
      { action: "replace", id: "fake:home/1", by: "fake:home/5" },
    ] as const)
      expect(await ask(payload)).toMatchObject({ ok: false, error: { code: IPC_PASSWORD_NEEDED } });
    expect(fake.removed).toEqual([]);
    expect(await ask({ action: "add", code: CODE, password: "right" })).toMatchObject({ ok: true });
  });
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
    const { ask, home, result } = await house(homeOf(meter("ha:sensor.a")));
    await result({ action: "change", id: "ha:sensor.a", remember: "year" });
    expect(home.now.things[0]).toMatchObject({ remember: "year", name: "a", room: "Hall" });
    await result({ action: "change", id: "ha:sensor.a", name: "washer" });
    expect(home.now.things[0]).toMatchObject({ remember: "year", name: "washer" });
    await result({ action: "change", id: "ha:sensor.a", remember: null });
    expect(home.now.things[0]).not.toHaveProperty("remember");
    for (const what of [{ remember: "month" }, { whole: true }] as const)
      expect(await ask({ action: "change", id: "fake:home/1", room: "Hall", ...what })).toMatchObject({
        ok: false,
        error: { i18n: { key: "error.home.noMeter" } },
      });
  });

  it("is of the whole home by one of them: the next that is said to be takes that from it", async () => {
    const { home, result } = await house(homeOf(meter("ha:sensor.a", { whole: true }), meter("ha:sensor.b")));
    await result({ action: "change", id: "ha:sensor.b", whole: true });
    expect(home.now.things.map(({ whole }) => whole)).toEqual([undefined, true]);
    await result({ action: "change", id: "ha:sensor.b", whole: null });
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
