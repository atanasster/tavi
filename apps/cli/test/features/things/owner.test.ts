import { fakeLamp, fakePlug, fakeThings, THING_PROVIDER_KEEPS } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHomeThings, THING_UNDO_MS, type ThingChange } from "../../../src/features/things/owner.js";

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

describe("a way for things to come in", () => {
  for (const { name, holds } of THING_PROVIDER_KEEPS)
    it(name, async () => {
      const { provider, away } = fakeThings("fake:home", [fakeLamp("fake:home/1"), fakeLamp("fake:home/2"), fakePlug("fake:home/3")]);
      await holds({ provider, unplugs: away });
    });
});

describe("the things of a home", () => {
  const homeOf = async () => {
    const clock = { nowMs: 1_000 };
    const things = createHomeThings({ monotonicMs: () => clock.nowMs, warn: () => undefined });
    const fake = fakeThings("fake:home", [fakeLamp("fake:home/1"), fakeLamp("fake:home/2"), fakePlug("fake:home/3")]);
    stops.push(things.attach(fake.provider));
    await vi.waitFor(() => expect(things.state("fake:home/3")).toBe("there"));
    return { clock, things, fake };
  };
  const off = (id: string): ThingChange => ({ id, part: "1", trait: "onOff", value: false });
  const hows = (ends: readonly { readonly id: string; readonly how: string }[]) => ends.map(({ id, how }) => [id, how]);

  it("tells several in one call, and waits for each to say that it did", async () => {
    const { things, fake } = await homeOf();
    expect(hows(await things.set([off("fake:home/1"), off("fake:home/2"), off("fake:home/3")]))).toEqual([
      ["fake:home/1", "done"],
      ["fake:home/2", "done"],
      ["fake:home/3", "done"],
    ]);
    expect(fake.sent).toEqual([{ to: ["fake:home/1", "fake:home/2", "fake:home/3"], trait: "onOff", value: false }]);
    expect(things.said("fake:home/1", "1", "onOff")?.value).toBe(false);
    // It says nothing of what does not change, and is done all the same.
    expect(hows(await things.set([off("fake:home/1")]))).toEqual([["fake:home/1", "done"]]);
  });

  it("knows no more what a meter draws that is not sure of it, and knows how else it is", async () => {
    const { things, fake } = await homeOf();
    fake.says("fake:home/3", "1", "power", 5_000);
    fake.says("fake:home/3", "1", "energy", 7);
    expect(things.said("fake:home/3", "1", "power")?.value).toBe(5_000);
    fake.unsure("fake:home/3", "1");
    expect(things.said("fake:home/3", "1", "power")).toBeUndefined();
    expect(things.said("fake:home/3", "1", "energy")?.value).toBe(7);
    expect(things.state("fake:home/3")).toBe("there");
    // It is heard anew once it knows again.
    fake.says("fake:home/3", "1", "power", 6_000);
    expect(things.said("fake:home/3", "1", "power")?.value).toBe(6_000);
  });

  it("says which did not answer, and which could not be told", async () => {
    const { things, fake } = await homeOf();
    fake.silent.add("fake:home/2");
    fake.gone("fake:home/3");
    const ends = await things.set([off("fake:home/1"), off("fake:home/2"), off("fake:home/3"), off("other:home/1")]);
    expect(hows(ends)).toEqual([
      ["fake:home/1", "done"],
      ["fake:home/2", "unanswered"],
      ["fake:home/3", "refused"],
      ["other:home/1", "refused"],
    ]);
    expect(ends.map((end) => (end.how === "refused" ? end.why : undefined))).toEqual([undefined, undefined, "gone", "down"]);
  });

  it("has the last word win where two are said at once", async () => {
    const { things, fake } = await homeOf();
    fake.silent.add("fake:home/1");
    const first = things.set([off("fake:home/1")]);
    fake.silent.delete("fake:home/1");
    const second = things.set([{ ...off("fake:home/1"), value: true }]);
    expect(hows(await first)).toEqual([["fake:home/1", "replaced"]]);
    expect(hows(await second)).toEqual([["fake:home/1", "done"]]);
  });

  it("puts back what one changed, once, soon after, and not what somebody changed since", async () => {
    const { clock, things, fake } = await homeOf();
    await things.set([off("fake:home/1"), off("fake:home/2")], "me");
    expect(things.undoing("you")).toBeUndefined();
    fake.says("fake:home/2", "1", "onOff", true);
    expect(things.undoing("me")).toEqual([{ ...off("fake:home/1"), value: true }]);
    clock.nowMs += THING_UNDO_MS + 1;
    expect(things.undoing("me")).toBeUndefined();
    // Whoever has to approve it may take longer.
    expect(things.undoing("me", true)).toEqual([{ ...off("fake:home/1"), value: true }]);
  });

  it("puts out again a lamp that a colour lit", async () => {
    const { things } = await homeOf();
    await things.set([off("fake:home/1")]);
    await things.set([{ id: "fake:home/1", part: "1", trait: "color", value: { hue: 0, saturation: 254 } }], "me");
    expect(things.undoing("me")).toEqual([off("fake:home/1")]);
    things.undone("me");
    expect(things.undoing("me")).toBeUndefined();
  });

  it("puts back the colour that a white took, and the white that a colour took", async () => {
    const { things, fake } = await homeOf();
    const id = "fake:home/1";
    const [red, warm] = [
      { id, part: "1", trait: "color", value: { hue: 0, saturation: 254 } },
      { id, part: "1", trait: "colorTemp", value: 400 },
    ] as const satisfies readonly ThingChange[];
    await things.set([red], "me");
    expect(things.undoing("me")).toEqual([{ ...warm, value: 370 }]);
    await things.set([warm], "me");
    expect(things.undoing("me")).toEqual([red]);
    // It still says that white once it is red again: by then it is as somebody else left it.
    await vi.waitFor(() => expect(things.said(id, "1", "color")?.value).toEqual({ hue: 0, saturation: 0 }));
    fake.says(id, "1", "color", red.value);
    expect(things.undoing("me")).toBeUndefined();
  });

  it("does not take the word of one that is away for what it is told", async () => {
    const { things, fake } = await homeOf();
    fake.silent.add("fake:home/1");
    fake.away("fake:home/1");
    expect(hows(await things.set([{ ...off("fake:home/1"), value: true }]))).toEqual([["fake:home/1", "unanswered"]]);
  });

  it("answers in time for a way in that never says it sent it, and at once where that is let go", async () => {
    const things = createHomeThings({ monotonicMs: () => 0, warn: () => undefined });
    const fake = fakeThings("fake:home", [fakeLamp("fake:home/1")]);
    const stuck = { ...fake.provider, set: async () => await new Promise<never>(() => undefined) };
    const leave = things.attach(stuck);
    stops.push(leave);
    await vi.waitFor(() => expect(things.state("fake:home/1")).toBe("there"));
    expect(hows(await things.set([off("fake:home/1")]))).toEqual([["fake:home/1", "unanswered"]]);
    const asked = things.set([off("fake:home/1")]);
    void leave();
    expect(await asked).toMatchObject([{ how: "refused", why: "down" }]);
  });

  it("keeps the things of a way in that another took the place of", async () => {
    const { things } = await homeOf();
    const [leave] = stops.splice(0);
    const next = fakeThings("fake:home", [fakeLamp("fake:home/1")]);
    stops.push(things.attach(next.provider));
    await leave?.();
    expect(things.state("fake:home/1")).toBe("there");
  });

  it("knows one that lost its power, a way in that is lost, and forgets what left", async () => {
    const { things, fake } = await homeOf();
    fake.away("fake:home/1");
    expect(things.state("fake:home/1")).toBe("away");
    fake.says("fake:home/1", "1", "onOff", true);
    expect(things.state("fake:home/1")).toBe("there");
    fake.down("no network");
    expect(things.state("fake:home/1")).toBe("down");
    expect(things.ways()).toEqual([{ by: "fake:home", isDown: true, why: "no network", things: 3, away: 0 }]);
    fake.back();
    expect(things.ways()).toMatchObject([{ by: "fake:home", isDown: false, things: 3 }]);
    for (const stop of stops.splice(0)) await stop();
    expect([things.state("fake:home/1"), things.brought(undefined)]).toEqual(["down", []]);
  });

  it("hears only of a way in's own things", async () => {
    const { things, fake } = await homeOf();
    fake.says("other:home/1", "1", "onOff", true);
    fake.describes(fakeLamp("other:home/1"));
    expect(things.described("other:home/1")).toBeUndefined();
    expect(
      things.brought({ rooms: [], things: [{ id: "fake:home/1", kind: "light", name: "x", has: [{ is: "onOff" }] }] }).map(({ id }) => id),
    ).toEqual(["fake:home/2", "fake:home/3"]);
  });
});
