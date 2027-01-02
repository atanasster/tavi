// @vitest-environment jsdom
import {
  CatalogueDaysSchema,
  CatalogueDoneSchema,
  CatalogueReadSchema,
  CatalogueSchema,
  CONTROL_KINDS,
  CONTROLS_SHOWN_MAX,
  thingsShown,
  drawnAs,
  refKey,
  ShownSchema,
  type Catalogue,
  type CatalogueDays,
  type CatalogueDone,
  type CatalogueRead,
} from "@tavi/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Gallery } from "../../src/gallery/Gallery.js";
import { MADE_UP_HOME, madeUpRequest } from "../../src/gallery/made-up-home.js";
import { settle } from "../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const section = (id: string) => {
  const one = MADE_UP_HOME.sections.find((each) => each.id === id);
  if (one === undefined) throw new Error(`no section ${id}`);
  return one;
};
const valueOf = async <T,>(asked: Promise<{ readonly ok: boolean; readonly value?: T }>): Promise<T> => {
  const said = await asked;
  if (!said.ok) throw new Error("it was refused");
  return said.value as T;
};

describe("the made-up home of the cards' gallery", () => {
  it("answers as an owner's catalogue does, by the contract's own schemas", async () => {
    for (const one of MADE_UP_HOME.sections) {
      for (const shown of one.shows) ShownSchema.parse(shown);
      // A card with more than a chat's is one that no chat draws.
      expect(thingsShown(one.shows)).toBeLessThanOrEqual(CONTROLS_SHOWN_MAX);
      if (one.fails === "read") continue;
      const ask = madeUpRequest(MADE_UP_HOME, one);
      const refs = one.shows.map(({ ref }) => ref);
      CatalogueSchema.parse(await valueOf(ask<Catalogue>({ action: "look", refs })));
      const { now } = CatalogueReadSchema.parse(await valueOf(ask<CatalogueRead>({ action: "read", refs })));
      expect(now).toHaveLength(refs.length);
      if (one.fails !== "day") CatalogueDaysSchema.parse(await valueOf(ask<CatalogueDays>({ action: "day", refs })));
    }
  });

  it("has the owner's words on all of it: what each is called, how each is, and what is said of one that is gone", async () => {
    const ask = madeUpRequest(MADE_UP_HOME, section("gone"));
    const refs = section("gone").shows.map(({ ref }) => ref);
    const { entries, written } = await valueOf(ask<Catalogue>({ action: "look", refs }));
    expect(written).toEqual({ locale: "en", zone: "UTC" });
    expect(entries.every(({ label, views }) => label !== undefined && views.every((view) => view.label !== undefined))).toBe(true);
    const { now } = await valueOf(ask<CatalogueRead>({ action: "read", refs }));
    const gone = now.filter(({ untold }) => untold === "gone");
    expect(gone).toHaveLength(2);
    expect(gone.every(({ note }) => note === "It is not in the home.")).toBe(true);
    for (const { ref, now: told } of MADE_UP_HOME.now)
      expect(told.untold !== undefined || ref.sort === "do" || told.said !== undefined, `${refKey(ref)} says nothing`).toBe(true);
  });

  it("shows every kind of control, and each way that one is drawn when it is not whoever looks' to set or to know", () => {
    const now = new Map(MADE_UP_HOME.now.map((one) => [refKey(one.ref), one.now]));
    const shown = new Set(MADE_UP_HOME.sections.flatMap(({ shows }) => shows.map(({ ref }) => refKey(ref))));
    const drawn = new Set(
      MADE_UP_HOME.entries.flatMap(({ views }) =>
        views.filter(({ ref }) => shown.has(refKey(ref))).map((view) => drawnAs(view, now.get(refKey(view.ref)))),
      ),
    );
    expect([...drawn].sort()).toEqual([...CONTROL_KINDS, "held", "untold"].sort());
  });

  it("shows one that is out of reach, one too old to go by, one that waits, one taken out, and a day of each shape", () => {
    const states = new Set(MADE_UP_HOME.now.map(({ now }) => now.state));
    expect(states).toContain("down");
    expect(states).toContain("away");
    expect(MADE_UP_HOME.now.some(({ now }) => now.stale === true)).toBe(true);
    expect(MADE_UP_HOME.now.some(({ now }) => now.waits === true)).toBe(true);
    const known = new Set(MADE_UP_HOME.entries.map(({ id }) => id));
    expect(section("gone").shows.filter(({ ref }) => !known.has(ref.entry))).toHaveLength(2);
    const heard = MADE_UP_HOME.days.of.map(({ steps }) => steps.filter((step) => step !== null).length);
    // Ten minutes, an hour, a day with two hours unheard, a whole day, one that ends with the ten minutes that are
    // running, and one that is remembered since a moment ago.
    expect(heard).toEqual([1, 6, 132, 144, 144, 0]);
    // What has just come on reaches what it draws now in the last of them, and not before.
    const isCoffee = ({ ref }: { readonly ref: { readonly entry: string; readonly name: string } }) =>
      ref.entry === "matter:home/18" && ref.name === "power";
    const [before, running] = MADE_UP_HOME.days.of.find(isCoffee)?.steps.slice(-2) ?? [];
    expect(before?.[2]).toBeLessThan(1);
    expect(running?.[2]).toBe(MADE_UP_HOME.now.find(isCoffee)?.now.value);
  });

  it("keeps what is set, lets a slow press wait, refuses one, and says of a deaf lamp that it did not answer", async () => {
    const ask = madeUpRequest(MADE_UP_HOME, section("press"));
    const lamp = (entry: string) => ({ entry, sort: "set" as const, name: "onOff" });
    const kettle = { entry: "matter:home/2", sort: "set" as const, name: "onOff" };
    const done = CatalogueDoneSchema.parse(await valueOf(ask<CatalogueDone>({ action: "do", ref: kettle, value: false })));
    // In the words that an owner says it in, as every answer of the home is.
    expect(done.now).toMatchObject({ value: false, said: "off" });
    expect((await valueOf(ask<CatalogueRead>({ action: "read", refs: [kettle] }))).now[0]).toMatchObject({ value: false, said: "off" });
    expect(await ask({ action: "do", ref: lamp("matter:home/11"), value: false })).toMatchObject({ ok: false });
    const deaf = await valueOf(ask<CatalogueDone>({ action: "do", ref: lamp("matter:home/12"), value: false }));
    expect(deaf.things?.ends[0]?.how).toBe("unanswered");
    expect(deaf.now.value).toBe(true);
    // A timer, which an answer that came at once would beat.
    const slow = await Promise.race([
      ask({ action: "do", ref: lamp("matter:home/10"), value: false }),
      new Promise((resolve) => setTimeout(() => resolve("still on its way"), 20)),
    ]);
    expect(slow).toBe("still on its way");
  });
});

describe("what is set in the made-up home", () => {
  it("has a lamp in a colour or in a white, one at a time, as an owner says it", async () => {
    const ask = madeUpRequest(MADE_UP_HOME, section("colour"));
    const of = (name: string) => {
      const ref = section("colour").shows.find((one) => one.ref.name === name)?.ref;
      if (ref === undefined) throw new Error(`the lamp has no ${name}`);
      return ref;
    };
    const refs = [of("colorTemp"), of("color")];
    const read = async () => (await valueOf(ask<CatalogueRead>({ action: "read", refs }))).now;
    // As it is made: in a colour, its white the last that it had.
    expect(await read()).toMatchObject([{ idle: true, note: "Not in use while a colour is on" }, { value: { hue: 235, saturation: 100 } }]);
    // Set to a white, it is in no colour, and its white is in use.
    await valueOf(ask<CatalogueDone>({ action: "do", ref: of("colorTemp"), value: 4_000 }));
    const [white, colour] = await read();
    expect([white?.value, white?.idle, white?.note, colour?.value]).toEqual([4_000, undefined, undefined, { hue: 0, saturation: 0 }]);
    // Set to a colour again, its white is as it was and in use no more.
    await valueOf(ask<CatalogueDone>({ action: "do", ref: of("color"), value: { hue: 0, saturation: 100 } }));
    expect(await read()).toMatchObject([{ value: 4_000, idle: true, note: "Not in use while a colour is on" }, { said: "Red" }]);
  });

  it("holds what a sleeping board was told as wanted, with what is in force as it was", async () => {
    const ask = madeUpRequest(MADE_UP_HOME, section("waits"));
    const every = { entry: "device:porch", sort: "set" as const, name: "report_every" };
    const done = CatalogueDoneSchema.parse(await valueOf(ask<CatalogueDone>({ action: "do", ref: every, value: 120 })));
    expect(done.now).toMatchObject({
      ...{ value: 30, wanted: 120, waits: true, said: "30 seconds" },
      note: "In force: 30 seconds. Chosen: 2 minutes, once the device takes it.",
    });
    expect(done.things).toBeUndefined();
  });

  it("stays in the card where it was set", async () => {
    const lamp = { entry: "matter:home/1", sort: "set" as const, name: "onOff" };
    await madeUpRequest(MADE_UP_HOME, section("many"))({ action: "do", ref: lamp, value: false });
    const elsewhere = await valueOf(madeUpRequest(MADE_UP_HOME, section("things"))<CatalogueRead>({ action: "read", refs: [lamp] }));
    expect(elsewhere.now[0]?.value).toBe(true);
  });
});

describe("the gallery's page", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const settled = async (): Promise<void> => {
    // A card reads a moment after it is drawn, and the answers come one after another.
    for (let turn = 0; turn < 8; turn += 1) await settle();
  };

  it("draws every card with the chat's own code, and asks no owner", async () => {
    act(() => root.render(<Gallery home={MADE_UP_HOME} />));
    await settled();
    expect(host.querySelectorAll(".gallery-card")).toHaveLength(MADE_UP_HOME.sections.length);
    expect(host.querySelectorAll(".shown-home")).toHaveLength(MADE_UP_HOME.sections.length);
    const things = host.querySelector("#things");
    expect(things?.querySelectorAll(".home-card")).toHaveLength(2);
    expect(things?.querySelectorAll('.home-card-head [role="switch"]')).toHaveLength(2);
    expect([...(things?.querySelectorAll(".home-card-state") ?? [])].map((state) => state.textContent)).toEqual(["On · 40%", "On"]);
    expect(host.querySelector("#charts")?.querySelectorAll(".day-chart")).toHaveLength(4);
    expect(host.querySelector("#many")?.querySelectorAll(".home-card")).toHaveLength(CONTROLS_SHOWN_MAX);
    // A plug that is off says so; of a lamp that has said nothing, "Off" would be a guess.
    const off = host.querySelector("#off");
    expect([...(off?.querySelectorAll(".home-card-state") ?? [])].map((state) => state.textContent)).toEqual(["Off", "Not known"]);
    expect(off?.querySelectorAll('[role="switch"]:not(:disabled)')).toHaveLength(2);
    expect([...host.querySelectorAll(".shown-home > .shown-home-foot")].map((foot) => foot.textContent)).toContain(
      "And more · All of the home",
    );
    // One that cannot be reached says so in its head, and when it was last heard in its foot, on the home's clock.
    const out = [...(host.querySelector("#out")?.querySelectorAll(".home-card") ?? [])];
    expect(out.map((one) => one.querySelector(".home-card-state")?.textContent)).toEqual([
      "Cannot be reached",
      "Cannot be reached",
      undefined,
    ]);
    expect(out[1]?.querySelector(".home-card-foot > span")?.textContent).toMatch(/^Last known · \d{2}:\d{2}$/u);
    // Under an answer that something was asked after, a card says that it is how things are now.
    const earlier = [...host.querySelectorAll("#earlier .home-card-foot > span")].map((foot) => foot.textContent ?? "");
    expect(earlier).toHaveLength(2);
    expect(earlier.every((foot) => /^As it is now · \d{2}:\d{2}$/u.test(foot))).toBe(true);
    // A home that does not answer and was never read has no card, and offers to read again.
    expect(host.querySelector("#unread")?.textContent).toContain("Could not be read · Read again");
  });

  it("leaves one card where one is asked for", async () => {
    act(() => root.render(<Gallery home={MADE_UP_HOME} only="out" />));
    await settled();
    expect([...host.querySelectorAll(".gallery-card")].map(({ id }) => id)).toEqual(["out"]);
    expect(host.querySelector('.gallery-nav [aria-current="page"]')?.textContent).toBe("Out of reach, and old");
  });
});
