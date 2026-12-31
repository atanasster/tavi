import type { Home, ThingsAdding, ThingsList, ThingsPayload } from "@tavi/contracts";
import { fakeLamp, fakePlug, fakeThings } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createThingAdding } from "../../../src/features/things/adding.js";
import { thingsCommand } from "../../../src/features/things/command.js";
import { createHomeThings } from "../../../src/features/things/owner.js";

/** What a page and `tavi home` ask of the owner to add a thing, find out which one it is, and let go of it. */

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const BRIDGE = "fake:home/9";
const behind = (part: number) => ({ ...fakeLamp(`${BRIDGE}-${String(part)}`, `Bulb ${String(part)}`), behind: BRIDGE });
const CODE = "3497-011-2332";

async function house(start: Home = { rooms: [{ id: "r1", name: "Hall" }], things: [] }) {
  const things = createHomeThings({ monotonicMs: () => 0, warn: () => undefined });
  const fake = fakeThings("fake:home", [fakeLamp("fake:home/1"), behind(1), behind(2)], { [CODE]: fakePlug("fake:home/5") });
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(things.state(`${BRIDGE}-2`)).toBe("there"));
  const adding = createThingAdding(() => undefined);
  const home = { now: start };
  const own = vi.fn(async () => fake.provider);
  const ask = async (payload: ThingsPayload) =>
    await thingsCommand(
      {
        ...{ things, adding, matter: { own }, by: "operator", changed: { bySentence: 2, byModel: 1 } },
        home: async () => home.now,
        changeHome: async (change) => {
          const next = change(home.now);
          if (next !== undefined) home.now = next;
        },
      },
      payload,
    );
  const result = async <Result>(payload: ThingsPayload): Promise<Result> => {
    const answer = await ask(payload);
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    return answer.result as Result;
  };
  return { things, fake, home, own, ask, result };
}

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
